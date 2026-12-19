'use strict';
// 카드뉴스 영상 생성 — 기사 → 카드 슬라이드(SVG/이미지→PNG) → ffmpeg mp4
// 템플릿: 규격(세로 9:16 / 정사각 1:1 / 가로 16:9) + 스타일(클래식/볼드/미니멀)
// 고딕(Noto·Pretendard 등). 이미지 배경 합성 + 크로스페이드 전환 + 배경음악.
const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const { execFile } = require('child_process');
const crypto = require('crypto');
const templates = require('./templates');
let sharp = null;
try { sharp = require('sharp'); } catch (e) { sharp = null; }

const FONT = 'Noto Sans CJK KR, Noto Sans KR, sans-serif'; // 기본 폰트(폴백)
const R = Math.round;

function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function wrap(text, perLine) {
  const words = String(text || '').replace(/\s+/g, ' ').trim();
  const lines = [];
  let cur = '';
  for (const ch of words) {
    cur += ch;
    if (cur.length >= perLine && (ch === ' ' || cur.length >= perLine + 4)) { lines.push(cur.trim()); cur = ''; }
  }
  if (cur.trim()) lines.push(cur.trim());
  return lines;
}
function lighten(hex, amt) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return hex || '#1a1a2e';
  const n = parseInt(m[1], 16);
  let r = (n >> 16) + amt, g = ((n >> 8) & 255) + amt, b = (n & 255) + amt;
  r = Math.max(0, Math.min(255, r)); g = Math.max(0, Math.min(255, g)); b = Math.max(0, Math.min(255, b));
  return '#' + ((r << 16) | (g << 8) | b).toString(16).padStart(6, '0');
}

function fetchImage(url, redirects = 3) {
  return new Promise((resolve) => {
    if (!url || !/^https?:\/\//i.test(url)) return resolve(null);
    let lib; try { lib = url.startsWith('https') ? https : http; } catch (e) { return resolve(null); }
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    let req;
    try {
      req = lib.get(url, { timeout: 8000, headers: { 'user-agent': 'igPress/1.0' } }, (resp) => {
        const sc = resp.statusCode || 0;
        if (sc >= 300 && sc < 400 && resp.headers.location && redirects > 0) {
          resp.resume();
          const next = new URL(resp.headers.location, url).href;
          return fetchImage(next, redirects - 1).then(finish);
        }
        if (sc !== 200) { resp.resume(); return finish(null); }
        const ct = resp.headers['content-type'] || '';
        if (ct && !/image\//i.test(ct)) { resp.resume(); return finish(null); }
        const chunks = []; let len = 0;
        resp.on('data', (c) => { len += c.length; if (len > 12 * 1024 * 1024) { req.destroy(); finish(null); } else chunks.push(c); });
        resp.on('end', () => finish(Buffer.concat(chunks)));
        resp.on('error', () => finish(null));
      });
      req.on('timeout', () => { req.destroy(); finish(null); });
      req.on('error', () => finish(null));
    } catch (e) { finish(null); }
  });
}

// 이미지 Buffer → W×H cover-fit 베이스 Buffer (실패 시 null)
async function toCoverBase(buf, W, H) {
  if (!sharp || !buf) return null;
  try { return await sharp(buf).resize(W, H, { fit: 'cover', position: 'attention' }).toBuffer(); }
  catch (e) { return null; }
}

// ── 카드 SVG 빌더 (ctx: { W,H,L,ST,brand,accent,font }) ──
function svgOpen(W, H) { return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`; }

// 표지(그라데이션) — 배경 이미지 없을 때
function coverSvg(ctx, { pubName, logoText, title }) {
  const { W, H, L, brand, accent, font } = ctx;
  const grad2 = lighten(brand, 40);
  const lines = wrap(title, L.titlePer).slice(0, L.titleLines);
  const titleLH = R(L.titleSize * 1.25);
  const tagY2 = H - R(H * 0.055), tagY1 = tagY2 - R(L.coverTagSize * 1.25);
  const titleBottom = tagY1 - R(L.titleSize * 1.1);
  const startY = titleBottom - (lines.length - 1) * titleLH;
  const tspans = lines.map((l, i) => `<tspan x="${L.mx}" y="${startY + i * titleLH}">${esc(l)}</tspan>`).join('');
  const logoY = R(H * 0.11);
  return `${svgOpen(W, H)}
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${brand}"/><stop offset="1" stop-color="${grad2}"/></linearGradient></defs>
    <rect width="${W}" height="${H}" fill="url(#g)"/>
    <text x="${L.mx}" y="${logoY}" font-family="${font}" font-size="${L.coverLogoSize}" font-weight="900" fill="#ffffff" opacity="0.92">${esc(logoText || pubName)}</text>
    <rect x="${L.mx}" y="${logoY + 20}" width="${R(L.coverLogoSize * 2)}" height="12" rx="6" fill="${accent}"/>
    <text font-family="${font}" font-size="${L.titleSize}" font-weight="900" fill="#ffffff" letter-spacing="-2">${tspans}</text>
    <text x="${L.mx}" y="${tagY1}" font-family="${font}" font-size="${L.coverTagSize}" font-weight="700" fill="${accent}">카드뉴스</text>
    <text x="${L.mx}" y="${tagY2}" font-family="${font}" font-size="${R(L.coverTagSize * 0.8)}" font-weight="500" fill="#ffffff" opacity="0.7">${esc(pubName)}</text>
  </svg>`;
}
// 표지 오버레이(스크림) — 배경 이미지 위
function coverOverlaySvg(ctx, { pubName, logoText, title }) {
  const { W, H, L, brand, accent, font } = ctx;
  const lines = wrap(title, L.titlePer).slice(0, L.titleLines);
  const titleLH = R(L.titleSize * 1.26);
  const tagY2 = H - R(H * 0.06), tagY1 = tagY2 - R(L.coverTagSize * 1.25);
  const titleBottom = tagY1 - R(L.titleSize * 1.1);
  const startY = titleBottom - (lines.length - 1) * titleLH;
  const tspans = lines.map((l, i) => `<tspan x="${L.mx}" y="${startY + i * titleLH}">${esc(l)}</tspan>`).join('');
  const logoY = R(H * 0.08);
  return `${svgOpen(W, H)}
    <defs>
      <linearGradient id="scrim" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#000000" stop-opacity="0.55"/><stop offset="0.42" stop-color="#000000" stop-opacity="0.12"/>
        <stop offset="0.7" stop-color="${brand}" stop-opacity="0.72"/><stop offset="1" stop-color="${brand}" stop-opacity="0.96"/></linearGradient>
      <filter id="sh" x="-5%" y="-5%" width="110%" height="110%"><feDropShadow dx="0" dy="2" stdDeviation="6" flood-color="#000000" flood-opacity="0.55"/></filter>
    </defs>
    <rect width="${W}" height="${H}" fill="url(#scrim)"/>
    <text x="${L.mx}" y="${logoY}" font-family="${font}" font-size="${L.coverLogoSize}" font-weight="900" fill="#ffffff" filter="url(#sh)">${esc(logoText || pubName)}</text>
    <rect x="${L.mx}" y="${logoY + 22}" width="${R(L.coverLogoSize * 2)}" height="12" rx="6" fill="${accent}"/>
    <text font-family="${font}" font-size="${L.titleSize}" font-weight="900" fill="#ffffff" letter-spacing="-2" filter="url(#sh)">${tspans}</text>
    <text x="${L.mx}" y="${tagY1}" font-family="${font}" font-size="${R(L.coverTagSize * 0.95)}" font-weight="700" fill="${accent}" filter="url(#sh)">카드뉴스</text>
    <text x="${L.mx}" y="${tagY2}" font-family="${font}" font-size="${R(L.coverTagSize * 0.78)}" font-weight="500" fill="#ffffff" opacity="0.85" filter="url(#sh)">${esc(pubName)}</text>
  </svg>`;
}
// 사진 카드 오버레이
function photoOverlaySvg(ctx, { pubName, caption, idx, total }) {
  const { W, H, L, brand, accent, font } = ctx;
  const topH = R(H * 0.05);
  const capSize = R(L.bodySize * 1.05);
  const caps = wrap(caption, L.bodyPer - 2).slice(0, 2);
  const capLH = R(capSize * 1.25);
  const baseY = H - R(H * 0.09) - (caps.length - 1) * capLH;
  const capSpans = caps.map((l, i) => `<tspan x="${L.mx}" y="${baseY + i * capLH}">${esc(l)}</tspan>`).join('');
  return `${svgOpen(W, H)}
    <defs>
      <linearGradient id="pscrim" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#000000" stop-opacity="0.35"/><stop offset="0.5" stop-color="#000000" stop-opacity="0"/>
        <stop offset="0.78" stop-color="#000000" stop-opacity="0.45"/><stop offset="1" stop-color="#000000" stop-opacity="0.9"/></linearGradient>
      <filter id="psh" x="-5%" y="-5%" width="110%" height="110%"><feDropShadow dx="0" dy="2" stdDeviation="5" flood-color="#000000" flood-opacity="0.6"/></filter>
    </defs>
    <rect width="${W}" height="${H}" fill="url(#pscrim)"/>
    <rect x="0" y="0" width="${W}" height="${topH}" fill="${brand}" opacity="0.92"/>
    <text x="${L.mx}" y="${R(topH * 0.66)}" font-family="${font}" font-size="${R(L.logoSize * 0.9)}" font-weight="900" fill="#ffffff">${esc(pubName)}</text>
    <text x="${W - L.mx}" y="${R(topH * 0.66)}" text-anchor="end" font-family="${font}" font-size="${R(L.idxSize * 0.9)}" font-weight="900" fill="${accent}">${idx} / ${total}</text>
    <rect x="${L.mx}" y="${baseY - R(capSize * 1.4)}" width="70" height="10" rx="5" fill="${accent}" filter="url(#psh)"/>
    <text font-family="${font}" font-size="${capSize}" font-weight="800" fill="#ffffff" filter="url(#psh)">${capSpans}</text>
  </svg>`;
}
// 본문 카드 — 스타일 적용
function bodySvg(ctx, { pubName, idx, total, heading, text }) {
  const { W, H, L, ST, brand, accent, font } = ctx;
  const barFill = ST.barUsesBrand ? brand : ST.bodyBg;
  const barText = ST.barUsesBrand ? '#ffffff' : ST.headText;
  const headLines = wrap(heading, L.headPer).slice(0, L.headLines);
  const bodyLines = wrap(text, L.bodyPer).slice(0, L.maxBody);
  const headLH = R(L.headSize * 1.3), bodyLH = L.bodyLH;
  let y = L.bodyTop;
  const heads = headLines.map((l) => { const t = `<tspan x="${L.mx}" y="${y}">${esc(l)}</tspan>`; y += headLH; return t; }).join('');
  y += R(L.headSize * 0.6);
  const bodies = bodyLines.map((l) => { const t = `<tspan x="${L.mx}" y="${y}">${esc(l)}</tspan>`; y += bodyLH; return t; }).join('');
  const accentY = L.bodyTop - L.headSize - R(H * 0.012);
  const thinLine = (!ST.barUsesBrand) ? `<rect x="0" y="${L.barH}" width="${W}" height="3" fill="${accent}"/>` : '';
  return `${svgOpen(W, H)}
    <rect width="${W}" height="${H}" fill="${ST.bodyBg}"/>
    <rect x="0" y="0" width="${W}" height="${L.barH}" fill="${barFill}"/>${thinLine}
    <text x="${L.mx}" y="${R(L.barH * 0.6)}" font-family="${font}" font-size="${L.logoSize}" font-weight="900" fill="${barText}">${esc(pubName)}</text>
    <text x="${W - L.mx}" y="${R(L.barH * 0.6)}" text-anchor="end" font-family="${font}" font-size="${L.idxSize}" font-weight="900" fill="${accent}">${idx} / ${total}</text>
    <rect x="${L.mx}" y="${accentY}" width="70" height="10" rx="5" fill="${accent}"/>
    <text font-family="${font}" font-size="${L.headSize}" font-weight="900" fill="${ST.headText}" letter-spacing="-1">${heads}</text>
    <text font-family="${font}" font-size="${L.bodySize}" font-weight="${ST.heavy ? 600 : 500}" fill="${ST.bodyText}">${bodies}</text>
    <rect x="0" y="${H - L.footH}" width="${W}" height="${L.footH}" fill="${ST.footBg}"/>
    <text x="${R(W / 2)}" y="${H - R(L.footH * 0.38)}" text-anchor="middle" font-family="${font}" font-size="${L.footSize}" font-weight="600" fill="${ST.footText}">${esc(pubName)} · 자세한 내용은 기사에서</text>
  </svg>`;
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 1024 * 1024 * 64, ...opts }, (err, stdout, stderr) => {
      if (err) { err.stderr = stderr; reject(err); } else resolve({ stdout, stderr });
    });
  });
}

function resolveFont(pub) {
  try { const fonts = require('./fonts'); return fonts.videoFamily(pub && pub.video_font); }
  catch (e) { return FONT; }
}
// 템플릿 컨텍스트 구성(언론사 기본 + 생성 시 override)
function buildCtx(pub, opts = {}) {
  const fmt = templates.format(opts.format || pub.video_format);
  const ST = templates.style(opts.style || pub.video_style);
  return { W: fmt.w, H: fmt.h, L: fmt.L, ST, brand: pub.brand_color || '#1a1a2e', accent: pub.accent_color || '#e94560', font: resolveFont(pub), fmtKey: opts.format || pub.video_format || templates.DEFAULT_FORMAT, styleKey: opts.style || pub.video_style || templates.DEFAULT_STYLE };
}

// 기사 → 카드 배열
function buildCards(article, pub, images = {}, ctx) {
  ctx = ctx || buildCtx(pub);
  const cards = [];
  const cover = images.cover || null;
  const gallery = Array.isArray(images.gallery) ? images.gallery.filter(Boolean) : [];

  if (cover) cards.push({ base: cover, svg: coverOverlaySvg(ctx, { pubName: pub.name, logoText: pub.logo_text, title: article.title }), dur: 3.2 });
  else cards.push({ base: null, svg: coverSvg(ctx, { pubName: pub.name, logoText: pub.logo_text, title: article.title }), dur: 3.2 });

  const photos = gallery.filter((b) => b !== cover).slice(0, 2);
  const paras = [];
  if (article.summary) paras.push({ heading: '핵심 요약', text: article.summary });
  const bodyParas = String(article.body || '').split(/\n\n+/).map((p) => p.replace(/\s+/g, ' ').trim()).filter((p) => p && !p.startsWith('—'));
  bodyParas.slice(0, 5).forEach((p, i) => paras.push({ heading: i === 0 ? '본문' : '', text: p }));

  const total = photos.length + paras.length;
  let idx = 0;
  photos.forEach((b) => { idx++; cards.push({ base: b, svg: photoOverlaySvg(ctx, { pubName: pub.name, caption: article.title, idx, total }), dur: 3.0 }); });
  paras.forEach((p) => { idx++; cards.push({ base: null, svg: bodySvg(ctx, { pubName: pub.name, idx, total, heading: p.heading || article.title, text: p.text }), dur: 3.0 }); });
  return cards;
}

// 상대 URL(/u/img/...)을 서버 베이스로 절대화
function absUrl(u, baseUrl) {
  if (!u) return u;
  if (/^https?:\/\//i.test(u)) return u;
  if (u.startsWith('/') && baseUrl) return baseUrl.replace(/\/$/, '') + u;
  return u;
}
async function prepareImages(article, W, H, baseUrl) {
  const out = { cover: null, gallery: [] };
  if (!sharp) return out;
  const urls = [];
  if (article.cover_url) urls.push(article.cover_url);
  let gal = [];
  try { gal = JSON.parse(article.gallery || '[]'); } catch (e) { gal = []; }
  if (Array.isArray(gal)) gal.forEach((u) => { if (u && !urls.includes(u)) urls.push(u); });
  const prepared = {};
  for (const u of urls.slice(0, 4)) {
    const raw = await fetchImage(absUrl(u, baseUrl));
    const base = await toCoverBase(raw, W, H);
    if (base) prepared[u] = base;
  }
  out.cover = (article.cover_url && prepared[article.cover_url]) || null;
  out.gallery = (Array.isArray(gal) ? gal : []).map((u) => prepared[u]).filter(Boolean);
  if (!out.cover && out.gallery.length) { out.cover = out.gallery[0]; }
  return out;
}

// 영상 생성. opts: { format, style } (생성 시 override, 없으면 언론사 기본)
async function generateVideo({ article, pub, outDir, format, style, baseUrl }) {
  if (!sharp) throw new Error('sharp 모듈이 필요합니다.');
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
  const ctx = buildCtx(pub, { format, style });
  const W = ctx.W, H = ctx.H;
  const id = 'vid_' + Date.now() + '_' + crypto.randomBytes(3).toString('hex');
  const work = path.join(outDir, id + '_frames');
  fs.mkdirSync(work, { recursive: true });

  const images = await prepareImages(article, W, H, baseUrl);
  const cards = buildCards(article, pub, images, ctx);
  for (let i = 0; i < cards.length; i++) {
    const png = path.join(work, 'c' + String(i).padStart(3, '0') + '.png');
    const svgBuf = Buffer.from(cards[i].svg);
    if (cards[i].base) await sharp(cards[i].base).composite([{ input: svgBuf, top: 0, left: 0 }]).png().toFile(png);
    else await sharp(svgBuf).png().toFile(png);
  }
  const outFile = path.join(outDir, id + '.mp4');
  const pngPath = (i) => path.join(work, 'c' + String(i).padStart(3, '0') + '.png');
  const n = cards.length;
  const TRANS = 0.5;
  const useTransition = (pub.video_transition === undefined ? 1 : pub.video_transition) && n > 1;
  const bgm = pub.bgm_file && fs.existsSync(pub.bgm_file) ? pub.bgm_file : null;
  const bgmVol = Math.max(0, Math.min(100, pub.bgm_volume == null ? 35 : pub.bgm_volume)) / 100;

  const durConcat = cards.reduce((a, c) => a + c.dur, 0);
  const finalDur = useTransition ? durConcat - (n - 1) * TRANS : durConcat;

  let built = false;
  if (useTransition) {
    try {
      const args = ['-y'];
      cards.forEach((c, i) => { args.push('-loop', '1', '-t', String(c.dur), '-i', pngPath(i)); });
      if (bgm) args.push('-stream_loop', '-1', '-i', bgm);
      const fc = [];
      for (let i = 0; i < n; i++) fc.push(`[${i}:v]fps=30,format=yuv420p,scale=${W}:${H}:flags=lanczos,setsar=1,settb=AVTB[v${i}]`);
      let prev = 'v0', acc = cards[0].dur;
      for (let k = 1; k < n; k++) {
        const off = (acc - TRANS).toFixed(3);
        const out = (k === n - 1) ? 'vout' : `x${k}`;
        fc.push(`[${prev}][v${k}]xfade=transition=fade:duration=${TRANS}:offset=${off}[${out}]`);
        prev = out; acc += cards[k].dur - TRANS;
      }
      const map = ['-map', '[vout]'];
      if (bgm) {
        const ai = n, L = finalDur.toFixed(3), fo = Math.max(0, finalDur - 0.8).toFixed(3);
        fc.push(`[${ai}:a]volume=${bgmVol.toFixed(2)},afade=t=in:st=0:d=0.8,afade=t=out:st=${fo}:d=0.8,atrim=0:${L},asetpts=PTS-STARTPTS[aout]`);
        map.push('-map', '[aout]');
      }
      args.push('-filter_complex', fc.join(';'), ...map, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p');
      if (bgm) args.push('-c:a', 'aac', '-b:a', '128k', '-shortest');
      args.push('-movflags', '+faststart', outFile);
      await run('ffmpeg', args);
      built = true;
    } catch (e) { built = false; }
  }

  if (!built) {
    let concat = '';
    cards.forEach((c, i) => { concat += `file '${pngPath(i)}'\nduration ${c.dur}\n`; });
    concat += `file '${pngPath(n - 1)}'\n`;
    const listFile = path.join(work, 'list.txt');
    fs.writeFileSync(listFile, concat);
    const args = ['-y', '-f', 'concat', '-safe', '0', '-i', listFile];
    if (bgm) args.push('-stream_loop', '-1', '-i', bgm);
    args.push('-vf', `fps=30,format=yuv420p,scale=${W}:${H}:flags=lanczos`);
    if (bgm) {
      const L = durConcat.toFixed(3), fo = Math.max(0, durConcat - 0.8).toFixed(3);
      args.push('-af', `volume=${bgmVol.toFixed(2)},afade=t=in:st=0:d=0.8,afade=t=out:st=${fo}:d=0.8`, '-c:a', 'aac', '-b:a', '128k', '-shortest');
    }
    args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-movflags', '+faststart', outFile);
    await run('ffmpeg', args);
  }

  try { fs.rmSync(work, { recursive: true, force: true }); } catch (e) {}
  const size = fs.statSync(outFile).size;
  const withImages = !!(images.cover || images.gallery.length);
  return { id, file: outFile, cards: n, duration: Math.round(finalDur * 10) / 10, size, withImages,
    transition: !!useTransition, bgm: !!bgm, format: ctx.fmtKey, style: ctx.styleKey, w: W, h: H };
}

function available() { return !!sharp; }

module.exports = { generateVideo, available, buildCards, prepareImages, fetchImage, buildCtx };
