#!/usr/bin/env node
'use strict';
const path = require('path');
const fs = require('fs');

// .env 간단 로더 (추가 의존성 없이). 실행 위치 또는 프로젝트 폴더의 .env 를 읽음
(function loadEnv() {
  const dirs = [process.cwd(), __dirname];
  if (process.pkg) dirs.unshift(path.dirname(process.execPath));
  for (const d of dirs) {
    const f = path.join(d, '.env');
    try {
      if (fs.existsSync(f)) {
        fs.readFileSync(f, 'utf8').split(/\r?\n/).forEach((line) => {
          const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
          if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) {
            process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
          }
        });
        break;
      }
    } catch (e) {}
  }
})();

const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const db = require('./lib/db');
const ai = require('./lib/ai');
const sources = require('./lib/sources');
const mailer = require('./lib/mailer');
const video = require('./lib/video');
const youtube = require('./lib/youtube');
const instagram = require('./lib/instagram');
const tiktok = require('./lib/tiktok');
const fonts = require('./lib/fonts');
const templates = require('./lib/templates');
const imagegen = require('./lib/imagegen');
const { slugify, uniqueSlug, escapeHtml } = require('./lib/util');
fonts.registerBundledFonts(); // 번들 고딕 폰트를 fontconfig에 등록(영상 렌더용)

const app = express();
const PORT = process.env.PORT || 4100;
const LOCAL_BASE = 'http://127.0.0.1:' + PORT; // 내부에서 /u/img 등 상대 자원 접근용
const JWT_SECRET = process.env.JWT_SECRET || 'igpress-dev-secret-change-me';
const PUBLIC_DIR = path.join(__dirname, 'public');

app.use(express.json({ limit: '2mb' }));
app.use(express.static(PUBLIC_DIR));

// ---------- 공통 헬퍼 ----------
function sign(user) {
  return jwt.sign({ uid: user.id, email: user.email, name: user.name }, JWT_SECRET, { expiresIn: '30d' });
}
function auth(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return res.status(401).json({ error: '로그인이 필요합니다.' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch (e) {
    res.status(401).json({ error: '세션이 만료되었습니다. 다시 로그인해 주세요.' });
  }
}
// 민감정보(비밀번호) 마스킹 후 반환
function safePub(pub) {
  if (!pub) return pub;
  const { smtp_pass, yt_client_secret, yt_refresh_token,
    ig_access_token, tiktok_access_token, tiktok_refresh_token, tiktok_client_secret, bgm_file, ...rest } = pub;
  rest.smtp_pass_set = !!smtp_pass; // 설정 여부만 노출
  rest.yt_secret_set = !!yt_client_secret;
  rest.yt_token_set = !!yt_refresh_token;
  rest.ig_token_set = !!ig_access_token;
  rest.tiktok_token_set = !!(tiktok_access_token || tiktok_refresh_token);
  rest.tiktok_secret_set = !!tiktok_client_secret;
  rest.bgm_set = !!bgm_file;
  return rest;
}
// 멤버십 확인 (owner/editor/reporter). minRole 기준 이상이어야 통과
const ROLE_RANK = { reporter: 1, editor: 2, owner: 3 };
function requireMember(pubId, uid, minRole = 'reporter') {
  const m = db.prepare('SELECT * FROM memberships WHERE publication_id=? AND user_id=?').get(pubId, uid);
  if (!m) return null;
  if (ROLE_RANK[m.role] < ROLE_RANK[minRole]) return null;
  return m;
}
function wrap(fn) {
  return (req, res) => {
    try { fn(req, res); } catch (e) {
      console.error('[ERR]', req.method, req.path, '-', e.message);
      res.status(500).json({ error: '서버 오류: ' + e.message });
    }
  };
}
function wrapAsync(fn) {
  return async (req, res) => {
    try { await fn(req, res); } catch (e) {
      console.error('[ERR]', req.method, req.path, '-', e.message);
      res.status(500).json({ error: '서버 오류: ' + e.message });
    }
  };
}

// ---------- 인증 ----------
app.post('/api/auth/register', wrap((req, res) => {
  const { email, password, name } = req.body || {};
  if (!email || !password || !name) return res.status(400).json({ error: '이메일·비밀번호·이름을 모두 입력해 주세요.' });
  if (String(password).length < 6) return res.status(400).json({ error: '비밀번호는 6자 이상이어야 합니다.' });
  const exists = db.prepare('SELECT id FROM users WHERE email=?').get(email);
  if (exists) return res.status(409).json({ error: '이미 가입된 이메일입니다.' });
  const hash = bcrypt.hashSync(String(password), 10);
  const info = db.prepare('INSERT INTO users (email, password, name) VALUES (?,?,?)').run(email, hash, name);
  const user = db.prepare('SELECT id,email,name FROM users WHERE id=?').get(info.lastInsertRowid);
  res.json({ token: sign(user), user });
}));

app.post('/api/auth/login', wrap((req, res) => {
  const { email, password } = req.body || {};
  const user = db.prepare('SELECT * FROM users WHERE email=?').get(email || '');
  if (!user || !bcrypt.compareSync(String(password || ''), user.password))
    return res.status(401).json({ error: '이메일 또는 비밀번호가 올바르지 않습니다.' });
  res.json({ token: sign(user), user: { id: user.id, email: user.email, name: user.name } });
}));

app.get('/api/me', auth, wrap((req, res) => {
  const user = db.prepare('SELECT id,email,name,created_at FROM users WHERE id=?').get(req.user.uid);
  res.json({ user });
}));

// ---------- 언론사 창간/관리 ----------
app.get('/api/publications/check-slug', auth, wrap((req, res) => {
  const slug = slugify(req.query.slug || '');
  const taken = !!db.prepare('SELECT id FROM publications WHERE slug=?').get(slug);
  res.json({ slug, available: !taken });
}));

app.post('/api/publications', auth, wrap((req, res) => {
  const b = req.body || {};
  if (!b.name) return res.status(400).json({ error: '언론사 이름을 입력해 주세요.' });
  let base = slugify(b.slug || b.name, 'press');
  const slug = uniqueSlug(base, (s) => !!db.prepare('SELECT id FROM publications WHERE slug=?').get(s));
  const info = db.prepare(`INSERT INTO publications
    (owner_id, slug, name, tagline, description, brand_color, accent_color, logo_text, publisher, contact)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
    req.user.uid, slug, b.name, b.tagline || '', b.description || '',
    b.brand_color || '#1a1a2e', b.accent_color || '#e94560',
    b.logo_text || b.name, b.publisher || req.user.name, b.contact || req.user.email
  );
  const pubId = info.lastInsertRowid;
  db.prepare('INSERT INTO memberships (publication_id, user_id, role, pen_name) VALUES (?,?,?,?)')
    .run(pubId, req.user.uid, 'owner', req.user.name);
  // 기본 카테고리
  const defaults = [['속보', '속보'], ['정치', '정치'], ['경제', '경제'], ['사회', '사회'], ['문화', '문화'], ['오피니언', '오피니언']];
  const ins = db.prepare('INSERT INTO categories (publication_id, name, slug, sort_order) VALUES (?,?,?,?)');
  defaults.forEach((c, i) => ins.run(pubId, c[0], c[1], i));
  const pub = db.prepare('SELECT * FROM publications WHERE id=?').get(pubId);
  res.json({ publication: pub });
}));

app.get('/api/publications', auth, wrap((req, res) => {
  const rows = db.prepare(`
    SELECT p.*, m.role,
      (SELECT COUNT(*) FROM articles a WHERE a.publication_id=p.id AND a.status='published') AS published_count,
      (SELECT COUNT(*) FROM subscribers s WHERE s.publication_id=p.id) AS subscriber_count
    FROM publications p
    JOIN memberships m ON m.publication_id=p.id AND m.user_id=?
    ORDER BY p.created_at DESC`).all(req.user.uid);
  res.json({ publications: rows.map(safePub) });
}));

app.get('/api/publications/:id', auth, wrap((req, res) => {
  const pubId = +req.params.id;
  const m = requireMember(pubId, req.user.uid);
  if (!m) return res.status(403).json({ error: '접근 권한이 없습니다.' });
  const pub = db.prepare('SELECT * FROM publications WHERE id=?').get(pubId);
  res.json({ publication: safePub(pub), role: m.role });
}));

app.put('/api/publications/:id', auth, wrap((req, res) => {
  const pubId = +req.params.id;
  if (!requireMember(pubId, req.user.uid, 'editor')) return res.status(403).json({ error: '편집 권한이 없습니다.' });
  const b = req.body || {};
  const fields = ['name', 'tagline', 'description', 'brand_color', 'accent_color', 'logo_text', 'publisher', 'contact', 'ad_client', 'ad_slot', 'rsshub_base', 'webhook_url', 'smtp_host', 'smtp_user', 'smtp_pass', 'smtp_from', 'site_url', 'yt_client_id', 'yt_client_secret', 'yt_refresh_token',
    'ig_user_id', 'ig_access_token', 'tiktok_access_token', 'tiktok_refresh_token', 'tiktok_client_key', 'tiktok_client_secret'];
  if (b.smtp_port !== undefined) { const sp = parseInt(b.smtp_port, 10); if (sp > 0) { db.prepare('UPDATE publications SET smtp_port=? WHERE id=?').run(sp, pubId); } }
  if (b.auto_video_privacy !== undefined && ['private', 'unlisted', 'public'].includes(b.auto_video_privacy)) {
    db.prepare('UPDATE publications SET auto_video_privacy=? WHERE id=?').run(b.auto_video_privacy, pubId);
  }
  // 폰트 설정(고딕 계열만 허용 — 레지스트리에 없는 키는 무시)
  if (b.video_font !== undefined && fonts.isVideoFont(b.video_font)) db.prepare('UPDATE publications SET video_font=? WHERE id=?').run(b.video_font, pubId);
  if (b.web_font !== undefined && fonts.isWebFont(b.web_font)) db.prepare('UPDATE publications SET web_font=? WHERE id=?').run(b.web_font, pubId);
  // 영상 템플릿(규격·스타일)
  if (b.video_format !== undefined && templates.isFormat(b.video_format)) db.prepare('UPDATE publications SET video_format=? WHERE id=?').run(b.video_format, pubId);
  if (b.video_style !== undefined && templates.isStyle(b.video_style)) db.prepare('UPDATE publications SET video_style=? WHERE id=?').run(b.video_style, pubId);
  // 자동 업로드 대상 플랫폼(유효 값만)
  if (b.auto_platforms !== undefined) {
    const list = (Array.isArray(b.auto_platforms) ? b.auto_platforms : String(b.auto_platforms).split(','))
      .map((s) => String(s).trim()).filter((p) => ['youtube', 'instagram', 'tiktok'].includes(p));
    db.prepare('UPDATE publications SET auto_platforms=? WHERE id=?').run(list.join(','), pubId);
  }
  // 예약/알림 정수 필드
  [['instant_notify', 0, 1], ['nl_schedule_day', -1, 7], ['nl_schedule_hour', 0, 23], ['nl_schedule_count', 1, 15], ['nl_include_report', 0, 1], ['nl_segment', 0, 1],
   ['auto_video', 0, 1], ['auto_video_upload', 0, 1], ['auto_video_delay_min', 0, 1440],
   ['video_transition', 0, 1], ['bgm_volume', 0, 100]].forEach(([f, lo, hi]) => {
    if (b[f] !== undefined) { let v = parseInt(b[f], 10); if (!isNaN(v)) { v = Math.max(lo, Math.min(hi, v)); db.prepare(`UPDATE publications SET ${f}=? WHERE id=?`).run(v, pubId); } }
  });
  const sets = [], vals = [];
  fields.forEach((f) => { if (b[f] !== undefined) { sets.push(f + '=?'); vals.push(b[f]); } });
  if (b.ads_enabled !== undefined) { sets.push('ads_enabled=?'); vals.push(b.ads_enabled ? 1 : 0); }
  if (sets.length) { vals.push(pubId); db.prepare(`UPDATE publications SET ${sets.join(',')} WHERE id=?`).run(...vals); }
  res.json({ publication: safePub(db.prepare('SELECT * FROM publications WHERE id=?').get(pubId)) });
}));

app.get('/api/publications/:id/stats', auth, wrap((req, res) => {
  const pubId = +req.params.id;
  if (!requireMember(pubId, req.user.uid)) return res.status(403).json({ error: '접근 권한이 없습니다.' });
  const published = db.prepare("SELECT COUNT(*) c FROM articles WHERE publication_id=? AND status='published'").get(pubId).c;
  const drafts = db.prepare("SELECT COUNT(*) c FROM articles WHERE publication_id=? AND status='draft'").get(pubId).c;
  const views = db.prepare('SELECT COALESCE(SUM(views),0) v FROM articles WHERE publication_id=?').get(pubId).v;
  const subs = db.prepare('SELECT COUNT(*) c FROM subscribers WHERE publication_id=?').get(pubId).c;
  const members = db.prepare('SELECT COUNT(*) c FROM memberships WHERE publication_id=?').get(pubId).c;
  res.json({ stats: { published, drafts, views, subscribers: subs, members } });
}));

// ---------- 카테고리 ----------
app.get('/api/publications/:id/categories', auth, wrap((req, res) => {
  const pubId = +req.params.id;
  if (!requireMember(pubId, req.user.uid)) return res.status(403).json({ error: '접근 권한이 없습니다.' });
  res.json({ categories: db.prepare('SELECT * FROM categories WHERE publication_id=? ORDER BY sort_order,id').all(pubId) });
}));
app.post('/api/publications/:id/categories', auth, wrap((req, res) => {
  const pubId = +req.params.id;
  if (!requireMember(pubId, req.user.uid, 'editor')) return res.status(403).json({ error: '편집 권한이 없습니다.' });
  const name = (req.body?.name || '').trim();
  if (!name) return res.status(400).json({ error: '카테고리 이름을 입력해 주세요.' });
  const base = slugify(name, 'cat');
  const slug = uniqueSlug(base, (s) => !!db.prepare('SELECT id FROM categories WHERE publication_id=? AND slug=?').get(pubId, s));
  const n = db.prepare('SELECT COALESCE(MAX(sort_order),0)+1 n FROM categories WHERE publication_id=?').get(pubId).n;
  db.prepare('INSERT INTO categories (publication_id,name,slug,sort_order) VALUES (?,?,?,?)').run(pubId, name, slug, n);
  res.json({ categories: db.prepare('SELECT * FROM categories WHERE publication_id=? ORDER BY sort_order,id').all(pubId) });
}));
app.delete('/api/categories/:id', auth, wrap((req, res) => {
  const cat = db.prepare('SELECT * FROM categories WHERE id=?').get(+req.params.id);
  if (!cat) return res.status(404).json({ error: '없는 카테고리입니다.' });
  if (!requireMember(cat.publication_id, req.user.uid, 'editor')) return res.status(403).json({ error: '편집 권한이 없습니다.' });
  db.prepare('DELETE FROM categories WHERE id=?').run(cat.id);
  res.json({ ok: true });
}));

// ---------- 기사 ----------
app.get('/api/publications/:id/articles', auth, wrap((req, res) => {
  const pubId = +req.params.id;
  if (!requireMember(pubId, req.user.uid)) return res.status(403).json({ error: '접근 권한이 없습니다.' });
  const rows = db.prepare(`
    SELECT a.id,a.title,a.slug,a.summary,a.status,a.is_lead,a.views,a.source,a.published_at,a.created_at,a.updated_at,
           c.name AS category, u.name AS author
    FROM articles a
    LEFT JOIN categories c ON c.id=a.category_id
    LEFT JOIN users u ON u.id=a.author_id
    WHERE a.publication_id=? ORDER BY a.updated_at DESC`).all(pubId);
  res.json({ articles: rows });
}));

app.post('/api/publications/:id/articles', auth, wrap((req, res) => {
  const pubId = +req.params.id;
  if (!requireMember(pubId, req.user.uid)) return res.status(403).json({ error: '접근 권한이 없습니다.' });
  const b = req.body || {};
  if (!b.title || !b.body) return res.status(400).json({ error: '제목과 본문을 입력해 주세요.' });
  const base = slugify(b.title, 'article');
  const slug = uniqueSlug(base, (s) => !!db.prepare('SELECT id FROM articles WHERE publication_id=? AND slug=?').get(pubId, s));
  const member = db.prepare('SELECT pen_name FROM memberships WHERE publication_id=? AND user_id=?').get(pubId, req.user.uid);
  const info = db.prepare(`INSERT INTO articles
    (publication_id,author_id,category_id,title,slug,summary,body,cover_url,byline,status,is_lead,source,published_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'))`).run(
    pubId, req.user.uid, b.category_id || null, b.title, slug, b.summary || '', b.body,
    b.cover_url || '', b.byline || member?.pen_name || req.user.name,
    b.status === 'published' ? 'published' : 'draft', b.is_lead ? 1 : 0,
    b.source || 'manual', b.status === 'published' ? new Date().toISOString() : null
  );
  res.json({ article: db.prepare('SELECT * FROM articles WHERE id=?').get(info.lastInsertRowid) });
  if (b.status === 'published') { notifyOnPublish(info.lastInsertRowid); autoVideoOnPublish(info.lastInsertRowid); }
}));

app.get('/api/articles/:id', auth, wrap((req, res) => {
  const a = db.prepare('SELECT * FROM articles WHERE id=?').get(+req.params.id);
  if (!a) return res.status(404).json({ error: '없는 기사입니다.' });
  if (!requireMember(a.publication_id, req.user.uid)) return res.status(403).json({ error: '접근 권한이 없습니다.' });
  res.json({ article: a });
}));

app.put('/api/articles/:id', auth, wrap((req, res) => {
  const a = db.prepare('SELECT * FROM articles WHERE id=?').get(+req.params.id);
  if (!a) return res.status(404).json({ error: '없는 기사입니다.' });
  if (!requireMember(a.publication_id, req.user.uid)) return res.status(403).json({ error: '접근 권한이 없습니다.' });
  const b = req.body || {};
  const fields = ['title', 'summary', 'body', 'cover_url', 'byline', 'category_id', 'is_lead'];
  const sets = [], vals = [];
  fields.forEach((f) => {
    if (b[f] !== undefined) { sets.push(f + '=?'); vals.push(f === 'is_lead' ? (b[f] ? 1 : 0) : b[f]); }
  });
  sets.push("updated_at=datetime('now')");
  if (sets.length) { vals.push(a.id); db.prepare(`UPDATE articles SET ${sets.join(',')} WHERE id=?`).run(...vals); }
  res.json({ article: db.prepare('SELECT * FROM articles WHERE id=?').get(a.id) });
}));

// ---------- 카드 이미지 (기사별) ----------
const IMG_DIR = path.join(process.env.IGPRESS_DATA_DIR || path.join(__dirname, 'data'), 'uploads', 'img');
// 공개 이미지 서빙 (지면·메일·영상에서 사용)
app.get('/u/img/:file', (req, res) => {
  const f = String(req.params.file).replace(/[^a-zA-Z0-9._-]/g, '');
  const fp = path.join(IMG_DIR, f);
  if (!f || !fp.startsWith(IMG_DIR) || !fs.existsSync(fp)) return res.status(404).end();
  const ext = path.extname(f).toLowerCase();
  res.setHeader('content-type', ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg');
  res.setHeader('cache-control', 'public, max-age=86400');
  fs.createReadStream(fp).pipe(res);
});
// 기사 전체 이미지 = [cover_url, ...gallery] 중 유효값
function getArticleImages(a) {
  const arr = [];
  if (a.cover_url) arr.push(a.cover_url);
  try { const g = JSON.parse(a.gallery || '[]'); if (Array.isArray(g)) g.forEach((u) => { if (u) arr.push(u); }); } catch (e) {}
  return arr;
}
function setArticleImages(articleId, arr) {
  const list = (arr || []).filter(Boolean).slice(0, 12);
  db.prepare("UPDATE articles SET cover_url=?, gallery=?, updated_at=datetime('now') WHERE id=?")
    .run(list[0] || '', JSON.stringify(list.slice(1)), articleId);
  return list;
}
function loadArticleForEdit(req, res) {
  const a = db.prepare('SELECT * FROM articles WHERE id=?').get(+req.params.id);
  if (!a) { res.status(404).json({ error: '없는 기사입니다.' }); return null; }
  if (!requireMember(a.publication_id, req.user.uid)) { res.status(403).json({ error: '접근 권한이 없습니다.' }); return null; }
  return a;
}

// 카드 이미지 목록
app.get('/api/articles/:id/images', auth, wrap((req, res) => {
  const a = loadArticleForEdit(req, res); if (!a) return;
  res.json({ images: getArticleImages(a), generator: imagegen.status() });
}));
// 전체 이미지 설정(순서 변경·삭제·표지 지정) — images 배열의 0번이 표지
app.put('/api/articles/:id/images', auth, wrap((req, res) => {
  const a = loadArticleForEdit(req, res); if (!a) return;
  const arr = Array.isArray(req.body?.images) ? req.body.images.map(String) : [];
  res.json({ images: setArticleImages(a.id, arr) });
}));
// URL로 이미지 추가
app.post('/api/articles/:id/images/url', auth, wrap((req, res) => {
  const a = loadArticleForEdit(req, res); if (!a) return;
  const url = String(req.body?.url || '').trim();
  if (!/^https?:\/\//i.test(url) && !url.startsWith('/u/img/')) return res.status(400).json({ error: '올바른 이미지 URL이 아닙니다.' });
  res.json({ images: setArticleImages(a.id, getArticleImages(a).concat(url)) });
}));
// 파일 업로드로 이미지 추가 (raw body)
app.post('/api/articles/:id/images', auth, express.raw({ type: () => true, limit: '12mb' }), wrap((req, res) => {
  const a = loadArticleForEdit(req, res); if (!a) return;
  const buf = req.body;
  if (!buf || !buf.length) return res.status(400).json({ error: '이미지 파일이 비어 있습니다.' });
  if (!fs.existsSync(IMG_DIR)) fs.mkdirSync(IMG_DIR, { recursive: true });
  const nameRaw = (req.query.name || 'image.jpg').toString();
  let ext = (path.extname(nameRaw) || '.jpg').toLowerCase().replace(/[^.a-z0-9]/g, '');
  if (!['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext)) ext = '.jpg';
  const filename = 'up_' + Date.now() + '_' + crypto.randomBytes(3).toString('hex') + ext;
  fs.writeFileSync(path.join(IMG_DIR, filename), buf);
  res.json({ images: setArticleImages(a.id, getArticleImages(a).concat('/u/img/' + filename)) });
}));
// 이미지 자동생성(AI 또는 로컬 디자인)
app.post('/api/articles/:id/images/generate', auth, wrapAsync(async (req, res) => {
  const a = loadArticleForEdit(req, res); if (!a) return;
  const pub = db.prepare('SELECT brand_color,accent_color FROM publications WHERE id=?').get(a.publication_id);
  const b = req.body || {};
  const style = imagegen.isStyle(b.style) ? b.style : undefined;
  const count = Math.max(1, Math.min(4, parseInt(b.count, 10) || 1)); // 한 번에 최대 4장
  try {
    if (!fs.existsSync(IMG_DIR)) fs.mkdirSync(IMG_DIR, { recursive: true });
    const added = [];
    let provider = '';
    for (let i = 0; i < count; i++) {
      const out = await imagegen.generate({ title: a.title, summary: a.summary, brand: pub.brand_color, accent: pub.accent_color, prompt: b.prompt, style, outDir: IMG_DIR });
      added.push('/u/img/' + out.filename); provider = out.provider;
    }
    res.json({ images: setArticleImages(a.id, getArticleImages(a).concat(added)), provider, added });
  } catch (e) { res.status(502).json({ error: '이미지 생성 실패: ' + e.message }); }
}));

app.post('/api/articles/:id/publish', auth, wrap((req, res) => {
  const a = db.prepare('SELECT * FROM articles WHERE id=?').get(+req.params.id);
  if (!a) return res.status(404).json({ error: '없는 기사입니다.' });
  if (!requireMember(a.publication_id, req.user.uid)) return res.status(403).json({ error: '접근 권한이 없습니다.' });
  const wasPublished = a.status === 'published';
  const pubAt = a.published_at || new Date().toISOString();
  db.prepare("UPDATE articles SET status='published', published_at=?, updated_at=datetime('now') WHERE id=?").run(pubAt, a.id);
  res.json({ article: db.prepare('SELECT * FROM articles WHERE id=?').get(a.id) });
  // 새로 발행된 경우에만 즉시 알림 + 자동 영상 (응답 후 비동기)
  if (!wasPublished) { notifyOnPublish(a.id); autoVideoOnPublish(a.id); }
}));

app.post('/api/articles/:id/unpublish', auth, wrap((req, res) => {
  const a = db.prepare('SELECT * FROM articles WHERE id=?').get(+req.params.id);
  if (!a) return res.status(404).json({ error: '없는 기사입니다.' });
  if (!requireMember(a.publication_id, req.user.uid)) return res.status(403).json({ error: '접근 권한이 없습니다.' });
  db.prepare("UPDATE articles SET status='draft', updated_at=datetime('now') WHERE id=?").run(a.id);
  res.json({ article: db.prepare('SELECT * FROM articles WHERE id=?').get(a.id) });
}));

app.delete('/api/articles/:id', auth, wrap((req, res) => {
  const a = db.prepare('SELECT * FROM articles WHERE id=?').get(+req.params.id);
  if (!a) return res.status(404).json({ error: '없는 기사입니다.' });
  if (!requireMember(a.publication_id, req.user.uid, 'editor')) return res.status(403).json({ error: '삭제 권한이 없습니다(편집자 이상).' });
  db.prepare('DELETE FROM articles WHERE id=?').run(a.id);
  res.json({ ok: true });
}));

// ---------- 필진/멤버 ----------
app.get('/api/publications/:id/members', auth, wrap((req, res) => {
  const pubId = +req.params.id;
  if (!requireMember(pubId, req.user.uid)) return res.status(403).json({ error: '접근 권한이 없습니다.' });
  const rows = db.prepare(`SELECT m.id,m.role,m.pen_name,u.name,u.email
    FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.publication_id=? ORDER BY
    CASE m.role WHEN 'owner' THEN 0 WHEN 'editor' THEN 1 ELSE 2 END, m.created_at`).all(pubId);
  res.json({ members: rows });
}));
app.post('/api/publications/:id/members', auth, wrap((req, res) => {
  const pubId = +req.params.id;
  if (!requireMember(pubId, req.user.uid, 'owner')) return res.status(403).json({ error: '필진 초대는 발행인만 가능합니다.' });
  const { email, role } = req.body || {};
  const u = db.prepare('SELECT * FROM users WHERE email=?').get(email || '');
  if (!u) return res.status(404).json({ error: '해당 이메일로 가입된 사용자가 없습니다. 먼저 회원가입을 안내해 주세요.' });
  const r = ['editor', 'reporter'].includes(role) ? role : 'reporter';
  try {
    db.prepare('INSERT INTO memberships (publication_id,user_id,role,pen_name) VALUES (?,?,?,?)').run(pubId, u.id, r, u.name);
  } catch (e) {
    return res.status(409).json({ error: '이미 소속된 필진입니다.' });
  }
  res.json({ ok: true });
}));

// ---------- AI 기사 생성 ----------
app.get('/api/ai/status', wrap((req, res) => { res.json(ai.status()); }));
app.post('/api/ai/generate', auth, wrapAsync(async (req, res) => {
  const b = req.body || {};
  const pubId = +b.publication_id;
  if (!requireMember(pubId, req.user.uid)) return res.status(403).json({ error: '접근 권한이 없습니다.' });
  if (!b.topic) return res.status(400).json({ error: '기사 주제를 입력해 주세요.' });
  const pub = db.prepare('SELECT name FROM publications WHERE id=?').get(pubId);
  let cat = '';
  if (b.category_id) { const c = db.prepare('SELECT name FROM categories WHERE id=?').get(+b.category_id); cat = c?.name || ''; }
  const result = await ai.generateArticle({
    topic: b.topic, keywords: b.keywords, tone: b.tone, length: b.length,
    category: cat, publicationName: pub?.name,
  });
  res.json({ draft: result });
}));

// ---------- 외부 소스 모니터링 ----------
app.get('/api/publications/:id/sources', auth, wrap((req, res) => {
  const pubId = +req.params.id;
  if (!requireMember(pubId, req.user.uid)) return res.status(403).json({ error: '접근 권한이 없습니다.' });
  const rows = db.prepare(`SELECT s.*, c.name AS category,
    (SELECT COUNT(*) FROM ingested_items i WHERE i.source_id=s.id AND i.status='generated') AS generated_count
    FROM sources s LEFT JOIN categories c ON c.id=s.category_id
    WHERE s.publication_id=? ORDER BY s.created_at DESC`).all(pubId);
  res.json({ sources: rows });
}));

app.post('/api/publications/:id/sources', auth, wrapAsync(async (req, res) => {
  const pubId = +req.params.id;
  if (!requireMember(pubId, req.user.uid, 'editor')) return res.status(403).json({ error: '소스 등록은 편집자 이상만 가능합니다.' });
  const b = req.body || {};
  const platform = ['youtube', 'instagram', 'tiktok', 'twitter', 'naverblog'].includes(b.platform) ? b.platform : 'rss';
  const input = String(b.feed_url || '').trim();
  if (!input) return res.status(400).json({ error: platform === 'rss' ? 'RSS/피드 주소를 입력해 주세요.' : '채널 ID, 핸들 또는 피드 주소를 입력해 주세요.' });

  // 언론사별 RSSHub 베이스(설정) → 없으면 서버 환경변수
  const pubRow = db.prepare('SELECT rsshub_base FROM publications WHERE id=?').get(pubId);
  const rsshubBase = (pubRow?.rsshub_base || process.env.IGPRESS_RSSHUB_BASE || '').trim();

  let url = sources.buildFeedUrl(platform, input, { rsshubBase });
  // 유튜브 핸들(@name)인데 채널ID 변환이 필요한 경우: API 키 있으면 resolve
  if (!url && platform === 'youtube') {
    const cid = await sources.resolveYouTubeChannelId(input);
    if (cid) url = sources.buildFeedUrl('youtube', cid);
  }
  if (!url) {
    if (platform === 'youtube') return res.status(400).json({ error: '유튜브 채널 ID(UC...로 시작) 또는 채널 URL을 넣어 주세요. 핸들(@이름)로 등록하려면 서버에 YOUTUBE_API_KEY가 필요합니다.' });
    const PLAT_KR = { instagram: '인스타그램', tiktok: '틱톡', twitter: 'X(트위터)', naverblog: '네이버 블로그' };
    if (PLAT_KR[platform]) return res.status(400).json({ error: `${PLAT_KR[platform]}은(는) RSS 브릿지가 필요합니다. 언론사 설정에서 RSS 브릿지 주소(RSSHub)를 저장하면 계정명만으로 등록할 수 있고, 또는 전체 피드 주소를 직접 넣어 주세요.` });
    return res.status(400).json({ error: '피드 주소를 확인해 주세요.' });
  }

  // 등록 전 연결 검증: 실제로 피드를 한 번 당겨봄 (실패해도 등록은 허용하되 경고 반환)
  let verify = { ok: false, items: 0, warning: '' };
  try {
    const items = await sources.pullFeed(url);
    verify = { ok: true, items: items.length, warning: '' };
  } catch (e) {
    verify = { ok: false, items: 0, warning: '피드 연결 확인 실패: ' + e.message + ' (주소/브릿지 상태를 확인하세요. 소스는 등록되며 나중에 수집을 재시도할 수 있습니다.)' };
  }

  const info = db.prepare(`INSERT INTO sources
    (publication_id,name,feed_url,platform,handle,subject_name,category_id,tone,length,auto_publish,show_source,active)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,1)`).run(
    pubId, b.name || b.subject_name || input, url, platform, input, (b.subject_name || b.name || '').trim(),
    b.category_id || null, b.tone || 'neutral', b.length || 'medium',
    b.auto_publish ? 1 : 0, b.show_source === false ? 0 : 1);
  res.json({ source: db.prepare('SELECT * FROM sources WHERE id=?').get(info.lastInsertRowid), verify });
}));

app.put('/api/sources/:id', auth, wrap((req, res) => {
  const s = db.prepare('SELECT * FROM sources WHERE id=?').get(+req.params.id);
  if (!s) return res.status(404).json({ error: '없는 소스입니다.' });
  if (!requireMember(s.publication_id, req.user.uid, 'editor')) return res.status(403).json({ error: '편집 권한이 없습니다.' });
  const b = req.body || {};
  const fields = ['name', 'feed_url', 'category_id', 'tone', 'length'];
  const sets = [], vals = [];
  fields.forEach((f) => { if (b[f] !== undefined) { sets.push(f + '=?'); vals.push(b[f]); } });
  ['auto_publish', 'show_source', 'active'].forEach((f) => { if (b[f] !== undefined) { sets.push(f + '=?'); vals.push(b[f] ? 1 : 0); } });
  if (sets.length) { vals.push(s.id); db.prepare(`UPDATE sources SET ${sets.join(',')} WHERE id=?`).run(...vals); }
  res.json({ source: db.prepare('SELECT * FROM sources WHERE id=?').get(s.id) });
}));

app.delete('/api/sources/:id', auth, wrap((req, res) => {
  const s = db.prepare('SELECT * FROM sources WHERE id=?').get(+req.params.id);
  if (!s) return res.status(404).json({ error: '없는 소스입니다.' });
  if (!requireMember(s.publication_id, req.user.uid, 'editor')) return res.status(403).json({ error: '편집 권한이 없습니다.' });
  db.prepare('DELETE FROM sources WHERE id=?').run(s.id);
  res.json({ ok: true });
}));

app.get('/api/publications/:id/ingested', auth, wrap((req, res) => {
  const pubId = +req.params.id;
  if (!requireMember(pubId, req.user.uid)) return res.status(403).json({ error: '접근 권한이 없습니다.' });
  const rows = db.prepare(`SELECT i.id,i.src_title,i.src_link,i.image_url,i.status,i.created_at,
      s.name AS source_name, s.platform, a.title AS article_title, a.slug AS article_slug, a.status AS article_status, a.id AS article_id
    FROM ingested_items i
    JOIN sources s ON s.id=i.source_id
    LEFT JOIN articles a ON a.id=i.article_id
    WHERE i.publication_id=? ORDER BY i.created_at DESC LIMIT 100`).all(pubId);
  res.json({ ingested: rows });
}));

// 소스 한 건 수집 실행: 새 항목 감지 → AI 재작성 → 초안(또는 발행) 생성
const MAX_PER_RUN = 10; // 한 번 수집 시 생성 상한(피드 폭주 방지)
async function runSource(s) {
  const pub = db.prepare('SELECT name FROM publications WHERE id=?').get(s.publication_id);
  const items = await sources.pullFeed(s.feed_url);
  let cat = '';
  if (s.category_id) { const c = db.prepare('SELECT name FROM categories WHERE id=?').get(s.category_id); cat = c?.name || ''; }
  const isSocial = ['youtube', 'instagram', 'tiktok', 'twitter', 'naverblog'].includes(s.platform);
  const MEDIA_TYPE = { youtube: '영상', tiktok: '영상', instagram: '게시물', twitter: '게시글', naverblog: '포스트' };
  const mediaType = MEDIA_TYPE[s.platform] || '게시물';
  const existsGuid = db.prepare('SELECT id FROM ingested_items WHERE source_id=? AND guid=?');
  let created = 0, skipped = 0;
  for (const it of items) {
    if (created >= MAX_PER_RUN) break;
    const guid = it.guid || it.link || it.title;
    if (!guid) continue;
    if (existsGuid.get(s.id, guid)) { skipped++; continue; }

    let draft;
    if (isSocial) {
      // 연예/셀럽 게시물 기반 기사 (게시 사실 + 공개 캡션만)
      draft = await ai.generateSocialArticle({
        subjectName: s.subject_name || it.author || s.name, platform: s.platform, mediaType,
        caption: it.title || it.summary, channelTitle: it.author || s.name,
        tone: s.tone, length: s.length, publicationName: pub?.name,
      });
    } else {
      draft = await ai.rewriteArticle({
        srcTitle: it.title, srcSummary: it.summary, tone: s.tone, length: s.length,
        category: cat, publicationName: pub?.name,
      });
    }

    let body = draft.body;
    if (s.show_source && it.link) {
      const label = isSocial ? '원본 게시물' : (it.title || '원문');
      body += `\n\n— ${isSocial ? '출처' : '참고 출처'}: ${label} (${it.link})`;
    }
    const base = slugify(draft.title, 'article');
    const slug = uniqueSlug(base, (x) => !!db.prepare('SELECT id FROM articles WHERE publication_id=? AND slug=?').get(s.publication_id, x));
    const willPublish = s.auto_publish ? 1 : 0;
    const gallery = Array.isArray(it.gallery) && it.gallery.length ? it.gallery : (it.image ? [it.image] : []);
    const galleryJson = gallery.length ? JSON.stringify(gallery) : '';
    const cover = it.image || gallery[0] || '';
    const info = db.prepare(`INSERT INTO articles
      (publication_id,author_id,category_id,title,slug,summary,body,cover_url,gallery,byline,status,source,published_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'))`).run(
      s.publication_id, null, s.category_id || null, draft.title, slug, draft.summary, body,
      cover, galleryJson, draft.byline || (pub?.name + ' 편집부'), willPublish ? 'published' : 'draft', 'ai',
      willPublish ? new Date().toISOString() : null);
    db.prepare(`INSERT INTO ingested_items (source_id,publication_id,guid,src_title,src_link,src_summary,image_url,gallery,article_id,status)
      VALUES (?,?,?,?,?,?,?,?,?,'generated')`).run(
      s.id, s.publication_id, guid, it.title || '', it.link || '', (it.summary || '').slice(0, 500), cover, galleryJson, info.lastInsertRowid);
    if (willPublish) { notifyOnPublish(info.lastInsertRowid); autoVideoOnPublish(info.lastInsertRowid); }
    created++;
  }
  return { found: items.length, created, skipped };
}

// 실패 알림 웹훅 전송 (Slack/Discord 호환: {text:...})
async function sendWebhook(url, text) {
  if (!url) return;
  try {
    await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, content: text }), // Slack: text, Discord: content
      signal: AbortSignal.timeout(8000),
    });
  } catch (e) { console.log('[웹훅 실패]', e.message); }
}

const FAIL_ALERT_THRESHOLD = parseInt(process.env.IGPRESS_FAIL_ALERT || '3', 10);   // 연속 실패 임계
const AUTO_DISABLE_THRESHOLD = parseInt(process.env.IGPRESS_FAIL_DISABLE || '0', 10); // 0이면 자동중지 안함
const RETRY_MAX = parseInt(process.env.IGPRESS_RETRY || '2', 10); // 실패 시 추가 재시도 횟수

// 로그·상태·재시도·알림을 포함한 수집 실행 래퍼
async function runSourceTracked(s, trigger = 'manual') {
  const t0 = Date.now();
  let attempts = 0, lastErr = null, result = null;
  while (attempts <= RETRY_MAX) {
    attempts++;
    try { result = await runSource(s); lastErr = null; break; }
    catch (e) {
      lastErr = e;
      if (attempts <= RETRY_MAX) await new Promise((r) => setTimeout(r, 800 * attempts)); // 백오프
    }
  }
  const dur = Date.now() - t0;
  const ok = !lastErr;
  // 로그 기록
  db.prepare(`INSERT INTO run_logs (source_id,publication_id,ok,found,created,skipped,attempts,duration_ms,error,trigger)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
    s.id, s.publication_id, ok ? 1 : 0, result?.found || 0, result?.created || 0, result?.skipped || 0,
    attempts, dur, ok ? '' : String(lastErr.message).slice(0, 300), trigger);
  // 소스 상태 갱신
  const prev = db.prepare('SELECT fail_streak FROM sources WHERE id=?').get(s.id);
  const newStreak = ok ? 0 : (prev?.fail_streak || 0) + 1;
  db.prepare(`UPDATE sources SET last_checked=datetime('now'), last_status=?, last_error=?,
    fail_streak=?, run_count=run_count+1, ok_count=ok_count+? WHERE id=?`).run(
    ok ? 'ok' : 'error', ok ? '' : String(lastErr.message).slice(0, 300), newStreak, ok ? 1 : 0, s.id);

  // 연속 실패 알림/자동중지
  if (!ok && newStreak === FAIL_ALERT_THRESHOLD) {
    const pub = db.prepare('SELECT name, webhook_url FROM publications WHERE id=?').get(s.publication_id);
    const msg = `⚠️ [igPress] "${pub?.name}" 소스 "${s.subject_name || s.name}" 수집이 ${newStreak}회 연속 실패했습니다.\n오류: ${String(lastErr.message).slice(0, 200)}`;
    await sendWebhook(pub?.webhook_url || process.env.IGPRESS_WEBHOOK_URL, msg);
  }
  if (!ok && AUTO_DISABLE_THRESHOLD > 0 && newStreak >= AUTO_DISABLE_THRESHOLD) {
    db.prepare('UPDATE sources SET active=0 WHERE id=?').run(s.id);
    const pub = db.prepare('SELECT name, webhook_url FROM publications WHERE id=?').get(s.publication_id);
    await sendWebhook(pub?.webhook_url || process.env.IGPRESS_WEBHOOK_URL,
      `⛔ [igPress] "${s.subject_name || s.name}" 소스가 ${newStreak}회 연속 실패로 자동 중지되었습니다.`);
  }

  if (!ok) { const e = new Error(lastErr.message); e.tracked = true; throw e; }
  return { ...result, attempts, duration_ms: dur };
}

app.post('/api/sources/:id/run', auth, wrapAsync(async (req, res) => {
  const s = db.prepare('SELECT * FROM sources WHERE id=?').get(+req.params.id);
  if (!s) return res.status(404).json({ error: '없는 소스입니다.' });
  if (!requireMember(s.publication_id, req.user.uid)) return res.status(403).json({ error: '접근 권한이 없습니다.' });
  try {
    const result = await runSourceTracked(s, 'manual');
    res.json({ result });
  } catch (e) {
    // 수집 실패는 로그·상태에 이미 기록됨. 재시도 소진 후의 최종 실패를 명확히 반환.
    res.status(502).json({ error: '수집 실패: ' + e.message + ' (재시도했지만 피드에 연결하지 못했습니다. 상태판에 기록되었습니다.)' });
  }
}));

app.post('/api/publications/:id/sources/run-all', auth, wrapAsync(async (req, res) => {
  const pubId = +req.params.id;
  if (!requireMember(pubId, req.user.uid)) return res.status(403).json({ error: '접근 권한이 없습니다.' });
  const list = db.prepare('SELECT * FROM sources WHERE publication_id=? AND active=1').all(pubId);
  let totalCreated = 0, totalFound = 0, failed = 0;
  const details = [];
  for (const s of list) {
    try { const r = await runSourceTracked(s, 'manual'); totalCreated += r.created; totalFound += r.found; details.push({ source: s.name, ...r }); }
    catch (e) { failed++; details.push({ source: s.name, error: e.message }); }
  }
  res.json({ result: { sources: list.length, totalFound, totalCreated, failed, details } });
}));

// 소스별 수집 현황 + 최근 로그
app.get('/api/publications/:id/collection-status', auth, wrap((req, res) => {
  const pubId = +req.params.id;
  if (!requireMember(pubId, req.user.uid)) return res.status(403).json({ error: '접근 권한이 없습니다.' });
  const sources_ = db.prepare(`SELECT id,name,subject_name,platform,active,last_status,last_error,fail_streak,run_count,ok_count,last_checked
    FROM sources WHERE publication_id=? ORDER BY (last_status='error') DESC, fail_streak DESC, created_at DESC`).all(pubId);
  const logs = db.prepare(`SELECT l.id,l.ok,l.found,l.created,l.skipped,l.attempts,l.duration_ms,l.error,l.trigger,l.created_at,
      s.name AS source_name, s.subject_name, s.platform
    FROM run_logs l JOIN sources s ON s.id=l.source_id
    WHERE l.publication_id=? ORDER BY l.created_at DESC LIMIT 50`).all(pubId);
  const agg = db.prepare(`SELECT COUNT(*) total, SUM(ok) ok, SUM(created) created FROM run_logs WHERE publication_id=?`).get(pubId);
  res.json({ sources: sources_, logs, summary: { runs: agg.total || 0, ok: agg.ok || 0, generated: agg.created || 0 } });
}));

// 분석: 소스별 성과 + 추이
app.get('/api/publications/:id/analytics', auth, wrap((req, res) => {
  const pubId = +req.params.id;
  if (!requireMember(pubId, req.user.uid)) return res.status(403).json({ error: '접근 권한이 없습니다.' });
  const days = Math.min(Math.max(+req.query.days || 14, 1), 90);
  const since = `-${days} days`;

  // 소스별 성과: 해당 소스로 생성된 기사들의 수·발행수·총조회·평균조회
  const sourcePerf = db.prepare(`
    SELECT s.id, s.subject_name, s.name, s.platform,
      COUNT(a.id) AS articles,
      SUM(CASE WHEN a.status='published' THEN 1 ELSE 0 END) AS published,
      COALESCE(SUM(a.views),0) AS views,
      CASE WHEN COUNT(a.id)>0 THEN ROUND(COALESCE(SUM(a.views),0)*1.0/COUNT(a.id),1) ELSE 0 END AS avg_views
    FROM sources s
    LEFT JOIN ingested_items i ON i.source_id=s.id
    LEFT JOIN articles a ON a.id=i.article_id
    WHERE s.publication_id=?
    GROUP BY s.id ORDER BY views DESC`).all(pubId);

  // 전체 상위 기사(조회수)
  const topArticles = db.prepare(`
    SELECT a.title, a.slug, a.views, a.status, a.source, c.name AS category
    FROM articles a LEFT JOIN categories c ON c.id=a.category_id
    WHERE a.publication_id=? AND a.status='published'
    ORDER BY a.views DESC LIMIT 10`).all(pubId);

  // 일자별 수집 추이(run_logs): 생성 건수·성공/실패
  const collectTrend = db.prepare(`
    SELECT date(created_at) AS d, SUM(created) AS created, SUM(ok) AS ok, COUNT(*) AS runs
    FROM run_logs WHERE publication_id=? AND created_at >= datetime('now', ?)
    GROUP BY date(created_at) ORDER BY d`).all(pubId, since);

  // 일자별 발행 추이(articles)
  const publishTrend = db.prepare(`
    SELECT date(published_at) AS d, COUNT(*) AS published
    FROM articles WHERE publication_id=? AND status='published' AND published_at IS NOT NULL
      AND date(published_at) >= date('now', ?)
    GROUP BY date(published_at) ORDER BY d`).all(pubId, since);

  // 소스 유형(수동/AI) 비중
  const bySource = db.prepare(`
    SELECT source, COUNT(*) n, COALESCE(SUM(views),0) views
    FROM articles WHERE publication_id=? GROUP BY source`).all(pubId);

  // 플랫폼별 집계
  const byPlatform = db.prepare(`
    SELECT s.platform, COUNT(a.id) articles, COALESCE(SUM(a.views),0) views
    FROM sources s LEFT JOIN ingested_items i ON i.source_id=s.id
    LEFT JOIN articles a ON a.id=i.article_id
    WHERE s.publication_id=? GROUP BY s.platform ORDER BY views DESC`).all(pubId);

  res.json({ days, sourcePerf, topArticles, collectTrend, publishTrend, bySource, byPlatform });
}));

// ---------- 뉴스레터 ----------
function pubSiteUrl(pub, req) {
  if (pub.site_url) return pub.site_url.replace(/\/$/, '');
  if (req) {
    const proto = (req.headers['x-forwarded-proto'] || req.protocol || 'http');
    return proto + '://' + req.headers.host;
  }
  // 스케줄러 등 req 없는 경우
  return (process.env.IGPRESS_SITE_URL || ('http://localhost:' + PORT)).replace(/\/$/, '');
}

// 주간 성과 리포트 블록 HTML (뉴스레터 상단)
function buildReportBlock(pub, days) {
  const since = `-${days} days`;
  const pubCount = db.prepare(`SELECT COUNT(*) c FROM articles WHERE publication_id=? AND status='published' AND published_at >= datetime('now', ?)`).get(pub.id, since).c;
  const views = db.prepare(`SELECT COALESCE(SUM(views),0) v FROM articles WHERE publication_id=? AND status='published'`).get(pub.id).v;
  const top = db.prepare(`SELECT title,views FROM articles WHERE publication_id=? AND status='published' ORDER BY views DESC LIMIT 1`).get(pub.id);
  const accent = escapeHtml(pub.accent_color || '#d7263d');
  const stat = (n, label) => `<td align="center" style="padding:6px 10px"><div style="font-size:22px;font-weight:900;color:${accent}">${n}</div><div style="font-size:11px;color:#888">${label}</div></td>`;
  return `<tr><td style="padding:14px 0 6px">
    <div style="background:#fafafb;border:1px solid #eee;border-radius:10px;padding:14px 10px">
      <div style="font-size:12px;font-weight:800;color:#555;text-align:center;margin-bottom:8px">📊 지난 ${days}일 성과</div>
      <table width="100%"><tr>${stat(pubCount, '발행 기사')}${stat(views.toLocaleString(), '누적 조회')}${stat(top ? (top.views.toLocaleString()) : '0', '최다 조회')}</tr></table>
      ${top ? `<div style="font-size:11px;color:#999;text-align:center;margin-top:6px">최다 조회: ${escapeHtml(top.title)}</div>` : ''}
    </div></td></tr>`;
}

// 구독자의 관심 카테고리 조회 (없으면 null = 전체)
function subscriberCats(subId) {
  const rows = db.prepare('SELECT category_id FROM subscriber_categories WHERE subscriber_id=?').all(subId);
  return rows.length ? rows.map((r) => r.category_id) : null;
}

// 공용: 특정 기사들로 뉴스레터 발송 (세그먼트·리포트 지원)
async function sendNewsletterNow({ pub, articles, subject, req, includeReport = false, reportDays = 7, segment = false }) {
  const subs = db.prepare('SELECT id,email,unsub_token FROM subscribers WHERE publication_id=?').all(pub.id);
  if (!subs.length) return { skipped: 'no_subscribers', recipients: 0 };
  const setTok = db.prepare('UPDATE subscribers SET unsub_token=? WHERE id=?');
  subs.forEach((s) => { if (!s.unsub_token) { s.unsub_token = crypto.randomBytes(16).toString('hex'); setTok.run(s.unsub_token, s.id); } });
  const baseUrl = pubSiteUrl(pub, req);
  const dataDir = process.env.IGPRESS_DATA_DIR || require('path').join(__dirname, 'data');
  const reportHtml = includeReport ? buildReportBlock(pub, reportDays) : '';

  // 세그먼트: 구독자별로 관심 카테고리 기사만. 받을 기사가 없으면 제외
  let recipients = subs;
  const htmlForSub = {};
  if (segment) {
    recipients = [];
    for (const s of subs) {
      const cats = subscriberCats(s.id);
      const arts = cats ? articles.filter((a) => a.category_id && cats.includes(a.category_id)) : articles;
      if (!arts.length) continue; // 관심 기사 없으면 이번엔 건너뜀
      htmlForSub[s.id] = buildNewsletterHtml({ pub, articles: arts, baseUrl, unsubUrl: baseUrl + '/unsub?t=' + s.unsub_token, reportHtml });
      recipients.push(s);
    }
    if (!recipients.length) return { skipped: 'no_matching', recipients: 0, sent: 0, failed: 0, via: 'none', status: 'skipped' };
  }

  const result = await mailer.sendBulk({
    pub, dataDir, recipients, subject,
    htmlFor: (r) => segment ? htmlForSub[r.id]
      : buildNewsletterHtml({ pub, articles, baseUrl, unsubUrl: baseUrl + '/unsub?t=' + r.unsub_token, reportHtml }),
  });
  const status = result.via === 'fallback' ? 'queued' : (result.failed ? 'partial' : 'sent');
  db.prepare(`INSERT INTO newsletters (publication_id,subject,article_ids,recipients,sent,failed,status,via)
    VALUES (?,?,?,?,?,?,?,?)`).run(
    pub.id, subject, JSON.stringify(articles.map((a) => a.id)), recipients.length,
    result.sent || 0, result.failed || 0, status, result.via);
  return { ...result, recipients: recipients.length, subject, status };
}

// 발행 즉시 구독자 알림 (instant_notify 켜진 언론사)
async function notifyOnPublish(articleId) {
  try {
    const a = db.prepare(`SELECT a.*, c.name AS category FROM articles a LEFT JOIN categories c ON c.id=a.category_id WHERE a.id=?`).get(articleId);
    if (!a || a.status !== 'published') return;
    const pub = db.prepare('SELECT * FROM publications WHERE id=?').get(a.publication_id);
    if (!pub || !pub.instant_notify) return;
    const subject = `[${pub.name}] ${a.title}`;
    await sendNewsletterNow({ pub, articles: [a], subject });
  } catch (e) { console.log('[발행알림 실패]', e.message); }
}

// 발행 시 카드뉴스 영상 자동 생성 + (설정 시) 유튜브 업로드 예약
async function autoVideoOnPublish(articleId) {
  try {
    const a = db.prepare('SELECT * FROM articles WHERE id=?').get(articleId);
    if (!a || a.status !== 'published') return;
    const pub = db.prepare('SELECT * FROM publications WHERE id=?').get(a.publication_id);
    if (!pub || !pub.auto_video) return;
    if (!video.available()) { console.log('[자동영상] 영상 엔진(sharp) 미설치로 건너뜀'); return; }
    // 중복 방지: 이 기사에 이미 자동 생성 영상이 있으면 skip
    if (db.prepare('SELECT id FROM videos WHERE article_id=? AND auto=1').get(a.id)) return;
    const out = await video.generateVideo({ article: a, pub, outDir: VIDEO_DIR, baseUrl: LOCAL_BASE });
    const filename = path.basename(out.file);
    let uploadStatus = '', scheduledAt = '', platforms = [];
    if (pub.auto_video_upload) {
      const want = (pub.auto_platforms || 'youtube').split(',').map((s) => s.trim()).filter(Boolean);
      platforms = want.filter((p) => platformConfigured(p, pub));
      if (platforms.length) {
        const delay = Math.max(0, pub.auto_video_delay_min || 0);
        scheduledAt = new Date(Date.now() + delay * 60000).toISOString();
        uploadStatus = 'scheduled'; // 즉시(delay=0)도 큐에 올려 업로드 스케줄러가 처리
      }
    }
    db.prepare(`INSERT INTO videos (publication_id,article_id,title,file,filename,cards,duration,size,auto,upload_status,scheduled_at,platforms,format,style,w,h)
      VALUES (?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?)`).run(pub.id, a.id, a.title, out.file, filename, out.cards, out.duration, out.size, uploadStatus, scheduledAt, JSON.stringify(platforms), out.format, out.style, out.w, out.h);
    console.log(`[자동영상] ${a.title}: 생성 ${out.duration}s${out.withImages ? ' (이미지 배경)' : ''}${out.bgm ? ' +BGM' : ''}${uploadStatus ? ' · 업로드 예약[' + platforms.join(',') + ']' + (pub.auto_video_delay_min ? ` +${pub.auto_video_delay_min}분` : '') : ''}`);
  } catch (e) { console.log('[자동영상 실패]', e.message); }
}
function buildNewsletterHtml({ pub, articles, baseUrl, unsubUrl, reportHtml = '' }) {
  const brand = escapeHtml(pub.brand_color || '#141416');
  const accent = escapeHtml(pub.accent_color || '#d7263d');
  const items = articles.map((a) => {
    const url = baseUrl + '/p/' + encodeURIComponent(pub.slug) + '/' + encodeURIComponent(a.slug);
    const coverAbs = a.cover_url ? (/^https?:\/\//i.test(a.cover_url) ? a.cover_url : baseUrl.replace(/\/$/, '') + a.cover_url) : '';
    const cover = coverAbs ? `<a href="${url}"><img src="${escapeHtml(coverAbs)}" width="100%" style="max-width:536px;border-radius:8px;display:block;margin-bottom:10px"></a>` : '';
    return `<tr><td style="padding:16px 0;border-bottom:1px solid #eee">
      ${cover}
      <div style="font-size:12px;font-weight:700;color:${accent}">${escapeHtml(a.category || '종합')}</div>
      <a href="${url}" style="color:#141416;text-decoration:none"><h2 style="font-size:19px;margin:6px 0 8px;line-height:1.3">${escapeHtml(a.title)}</h2></a>
      <p style="font-size:14px;color:#555;line-height:1.6;margin:0 0 8px">${escapeHtml(a.summary || '')}</p>
      <a href="${url}" style="font-size:13px;font-weight:700;color:${accent};text-decoration:none">기사 보기 →</a>
    </td></tr>`;
  }).join('');
  const font = fonts.webStack(pub.web_font);
  return `<!doctype html><html><head><meta charset="utf-8">${fonts.webFontLinks(pub.web_font)}</head><body style="margin:0;background:#f4f4f6;font-family:${font}">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f6;padding:24px 0"><tr><td align="center">
    <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border-radius:12px;overflow:hidden">
      <tr><td style="background:${brand};padding:26px 32px;text-align:center">
        <div style="color:#fff;font-size:24px;font-weight:900;letter-spacing:-0.02em">${escapeHtml(pub.logo_text || pub.name)}</div>
        ${pub.tagline ? `<div style="color:rgba(255,255,255,.85);font-size:13px;margin-top:4px">${escapeHtml(pub.tagline)}</div>` : ''}
      </td></tr>
      <tr><td style="padding:8px 32px 24px">
        <table width="100%" cellpadding="0" cellspacing="0">${reportHtml}${items}</table>
      </td></tr>
      <tr><td style="background:#fafafb;padding:20px 32px;text-align:center;color:#999;font-size:12px">
        <div>${escapeHtml(pub.name)} · 발행인 ${escapeHtml(pub.publisher || '')}</div>
        <div style="margin-top:8px">이 메일은 ${escapeHtml(pub.name)} 구독자에게 발송되었습니다.<br>
        <a href="${unsubUrl}" style="color:#999">구독 취소</a></div>
        <div style="margin-top:8px;color:#bbb">Powered by igPress</div>
      </td></tr>
    </table>
  </td></tr></table></body></html>`;
}

app.get('/api/publications/:id/newsletter/status', auth, wrap((req, res) => {
  const pubId = +req.params.id;
  if (!requireMember(pubId, req.user.uid)) return res.status(403).json({ error: '접근 권한이 없습니다.' });
  const pub = db.prepare('SELECT * FROM publications WHERE id=?').get(pubId);
  const subs = db.prepare('SELECT COUNT(*) c FROM subscribers WHERE publication_id=?').get(pubId).c;
  // 세그먼트(카테고리별 구독자 수) 분포
  const catDist = db.prepare(`SELECT c.name, COUNT(sc.subscriber_id) n
    FROM categories c LEFT JOIN subscriber_categories sc ON sc.category_id=c.id
    WHERE c.publication_id=? GROUP BY c.id HAVING n>0 ORDER BY n DESC`).all(pubId);
  const segSubs = db.prepare('SELECT COUNT(DISTINCT subscriber_id) n FROM subscriber_categories sc JOIN subscribers s ON s.id=sc.subscriber_id WHERE s.publication_id=?').get(pubId).n;
  res.json({ mail: mailer.status(pub), subscribers: subs,
    schedule: { day: pub.nl_schedule_day, hour: pub.nl_schedule_hour, count: pub.nl_schedule_count, last_sent: pub.nl_last_sent, include_report: !!pub.nl_include_report, segment: !!pub.nl_segment },
    instant_notify: !!pub.instant_notify,
    segment: { subscribers_with_prefs: segSubs, distribution: catDist } });
}));

// 뉴스레터 미리보기 (최근 발행 기사 N건 또는 지정 기사)
app.get('/api/publications/:id/newsletter/preview', auth, wrap((req, res) => {
  const pubId = +req.params.id;
  if (!requireMember(pubId, req.user.uid)) return res.status(403).json({ error: '접근 권한이 없습니다.' });
  const pub = db.prepare('SELECT * FROM publications WHERE id=?').get(pubId);
  const limit = Math.min(Math.max(+req.query.count || 5, 1), 15);
  const includeReport = req.query.report === '1' || req.query.report === 'true';
  const articles = db.prepare(`SELECT id,title,slug,summary,cover_url,category_id, (SELECT name FROM categories c WHERE c.id=a.category_id) AS category
    FROM articles a WHERE publication_id=? AND status='published' ORDER BY published_at DESC LIMIT ?`).all(pubId, limit);
  const baseUrl = pubSiteUrl(pub, req);
  const reportHtml = includeReport ? buildReportBlock(pub, 7) : '';
  const html = buildNewsletterHtml({ pub, articles, baseUrl, unsubUrl: baseUrl + '/unsub?t=sample', reportHtml });
  res.json({ html, count: articles.length, subject: `[${pub.name}] 이번 주 주요 소식 ${articles.length}건` });
}));

// 뉴스레터 발송
app.post('/api/publications/:id/newsletter/send', auth, wrapAsync(async (req, res) => {
  const pubId = +req.params.id;
  if (!requireMember(pubId, req.user.uid, 'editor')) return res.status(403).json({ error: '발송은 편집자 이상만 가능합니다.' });
  const pub = db.prepare('SELECT * FROM publications WHERE id=?').get(pubId);
  const b = req.body || {};
  const limit = Math.min(Math.max(+b.count || 5, 1), 15);
  const articles = db.prepare(`SELECT id,title,slug,summary,cover_url,category_id, (SELECT name FROM categories c WHERE c.id=a.category_id) AS category
    FROM articles a WHERE publication_id=? AND status='published' ORDER BY published_at DESC LIMIT ?`).all(pubId, limit);
  if (!articles.length) return res.status(400).json({ error: '발송할 발행 기사가 없습니다.' });
  const subject = b.subject || `[${pub.name}] 이번 주 주요 소식 ${articles.length}건`;
  const result = await sendNewsletterNow({ pub, articles, subject, req, includeReport: !!b.include_report, reportDays: 7, segment: !!b.segment });
  if (result.skipped === 'no_subscribers') return res.status(400).json({ error: '구독자가 없습니다.' });
  if (result.skipped === 'no_matching') return res.status(400).json({ error: '관심 카테고리가 일치하는 구독자가 없습니다.' });
  res.json({ result });
}));

app.get('/api/publications/:id/newsletter/history', auth, wrap((req, res) => {
  const pubId = +req.params.id;
  if (!requireMember(pubId, req.user.uid)) return res.status(403).json({ error: '접근 권한이 없습니다.' });
  const rows = db.prepare('SELECT id,subject,recipients,sent,failed,status,via,created_at FROM newsletters WHERE publication_id=? ORDER BY created_at DESC LIMIT 30').all(pubId);
  res.json({ newsletters: rows });
}));

// 공개 구독취소
app.get('/unsub', wrap((req, res) => {
  const t = req.query.t || '';
  const sub = t && t !== 'sample' ? db.prepare('SELECT * FROM subscribers WHERE unsub_token=?').get(t) : null;
  if (sub) db.prepare('DELETE FROM subscribers WHERE id=?').run(sub.id);
  res.set('content-type', 'text/html; charset=utf-8');
  res.send(`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>구독 취소</title>
    <style>body{font-family:-apple-system,'Malgun Gothic',sans-serif;background:#fafafb;display:flex;align-items:center;justify-content:center;height:100vh;margin:0}
    .box{background:#fff;border:1px solid #e3e3e8;border-radius:14px;padding:40px;text-align:center;max-width:380px}</style></head>
    <body><div class="box"><h2 style="margin:0 0 10px">${sub ? '구독이 취소되었습니다' : '처리 완료'}</h2>
    <p style="color:#666;font-size:14px">${sub ? '더 이상 뉴스레터를 받지 않습니다.' : '이미 취소되었거나 잘못된 링크입니다.'}</p></div></body></html>`);
}));

// ---------- 카드뉴스 영상 ----------
const VIDEO_DIR = path.join(process.env.IGPRESS_DATA_DIR || path.join(__dirname, 'data'), 'videos');

app.get('/api/publications/:id/video/status', auth, wrap((req, res) => {
  const pubId = +req.params.id;
  if (!requireMember(pubId, req.user.uid)) return res.status(403).json({ error: '접근 권한이 없습니다.' });
  const pub = db.prepare('SELECT * FROM publications WHERE id=?').get(pubId);
  res.json({ engine: video.available(), youtube: youtube.configured(pub),
    instagram: instagram.configured(pub), tiktok: tiktok.configured(pub),
    auto: { on: !!pub.auto_video, upload: !!pub.auto_video_upload, privacy: pub.auto_video_privacy || 'private', delay_min: pub.auto_video_delay_min || 0 },
    fonts: fonts.options(), video_font: pub.video_font || fonts.DEFAULT_VIDEO_FONT, web_font: pub.web_font || fonts.DEFAULT_WEB_FONT,
    templates: templates.options(), video_format: pub.video_format || templates.DEFAULT_FORMAT, video_style: pub.video_style || templates.DEFAULT_STYLE,
    transition: pub.video_transition === undefined ? 1 : pub.video_transition,
    bgm: { set: !!pub.bgm_file, name: pub.bgm_name || '', volume: pub.bgm_volume == null ? 35 : pub.bgm_volume },
    site_url: !!pub.site_url });
}));

// 폰트 옵션 목록(설정 UI 공용)
app.get('/api/fonts', (req, res) => res.json(fonts.options()));

// 배경음악 업로드 (raw body — mp3/m4a/wav 등)
const BGM_DIR = path.join(process.env.IGPRESS_DATA_DIR || path.join(__dirname, 'data'), 'bgm');
app.post('/api/publications/:id/bgm', auth,
  express.raw({ type: () => true, limit: '25mb' }),
  wrap((req, res) => {
    const pubId = +req.params.id;
    if (!requireMember(pubId, req.user.uid, 'editor')) return res.status(403).json({ error: '편집자 이상만 가능합니다.' });
    const buf = req.body;
    if (!buf || !buf.length) return res.status(400).json({ error: '음악 파일이 비어 있습니다.' });
    if (buf.length > 25 * 1024 * 1024) return res.status(413).json({ error: '파일이 너무 큽니다(최대 25MB).' });
    if (!fs.existsSync(BGM_DIR)) fs.mkdirSync(BGM_DIR, { recursive: true });
    const nameRaw = (req.query.name || 'bgm').toString();
    const ext = (path.extname(nameRaw) || '.mp3').toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 5) || '.mp3';
    const file = path.join(BGM_DIR, 'bgm_' + pubId + '_' + Date.now() + ext);
    fs.writeFileSync(file, buf);
    // 기존 파일 교체 정리
    const old = db.prepare('SELECT bgm_file FROM publications WHERE id=?').get(pubId).bgm_file;
    if (old && old !== file) { try { if (fs.existsSync(old)) fs.unlinkSync(old); } catch (e) {} }
    db.prepare('UPDATE publications SET bgm_file=?, bgm_name=? WHERE id=?').run(file, nameRaw.slice(0, 120), pubId);
    res.json({ ok: true, name: nameRaw.slice(0, 120), size: buf.length });
  }));

app.delete('/api/publications/:id/bgm', auth, wrap((req, res) => {
  const pubId = +req.params.id;
  if (!requireMember(pubId, req.user.uid, 'editor')) return res.status(403).json({ error: '편집자 이상만 가능합니다.' });
  const row = db.prepare('SELECT bgm_file FROM publications WHERE id=?').get(pubId);
  if (row && row.bgm_file) { try { if (fs.existsSync(row.bgm_file)) fs.unlinkSync(row.bgm_file); } catch (e) {} }
  db.prepare("UPDATE publications SET bgm_file='', bgm_name='' WHERE id=?").run(pubId);
  res.json({ ok: true });
}));

// 공개 영상 URL (서명 토큰) — 인스타/틱톡 등 외부 서비스가 가져갈 수 있도록 인증 없이 스트리밍
app.get('/v/:id/:token', (req, res) => {
  try {
    const v = db.prepare('SELECT * FROM videos WHERE id=?').get(+req.params.id);
    if (!v || !v.public_token || v.public_token !== req.params.token) return res.status(404).end();
    if (!fs.existsSync(v.file)) return res.status(404).end();
    res.setHeader('content-type', 'video/mp4');
    res.setHeader('content-length', fs.statSync(v.file).size);
    res.setHeader('accept-ranges', 'bytes');
    fs.createReadStream(v.file).pipe(res);
  } catch (e) { res.status(500).end(); }
});
// 영상에 공개 토큰 보장 → 공개 URL 반환(없으면 발급). site_url 필요.
function ensurePublicUrl(v, pub) {
  if (!pub.site_url) return null;
  let tok = v.public_token;
  if (!tok) { tok = crypto.randomBytes(16).toString('hex'); db.prepare('UPDATE videos SET public_token=? WHERE id=?').run(tok, v.id); }
  return pub.site_url.replace(/\/$/, '') + '/v/' + v.id + '/' + tok;
}

// 영상 생성
app.post('/api/publications/:id/video/generate', auth, wrapAsync(async (req, res) => {
  const pubId = +req.params.id;
  if (!requireMember(pubId, req.user.uid)) return res.status(403).json({ error: '접근 권한이 없습니다.' });
  if (!video.available()) return res.status(503).json({ error: '영상 엔진(sharp)이 설치되지 않았습니다.' });
  const aId = +(req.body?.article_id);
  const a = db.prepare('SELECT * FROM articles WHERE id=? AND publication_id=?').get(aId, pubId);
  if (!a) return res.status(404).json({ error: '없는 기사입니다.' });
  const pub = db.prepare('SELECT * FROM publications WHERE id=?').get(pubId);
  const b = req.body || {};
  const fmt = templates.isFormat(b.format) ? b.format : undefined;
  const sty = templates.isStyle(b.style) ? b.style : undefined;
  const out = await video.generateVideo({ article: a, pub, outDir: VIDEO_DIR, format: fmt, style: sty, baseUrl: LOCAL_BASE });
  const filename = path.basename(out.file);
  const info = db.prepare(`INSERT INTO videos (publication_id,article_id,title,file,filename,cards,duration,size,format,style,w,h)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(pubId, a.id, a.title, out.file, filename, out.cards, out.duration, out.size, out.format, out.style, out.w, out.h);
  res.json({ video: db.prepare('SELECT id,title,filename,cards,duration,size,format,style,w,h,created_at FROM videos WHERE id=?').get(info.lastInsertRowid) });
}));

app.get('/api/publications/:id/videos', auth, wrap((req, res) => {
  const pubId = +req.params.id;
  if (!requireMember(pubId, req.user.uid)) return res.status(403).json({ error: '접근 권한이 없습니다.' });
  const rows = db.prepare(`SELECT id,article_id,title,filename,cards,duration,size,yt_video_id,yt_url,upload_status,scheduled_at,auto,error,
      ig_media_id,ig_status,tiktok_publish_id,tiktok_status,platforms,format,style,w,h,created_at
    FROM videos WHERE publication_id=? ORDER BY created_at DESC LIMIT 50`).all(pubId);
  res.json({ videos: rows });
}));

// 영상 파일 스트리밍(다운로드/재생) — 토큰 쿼리 허용(video 태그용)
app.get('/api/videos/:id/file', (req, res) => {
  try {
    const token = (req.headers.authorization || '').replace('Bearer ', '') || req.query.token;
    let uid = null;
    try { uid = jwt.verify(token, JWT_SECRET).uid; } catch (e) { return res.status(401).end(); }
    const v = db.prepare('SELECT * FROM videos WHERE id=?').get(+req.params.id);
    if (!v) return res.status(404).end();
    if (!requireMember(v.publication_id, uid)) return res.status(403).end();
    if (!fs.existsSync(v.file)) return res.status(404).json({ error: '파일이 없습니다.' });
    res.setHeader('content-type', 'video/mp4');
    if (req.query.download) res.setHeader('content-disposition', 'attachment; filename="' + v.filename + '"');
    fs.createReadStream(v.file).pipe(res);
  } catch (e) { res.status(500).end(); }
});

app.delete('/api/videos/:id', auth, wrap((req, res) => {
  const v = db.prepare('SELECT * FROM videos WHERE id=?').get(+req.params.id);
  if (!v) return res.status(404).json({ error: '없는 영상입니다.' });
  if (!requireMember(v.publication_id, req.user.uid, 'editor')) return res.status(403).json({ error: '삭제 권한이 없습니다.' });
  try { if (fs.existsSync(v.file)) fs.unlinkSync(v.file); } catch (e) {}
  db.prepare('DELETE FROM videos WHERE id=?').run(v.id);
  res.json({ ok: true });
}));

// 유튜브 업로드
app.post('/api/videos/:id/upload-youtube', auth, wrapAsync(async (req, res) => {
  const v = db.prepare('SELECT * FROM videos WHERE id=?').get(+req.params.id);
  if (!v) return res.status(404).json({ error: '없는 영상입니다.' });
  if (!requireMember(v.publication_id, req.user.uid, 'editor')) return res.status(403).json({ error: '업로드는 편집자 이상만 가능합니다.' });
  const pub = db.prepare('SELECT * FROM publications WHERE id=?').get(v.publication_id);
  if (!youtube.configured(pub)) return res.status(400).json({ error: 'YouTube 연동이 설정되지 않았습니다. 언론사 설정에서 YouTube 클라이언트·리프레시 토큰을 넣어 주세요.' });
  if (!fs.existsSync(v.file)) return res.status(404).json({ error: '영상 파일이 없습니다.' });
  const a = v.article_id ? db.prepare('SELECT title,summary,slug FROM articles WHERE id=?').get(v.article_id) : null;
  const b = req.body || {};
  // 예약 업로드: at(ISO) 또는 delay_min(분) 지정 시 즉시 올리지 않고 큐에 등록
  if (b.at || b.delay_min !== undefined) {
    let when;
    if (b.at) { const d = new Date(b.at); if (isNaN(d.getTime())) return res.status(400).json({ error: '예약 시각이 올바르지 않습니다.' }); when = d; }
    else when = new Date(Date.now() + Math.max(0, parseInt(b.delay_min, 10) || 0) * 60000);
    db.prepare("UPDATE videos SET upload_status='scheduled', scheduled_at=?, error='' WHERE id=?").run(when.toISOString(), v.id);
    return res.json({ result: { status: 'scheduled', scheduled_at: when.toISOString() } });
  }
  const title = (b.title || v.title).slice(0, 100);
  const siteUrl = pub.site_url ? pub.site_url.replace(/\/$/, '') : '';
  const desc = (b.description || (a?.summary || '')) + (siteUrl && a ? `\n\n▶ 전체 기사: ${siteUrl}/p/${encodeURIComponent(pub.slug)}/${encodeURIComponent(a.slug)}` : '') + `\n\n#${pub.name.replace(/\s/g, '')} #카드뉴스 #뉴스`;
  try {
    const r = await youtube.uploadVideo({ pub, filePath: v.file, title, description: desc, tags: [pub.name, '카드뉴스', '뉴스'], privacyStatus: b.privacy || 'private' });
    db.prepare("UPDATE videos SET yt_video_id=?, yt_url=?, upload_status='uploaded' WHERE id=?").run(r.videoId, r.url, v.id);
    res.json({ result: { ...r, status: 'uploaded' } });
  } catch (e) {
    db.prepare("UPDATE videos SET upload_status='failed', error=? WHERE id=?").run(e.message, v.id);
    res.status(502).json({ error: '유튜브 업로드 실패: ' + e.message });
  }
}));

// 예약 업로드 취소
app.post('/api/videos/:id/cancel-schedule', auth, wrap((req, res) => {
  const v = db.prepare('SELECT * FROM videos WHERE id=?').get(+req.params.id);
  if (!v) return res.status(404).json({ error: '없는 영상입니다.' });
  if (!requireMember(v.publication_id, req.user.uid, 'editor')) return res.status(403).json({ error: '권한이 없습니다.' });
  if (v.upload_status !== 'scheduled') return res.status(400).json({ error: '예약 상태가 아닙니다.' });
  db.prepare("UPDATE videos SET upload_status='', scheduled_at='' WHERE id=?").run(v.id);
  res.json({ ok: true });
}));

// 플랫폼 연동 여부
function platformConfigured(platform, pub) {
  if (platform === 'youtube') return youtube.configured(pub);
  if (platform === 'instagram') return instagram.configured(pub);
  if (platform === 'tiktok') return tiktok.configured(pub);
  return false;
}
// 한 영상을 한 플랫폼에 업로드(결과 컬럼 갱신). 성공 시 { platform, url?, id? } 반환, 실패 시 throw.
async function platformUpload(v, pub, platform, privacy) {
  const caption = buildYtDescription(pub, v);
  if (platform === 'youtube') {
    const r = await youtube.uploadVideo({ pub, filePath: v.file, title: v.title.slice(0, 100), description: caption, tags: [pub.name, '카드뉴스', '뉴스'], privacyStatus: privacy || 'private' });
    db.prepare("UPDATE videos SET yt_video_id=?, yt_url=? WHERE id=?").run(r.videoId, r.url, v.id);
    return { platform, url: r.url };
  }
  if (platform === 'instagram') {
    const publicUrl = ensurePublicUrl(v, pub);
    if (!publicUrl) throw new Error('인스타는 공개 영상 URL이 필요합니다. 언론사 설정의 공개 지면 URL(site_url)을 채워 주세요.');
    const r = await instagram.uploadVideo({ pub, publicUrl, caption: caption.slice(0, 2200) });
    db.prepare("UPDATE videos SET ig_media_id=?, ig_status='published' WHERE id=?").run(r.mediaId || '', v.id);
    return { platform, url: r.url || '', id: r.mediaId };
  }
  if (platform === 'tiktok') {
    const r = await tiktok.uploadVideo({ pub, filePath: v.file, caption: caption.slice(0, 2200), privacyStatus: privacy || 'private' });
    db.prepare("UPDATE videos SET tiktok_publish_id=?, tiktok_status=? WHERE id=?").run(r.publishId || '', r.status || '', v.id);
    return { platform, id: r.publishId, status: r.status };
  }
  throw new Error('지원하지 않는 플랫폼: ' + platform);
}
// 여러 플랫폼에 순차 업로드. 반환 { results:[{platform,ok,url?,error?}], anyOk }
async function runPlatformUploads(v, pub, platforms, privacy) {
  const results = [];
  let anyOk = false;
  for (const p of platforms) {
    if (!platformConfigured(p, pub)) { results.push({ platform: p, ok: false, error: '연동 미설정' }); continue; }
    try { const r = await platformUpload(v, pub, p, privacy); results.push({ platform: p, ok: true, ...r }); anyOk = true; }
    catch (e) { results.push({ platform: p, ok: false, error: e.message }); }
  }
  const errs = results.filter((r) => !r.ok).map((r) => r.platform + ': ' + r.error).join(' / ');
  db.prepare("UPDATE videos SET upload_status=?, error=? WHERE id=?").run(anyOk ? 'uploaded' : 'failed', errs, v.id);
  return { results, anyOk };
}

// 멀티플랫폼 업로드(즉시/예약). body: { platforms:[...], privacy, at|delay_min }
app.post('/api/videos/:id/upload', auth, wrapAsync(async (req, res) => {
  const v = db.prepare('SELECT * FROM videos WHERE id=?').get(+req.params.id);
  if (!v) return res.status(404).json({ error: '없는 영상입니다.' });
  if (!requireMember(v.publication_id, req.user.uid, 'editor')) return res.status(403).json({ error: '업로드는 편집자 이상만 가능합니다.' });
  const pub = db.prepare('SELECT * FROM publications WHERE id=?').get(v.publication_id);
  if (!fs.existsSync(v.file)) return res.status(404).json({ error: '영상 파일이 없습니다.' });
  const b = req.body || {};
  let platforms = Array.isArray(b.platforms) && b.platforms.length ? b.platforms : ['youtube'];
  platforms = platforms.filter((p) => ['youtube', 'instagram', 'tiktok'].includes(p));
  const notSet = platforms.filter((p) => !platformConfigured(p, pub));
  if (notSet.length === platforms.length) return res.status(400).json({ error: '선택한 플랫폼이 연동되지 않았습니다: ' + notSet.join(', ') });
  const privacy = b.privacy || pub.auto_video_privacy || 'private';
  // 예약
  if (b.at || b.delay_min !== undefined) {
    let when;
    if (b.at) { const d = new Date(b.at); if (isNaN(d.getTime())) return res.status(400).json({ error: '예약 시각이 올바르지 않습니다.' }); when = d; }
    else when = new Date(Date.now() + Math.max(0, parseInt(b.delay_min, 10) || 0) * 60000);
    db.prepare("UPDATE videos SET upload_status='scheduled', scheduled_at=?, platforms=?, error='' WHERE id=?").run(when.toISOString(), JSON.stringify(platforms), v.id);
    return res.json({ result: { status: 'scheduled', scheduled_at: when.toISOString(), platforms } });
  }
  const { results, anyOk } = await runPlatformUploads(v, pub, platforms, privacy);
  res.status(anyOk ? 200 : 502).json({ result: { status: anyOk ? 'uploaded' : 'failed', results } });
}));

// ---------- 공개(지면) API ----------
app.get('/api/public/publications', wrap((req, res) => {
  const rows = db.prepare(`
    SELECT p.id,p.slug,p.name,p.tagline,p.description,p.brand_color,p.accent_color,p.logo_text,p.established,p.publisher,
      (SELECT COUNT(*) FROM articles a WHERE a.publication_id=p.id AND a.status='published') AS article_count
    FROM publications p ORDER BY p.created_at DESC`).all();
  res.json({ publications: rows });
}));

function getPubBySlug(slug) { return db.prepare('SELECT * FROM publications WHERE slug=?').get(slug); }

app.get('/api/public/:slug', wrap((req, res) => {
  const pub = getPubBySlug(req.params.slug);
  if (!pub) return res.status(404).json({ error: '없는 언론사입니다.' });
  const categories = db.prepare(`SELECT c.id,c.name,c.slug,
      (SELECT COUNT(*) FROM articles a WHERE a.category_id=c.id AND a.status='published') cnt
      FROM categories c WHERE c.publication_id=? ORDER BY sort_order,id`).all(pub.id);
  // 공개 노출 필드만 화이트리스트(비밀키·SMTP·토큰 유출 방지)
  const pubOut = {
    id: pub.id, slug: pub.slug, name: pub.name, tagline: pub.tagline, description: pub.description,
    brand_color: pub.brand_color, accent_color: pub.accent_color, logo_text: pub.logo_text,
    established: pub.established, publisher: pub.publisher, contact: pub.contact,
    web_font: pub.web_font, web_font_stack: fonts.webStack(pub.web_font), web_font_links: fonts.webFontLinks(pub.web_font),
    ads_enabled: pub.ads_enabled,
    ad_client: pub.ads_enabled ? pub.ad_client : '', ad_slot: pub.ads_enabled ? pub.ad_slot : '',
  };
  res.json({ publication: pubOut, categories });
}));

app.get('/api/public/:slug/articles', wrap((req, res) => {
  const pub = getPubBySlug(req.params.slug);
  if (!pub) return res.status(404).json({ error: '없는 언론사입니다.' });
  let sql = `SELECT a.id,a.title,a.slug,a.summary,a.cover_url,a.byline,a.is_lead,a.views,a.published_at,
      c.name AS category, c.slug AS category_slug
      FROM articles a LEFT JOIN categories c ON c.id=a.category_id
      WHERE a.publication_id=? AND a.status='published'`;
  const params = [pub.id];
  if (req.query.category) { sql += ' AND c.slug=?'; params.push(req.query.category); }
  sql += ' ORDER BY a.is_lead DESC, a.published_at DESC LIMIT ' + (Math.min(+req.query.limit || 50, 100));
  res.json({ articles: db.prepare(sql).all(...params) });
}));

app.get('/api/public/:slug/articles/:aslug', wrap((req, res) => {
  const pub = getPubBySlug(req.params.slug);
  if (!pub) return res.status(404).json({ error: '없는 언론사입니다.' });
  const a = db.prepare(`SELECT a.*, c.name AS category, c.slug AS category_slug
     FROM articles a LEFT JOIN categories c ON c.id=a.category_id
     WHERE a.publication_id=? AND a.slug=? AND a.status='published'`).get(pub.id, req.params.aslug);
  if (!a) return res.status(404).json({ error: '없는 기사입니다.' });
  db.prepare('UPDATE articles SET views=views+1 WHERE id=?').run(a.id);
  a.views += 1;
  try { a.gallery = a.gallery ? JSON.parse(a.gallery) : []; } catch (e) { a.gallery = []; }
  const related = db.prepare(`SELECT title,slug,summary,published_at FROM articles
     WHERE publication_id=? AND status='published' AND id!=? ORDER BY published_at DESC LIMIT 5`).all(pub.id, a.id);
  res.json({ article: a, related, publication: { name: pub.name, slug: pub.slug, brand_color: pub.brand_color, accent_color: pub.accent_color, logo_text: pub.logo_text } });
}));

app.post('/api/public/:slug/subscribe', wrap((req, res) => {
  const pub = getPubBySlug(req.params.slug);
  if (!pub) return res.status(404).json({ error: '없는 언론사입니다.' });
  const email = (req.body?.email || '').trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: '올바른 이메일을 입력해 주세요.' });
  // 관심 카테고리(선택). 유효한 것만, 비면 전체 수신
  const catIds = Array.isArray(req.body?.categories) ? req.body.categories.map(Number).filter(Boolean) : [];
  let subId = null, already = false;
  try {
    const info = db.prepare('INSERT INTO subscribers (publication_id,email) VALUES (?,?)').run(pub.id, email);
    subId = info.lastInsertRowid;
  } catch (e) {
    already = true;
    const ex = db.prepare('SELECT id FROM subscribers WHERE publication_id=? AND email=?').get(pub.id, email);
    subId = ex?.id;
  }
  if (subId && catIds.length) {
    // 기존 선택 교체
    db.prepare('DELETE FROM subscriber_categories WHERE subscriber_id=?').run(subId);
    const valid = db.prepare(`SELECT id FROM categories WHERE publication_id=? AND id IN (${catIds.map(() => '?').join(',')})`).all(pub.id, ...catIds);
    const ins = db.prepare('INSERT OR IGNORE INTO subscriber_categories (subscriber_id,category_id) VALUES (?,?)');
    valid.forEach((c) => ins.run(subId, c.id));
  }
  res.json({ ok: true, already });
}));

app.get('/api/public/articles/:id/comments', wrap((req, res) => {
  res.json({ comments: db.prepare('SELECT nickname,body,created_at FROM comments WHERE article_id=? ORDER BY created_at DESC').all(+req.params.id) });
}));
app.post('/api/public/articles/:id/comments', wrap((req, res) => {
  const a = db.prepare('SELECT id FROM articles WHERE id=? AND status=\'published\'').get(+req.params.id);
  if (!a) return res.status(404).json({ error: '없는 기사입니다.' });
  const nick = (req.body?.nickname || '익명').trim().slice(0, 20);
  const body = (req.body?.body || '').trim().slice(0, 1000);
  if (!body) return res.status(400).json({ error: '댓글 내용을 입력해 주세요.' });
  db.prepare('INSERT INTO comments (article_id,nickname,body) VALUES (?,?,?)').run(a.id, nick, body);
  res.json({ ok: true });
}));

// ---------- 페이지 라우팅 ----------
app.get('/console', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'console.html')));
app.get('/p/:slug', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'site.html')));
app.get('/p/:slug/:aslug', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'site.html')));

app.get('/api/health', (req, res) => res.json({ ok: true, name: 'igPress', ai: ai.status() }));

// 자동 수집 폴링 (IGPRESS_POLL_MIN 분마다 활성 소스 전체 수집). 0/미설정이면 끔.
const POLL_MIN = parseInt(process.env.IGPRESS_POLL_MIN || '0', 10);
if (POLL_MIN > 0) {
  setInterval(async () => {
    const list = db.prepare('SELECT * FROM sources WHERE active=1').all();
    for (const s of list) {
      try { const r = await runSourceTracked(s, 'auto'); if (r.created) console.log(`[자동수집] ${s.name}: 신규 ${r.created}건`); }
      catch (e) { console.log(`[자동수집] ${s.name} 실패: ${e.message}`); }
    }
  }, POLL_MIN * 60 * 1000);
  console.log(`  자동 수집: ${POLL_MIN}분 간격`);
}

// 뉴스레터 예약 발송 스케줄러 (매 분 체크)
// nl_schedule_day: 0=일~6=토, 7=매일, -1=끔 / nl_schedule_hour: 0-23
setInterval(async () => {
  try {
    const now = new Date();
    const day = now.getDay(); // 0=일
    const hour = now.getHours();
    const todayKey = now.toISOString().slice(0, 10);
    const list = db.prepare('SELECT * FROM publications WHERE nl_schedule_day >= 0').all();
    for (const pub of list) {
      const dayMatch = pub.nl_schedule_day === 7 || pub.nl_schedule_day === day;
      if (!dayMatch || pub.nl_schedule_hour !== hour) continue;
      if ((pub.nl_last_sent || '').slice(0, 10) === todayKey) continue; // 오늘 이미 발송
      const count = Math.min(Math.max(pub.nl_schedule_count || 5, 1), 15);
      const articles = db.prepare(`SELECT id,title,slug,summary,cover_url,category_id, (SELECT name FROM categories c WHERE c.id=a.category_id) AS category
        FROM articles a WHERE publication_id=? AND status='published' ORDER BY published_at DESC LIMIT ?`).all(pub.id, count);
      if (!articles.length) continue;
      const subject = `[${pub.name}] 이번 주 주요 소식 ${articles.length}건`;
      const r = await sendNewsletterNow({ pub, articles, subject, includeReport: !!pub.nl_include_report, reportDays: 7, segment: !!pub.nl_segment });
      db.prepare("UPDATE publications SET nl_last_sent=datetime('now') WHERE id=?").run(pub.id);
      console.log(`[예약발송] ${pub.name}: ${r.recipients}명 (${r.status})`);
    }
  } catch (e) { console.log('[예약발송 오류]', e.message); }
}, 60 * 1000);

// 유튜브 설명문 구성(수동/예약/자동 공용)
function buildYtDescription(pub, v) {
  const a = v.article_id ? db.prepare('SELECT title,summary,slug FROM articles WHERE id=?').get(v.article_id) : null;
  const siteUrl = pub.site_url ? pub.site_url.replace(/\/$/, '') : '';
  const link = siteUrl && a ? `\n\n▶ 전체 기사: ${siteUrl}/p/${encodeURIComponent(pub.slug)}/${encodeURIComponent(a.slug)}` : '';
  return (a?.summary || '') + link + `\n\n#${pub.name.replace(/\s/g, '')} #카드뉴스 #뉴스`;
}

// 예약 업로드 스케줄러 (매 분, 기한 도래분 최대 3건 처리)
let ytUploadBusy = false;
setInterval(async () => {
  if (ytUploadBusy) return; // 긴 업로드 중복 실행 방지
  ytUploadBusy = true;
  try {
    const nowIso = new Date().toISOString();
    const due = db.prepare("SELECT * FROM videos WHERE upload_status='scheduled' AND scheduled_at<>'' AND scheduled_at<=? ORDER BY scheduled_at LIMIT 3").all(nowIso);
    for (const v of due) {
      const pub = db.prepare('SELECT * FROM publications WHERE id=?').get(v.publication_id);
      if (!pub) { db.prepare("UPDATE videos SET upload_status='failed', error=? WHERE id=?").run('언론사 없음', v.id); continue; }
      if (!fs.existsSync(v.file)) { db.prepare("UPDATE videos SET upload_status='failed', error=? WHERE id=?").run('영상 파일 없음', v.id); continue; }
      let platforms = [];
      try { platforms = JSON.parse(v.platforms || '[]'); } catch (e) { platforms = []; }
      if (!platforms.length) platforms = ['youtube'];
      db.prepare("UPDATE videos SET upload_status='uploading' WHERE id=?").run(v.id);
      const { results, anyOk } = await runPlatformUploads(v, pub, platforms, pub.auto_video_privacy || 'private');
      const okList = results.filter((r) => r.ok).map((r) => r.platform).join(',');
      const failList = results.filter((r) => !r.ok).map((r) => r.platform).join(',');
      console.log(`[예약업로드] ${v.title}: 성공[${okList}]${failList ? ' 실패[' + failList + ']' : ''}`);
    }
  } catch (e) { console.log('[예약업로드 스케줄러 오류]', e.message); }
  finally { ytUploadBusy = false; }
}, 60 * 1000);

app.listen(PORT, () => {
  const url = `http://localhost:${PORT}`;
  console.log(`\n  ====================================================`);
  console.log(`   igPress — 언론사 창간 플랫폼`);
  console.log(`   실행 중  →  ${url}`);
  console.log(`   AI 엔진: ${ai.status().live ? ai.status().provider + ' (실시간)' : '로컬 초안 모드 (API 키 미설정)'}`);
  console.log(`   종료하려면 이 창을 닫으세요.`);
  console.log(`  ====================================================\n`);
  // 데스크톱 환경이면 기본 브라우저 자동 실행 (실패해도 무시)
  if (process.env.IGPRESS_NO_OPEN !== '1') {
    try {
      const { exec } = require('child_process');
      const cmd = process.platform === 'win32' ? `start "" "${url}"`
        : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
      exec(cmd, () => {});
    } catch (e) {}
  }
});
