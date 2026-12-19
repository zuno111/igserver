'use strict';
// TikTok 업로드 — Content Posting API (Direct Post, FILE_UPLOAD 방식)
// 요건: TikTok for Developers 앱 + content.posting 스코프, 사용자 OAuth 액세스 토큰.
//       (미심사 앱은 비공개(SELF_ONLY)로만 게시 가능; 심사 통과 후 공개 가능.)
const fs = require('fs');
const OPEN = 'https://open.tiktokapis.com/v2';

function cfgFrom(pub) {
  const c = {
    access_token: (pub && pub.tiktok_access_token) || process.env.TIKTOK_ACCESS_TOKEN || '',
    refresh_token: (pub && pub.tiktok_refresh_token) || process.env.TIKTOK_REFRESH_TOKEN || '',
    client_key: (pub && pub.tiktok_client_key) || process.env.TIKTOK_CLIENT_KEY || '',
    client_secret: (pub && pub.tiktok_client_secret) || process.env.TIKTOK_CLIENT_SECRET || '',
  };
  return (c.access_token || (c.refresh_token && c.client_key && c.client_secret)) ? c : null;
}
function configured(pub) { return !!cfgFrom(pub); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// refresh_token + client 자격이 있으면 액세스 토큰 갱신, 아니면 저장된 access_token 사용
async function getAccessToken(cfg) {
  if (cfg.refresh_token && cfg.client_key && cfg.client_secret) {
    const body = new URLSearchParams({
      client_key: cfg.client_key, client_secret: cfg.client_secret,
      grant_type: 'refresh_token', refresh_token: cfg.refresh_token,
    });
    const res = await fetch(`${OPEN}/oauth/token/`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(), signal: AbortSignal.timeout(15000),
    });
    const d = await res.json().catch(() => ({}));
    if (res.ok && d.access_token) return d.access_token;
    if (!cfg.access_token) throw new Error('토큰 갱신 실패: ' + (d.error_description || d.error || res.status));
  }
  return cfg.access_token;
}

function privacyLevel(p) {
  if (p === 'public') return 'PUBLIC_TO_EVERYONE';
  if (p === 'unlisted') return 'FOLLOWER_OF_CREATOR';
  return 'SELF_ONLY'; // private/기본
}

// filePath: 업로드할 mp4. 반환 { publishId, status }
async function uploadVideo({ pub, filePath, caption, privacyStatus }) {
  const cfg = cfgFrom(pub);
  if (!cfg) throw new Error('틱톡 연동이 설정되지 않았습니다. (access_token 또는 client_key/secret + refresh_token 필요)');
  const token = await getAccessToken(cfg);
  const size = fs.statSync(filePath).size;
  const H = { authorization: 'Bearer ' + token, 'content-type': 'application/json; charset=UTF-8' };

  // 1) 발행 세션 init (Direct Post, 파일 업로드)
  const initBody = {
    post_info: {
      title: String(caption || '').slice(0, 2200),
      privacy_level: privacyLevel(privacyStatus),
      disable_duet: false, disable_comment: false, disable_stitch: false,
    },
    source_info: { source: 'FILE_UPLOAD', video_size: size, chunk_size: size, total_chunk_count: 1 },
  };
  const initRes = await fetch(`${OPEN}/post/publish/video/init/`, { method: 'POST', headers: H, body: JSON.stringify(initBody), signal: AbortSignal.timeout(20000) });
  const initD = await initRes.json().catch(() => ({}));
  if (!initRes.ok || (initD.error && initD.error.code && initD.error.code !== 'ok')) {
    throw new Error('init 실패: ' + ((initD.error && initD.error.message) || initRes.status));
  }
  const publishId = initD.data && initD.data.publish_id;
  const uploadUrl = initD.data && initD.data.upload_url;
  if (!publishId || !uploadUrl) throw new Error('업로드 세션 정보를 받지 못했습니다.');

  // 2) 파일 PUT 업로드 (단일 청크)
  const data = fs.readFileSync(filePath);
  const put = await fetch(uploadUrl, {
    method: 'PUT',
    headers: { 'content-type': 'video/mp4', 'content-length': String(size), 'content-range': `bytes 0-${size - 1}/${size}` },
    body: data, signal: AbortSignal.timeout(180000),
  });
  if (!put.ok) { const t = await put.text().catch(() => ''); throw new Error('업로드 실패 ' + put.status + ': ' + t.slice(0, 150)); }

  // 3) 상태 폴링
  let status = 'PROCESSING';
  for (let i = 0; i < 20; i++) {
    await sleep(3000);
    const sRes = await fetch(`${OPEN}/post/publish/status/fetch/`, { method: 'POST', headers: H, body: JSON.stringify({ publish_id: publishId }), signal: AbortSignal.timeout(15000) });
    const sD = await sRes.json().catch(() => ({}));
    status = (sD.data && sD.data.status) || status;
    if (status === 'PUBLISH_COMPLETE') break;
    if (status === 'FAILED') throw new Error('게시 실패: ' + ((sD.data && sD.data.fail_reason) || ''));
  }
  return { publishId, status };
}

module.exports = { configured, uploadVideo };
