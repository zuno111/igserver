'use strict';
// 카드 이미지 자동생성 — 제공자 자동 선택(auto) 또는 IGPRESS_IMAGE_PROVIDER 로 고정
// 우선순위(auto): OPENAI_API_KEY 있으면 OpenAI(gpt-image-1, 유료)
//                 없으면 Pollinations.ai(무료·키 불필요 AI 이미지)
//                 그마저 실패하면 로컬 브랜드 디자인 이미지(설치·네트워크 불필요)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
let sharp = null;
try { sharp = require('sharp'); } catch (e) { sharp = null; }

const OPENAI_KEY = () => process.env.OPENAI_API_KEY || '';
const PROVIDER = () => (process.env.IGPRESS_IMAGE_PROVIDER || 'auto').toLowerCase();

// 현재 어떤 제공자로 생성되는지(설정 UI 표시용)
function status() {
  const p = PROVIDER();
  const base = { styles: styleOptions(), default_style: DEFAULT_STYLE };
  if (p === 'local') return { live: false, provider: 'local', free: true, ...base };
  if (p === 'openai') return { live: !!OPENAI_KEY(), provider: 'openai', free: false, ...base };
  if (p === 'pollinations') return { live: true, provider: 'pollinations', free: true, ...base };
  // auto
  if (OPENAI_KEY()) return { live: true, provider: 'openai', free: false, ...base };
  return { live: true, provider: 'pollinations', free: true, ...base };
}

function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function lighten(hex, amt) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); if (!m) return hex || '#1a1a2e';
  const n = parseInt(m[1], 16); let r = (n >> 16) + amt, g = ((n >> 8) & 255) + amt, b = (n & 255) + amt;
  r = Math.max(0, Math.min(255, r)); g = Math.max(0, Math.min(255, g)); b = Math.max(0, Math.min(255, b));
  return '#' + ((r << 16) | (g << 8) | b).toString(16).padStart(6, '0');
}
function wrap(t, per) {
  const s = String(t || '').replace(/\s+/g, ' ').trim(); const out = []; let cur = '';
  for (const ch of s) { cur += ch; if (cur.length >= per && (ch === ' ' || cur.length >= per + 4)) { out.push(cur.trim()); cur = ''; } }
  if (cur.trim()) out.push(cur.trim()); return out;
}

// 이미지 스타일 프리셋 (자동생성 시 선택)
const STYLES = {
  illustration: { label: '일러스트', suffix: 'Clean modern flat editorial illustration, vector style, no text, no watermark, high quality.' },
  photo:        { label: '사진', suffix: 'Professional editorial news photograph, photorealistic, DSLR, natural lighting, no text, no watermark.' },
  render3d:     { label: '3D', suffix: '3D rendered isometric illustration, soft shadows, octane render, clean studio background, no text, no watermark.' },
  watercolor:   { label: '수채화', suffix: 'Soft watercolor painting illustration, gentle colors, artistic, no text, no watermark.' },
  minimal:      { label: '미니멀', suffix: 'Minimalist flat design, simple geometric shapes, lots of negative space, no text, no watermark.' },
  infographic:  { label: '인포그래픽', suffix: 'News infographic aesthetic, clean icons, data visualization look, flat vector, no text, no watermark.' },
};
const DEFAULT_STYLE = 'illustration';
function styleOptions() { return Object.entries(STYLES).map(([k, v]) => ({ key: k, label: v.label })); }
function isStyle(k) { return !!STYLES[k]; }

// 영어 장면 프롬프트 구성(이미지 모델 품질 향상용 기본 틀)
function buildPrompt(title, summary, extra, style) {
  const base = extra && extra.trim() ? extra.trim()
    : `Editorial news card image about: "${title}". ${summary || ''}`;
  const st = STYLES[style] || STYLES[DEFAULT_STYLE];
  return base + ' ' + st.suffix + ' Vertical-safe composition.';
}

// OpenAI 이미지 생성 → Buffer (jpg/png). 실패 시 throw.
async function openaiImage(prompt, size = '1024x1024') {
  const res = await fetch('https://api.openai.com/v1/images/generations', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + OPENAI_KEY() },
    body: JSON.stringify({ model: process.env.IGPRESS_IMAGE_MODEL || 'gpt-image-1', prompt, size, n: 1 }),
    signal: AbortSignal.timeout(90000),
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error('이미지 생성 실패 ' + res.status + ': ' + ((d.error && d.error.message) || '').slice(0, 160));
  const item = d.data && d.data[0];
  if (item && item.b64_json) return Buffer.from(item.b64_json, 'base64');
  if (item && item.url) {
    const img = await fetch(item.url, { signal: AbortSignal.timeout(30000) });
    if (!img.ok) throw new Error('이미지 다운로드 실패 ' + img.status);
    return Buffer.from(await img.arrayBuffer());
  }
  throw new Error('이미지 데이터를 받지 못했습니다.');
}

// Pollinations.ai 무료 이미지 생성(키·가입 불필요) → Buffer. 실패 시 throw.
async function pollinationsImage(prompt, w = 1024, h = 1024) {
  const seed = Math.floor(Math.random() * 1e6);
  const model = process.env.IGPRESS_POLLINATIONS_MODEL || 'flux';
  const base = process.env.IGPRESS_POLLINATIONS_BASE || 'https://image.pollinations.ai';
  const url = `${base}/prompt/${encodeURIComponent(prompt)}?width=${w}&height=${h}&nologo=true&model=${encodeURIComponent(model)}&seed=${seed}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(100000), headers: { 'user-agent': 'igPress/1.0', accept: 'image/*' } });
  if (!res.ok) throw new Error('무료 이미지 생성 실패 ' + res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1200) throw new Error('무료 이미지 응답이 비었습니다.');
  return buf;
}

// 로컬 브랜드 디자인 이미지 → Buffer (sharp 필요)
async function localDesignBuffer({ title, brand, accent }) {
  if (!sharp) throw new Error('로컬 이미지 생성에는 sharp가 필요합니다.');
  const g2 = lighten(brand || '#1a1a2e', 46), W = 1080, H = 1080;
  const lines = wrap(title || '뉴스', 12).slice(0, 3);
  const lh = Math.round(H * 0.075), startY = Math.round(H * 0.66);
  const tspans = lines.map((l, i) => `<tspan x="${Math.round(W * 0.08)}" y="${startY + i * lh}">${esc(l)}</tspan>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${brand || '#1a1a2e'}"/><stop offset="1" stop-color="${g2}"/></linearGradient>
      <radialGradient id="glow" cx="0.7" cy="0.32" r="0.5"><stop offset="0" stop-color="${accent || '#e94560'}" stop-opacity="0.55"/><stop offset="1" stop-color="${accent || '#e94560'}" stop-opacity="0"/></radialGradient>
    </defs>
    <rect width="${W}" height="${H}" fill="url(#bg)"/>
    <circle cx="${Math.round(W * 0.72)}" cy="${Math.round(H * 0.3)}" r="${Math.round(W * 0.26)}" fill="url(#glow)"/>
    <circle cx="${Math.round(W * 0.3)}" cy="${Math.round(H * 0.24)}" r="${Math.round(W * 0.05)}" fill="#ffffff" opacity="0.12"/>
    <rect x="${Math.round(W * 0.08)}" y="${Math.round(H * 0.56)}" width="${Math.round(W * 0.12)}" height="12" rx="6" fill="${accent || '#e94560'}"/>
    <text font-family="Noto Sans CJK KR, Pretendard, sans-serif" font-size="${Math.round(H * 0.058)}" font-weight="900" fill="#ffffff" letter-spacing="-1">${tspans}</text>
  </svg>`;
  return await sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toBuffer();
}

// 생성 → 파일 저장. 반환 { file, filename, provider }
// provider 인자로 특정 제공자 강제 가능(openai/pollinations/local). 없으면 설정/자동.
async function generate({ title, summary, brand, accent, prompt, outDir, provider, style }) {
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
  const id = 'img_' + Date.now() + '_' + crypto.randomBytes(3).toString('hex');
  const p = buildPrompt(title, summary, prompt, style);
  const want = (provider || PROVIDER());
  let buf, used, ext = '.jpg';

  const doOpenAI = async () => { buf = await openaiImage(p); used = 'openai'; ext = '.png'; };
  const doPoll = async () => { buf = await pollinationsImage(p); used = 'pollinations'; ext = '.jpg'; };
  const doLocal = async () => { buf = await localDesignBuffer({ title, brand, accent }); used = 'local'; ext = '.jpg'; };

  try {
    if (want === 'openai') await doOpenAI();
    else if (want === 'pollinations') await doPoll();
    else if (want === 'local') await doLocal();
    else { // auto
      if (OPENAI_KEY()) await doOpenAI();
      else await doPoll();
    }
  } catch (e) {
    // 지정/자동 제공자 실패 시 로컬 디자인으로 폴백(명시적 local 실패는 그대로 throw)
    if (want === 'local') throw e;
    try { await doLocal(); } catch (e2) { throw e; }
  }

  const filename = id + ext;
  const file = path.join(outDir, filename);
  fs.writeFileSync(file, buf);
  return { file, filename, provider: used };
}

module.exports = { generate, status, styleOptions, isStyle, DEFAULT_STYLE };
