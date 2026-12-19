'use strict';
// YouTube 업로드 — OAuth2 refresh token 방식 (videos.insert)
// 요건: Google Cloud에서 YouTube Data API v3 사용 설정 + OAuth 클라이언트(웹) 생성 후
//       사용자 동의로 refresh_token 발급. 언론사별 또는 서버 환경변수로 설정.
const fs = require('fs');

function cfgFrom(pub) {
  const c = {
    client_id: (pub && pub.yt_client_id) || process.env.YT_CLIENT_ID || '',
    client_secret: (pub && pub.yt_client_secret) || process.env.YT_CLIENT_SECRET || '',
    refresh_token: (pub && pub.yt_refresh_token) || process.env.YT_REFRESH_TOKEN || '',
  };
  return (c.client_id && c.client_secret && c.refresh_token) ? c : null;
}

function configured(pub) { return !!cfgFrom(pub); }

async function getAccessToken(cfg) {
  const body = new URLSearchParams({
    client_id: cfg.client_id, client_secret: cfg.client_secret,
    refresh_token: cfg.refresh_token, grant_type: 'refresh_token',
  });
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: body.toString(), signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) { const t = await res.text().catch(() => ''); throw new Error('토큰 갱신 실패 ' + res.status + ': ' + t.slice(0, 200)); }
  const d = await res.json();
  if (!d.access_token) throw new Error('access_token을 받지 못했습니다.');
  return d.access_token;
}

// 영상 업로드 (resumable). 반환 { videoId, url }
async function uploadVideo({ pub, filePath, title, description, tags, privacyStatus }) {
  const cfg = cfgFrom(pub);
  if (!cfg) throw new Error('YouTube 연동이 설정되지 않았습니다. (client_id/secret/refresh_token 필요)');
  const token = await getAccessToken(cfg);
  const stat = fs.statSync(filePath);

  const meta = {
    snippet: { title: String(title).slice(0, 100), description: String(description || '').slice(0, 4900), tags: (tags || []).slice(0, 15), categoryId: '25' },
    status: { privacyStatus: privacyStatus || 'private', selfDeclaredMadeForKids: false },
  };
  // 1) resumable 세션 시작
  const init = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + token, 'content-type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Length': String(stat.size), 'X-Upload-Content-Type': 'video/mp4',
    },
    body: JSON.stringify(meta), signal: AbortSignal.timeout(20000),
  });
  if (!init.ok) { const t = await init.text().catch(() => ''); throw new Error('업로드 세션 실패 ' + init.status + ': ' + t.slice(0, 200)); }
  const uploadUrl = init.headers.get('location');
  if (!uploadUrl) throw new Error('업로드 URL을 받지 못했습니다.');

  // 2) 파일 업로드
  const data = fs.readFileSync(filePath);
  const up = await fetch(uploadUrl, {
    method: 'PUT',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'video/mp4', 'content-length': String(stat.size) },
    body: data, signal: AbortSignal.timeout(180000),
  });
  if (!up.ok) { const t = await up.text().catch(() => ''); throw new Error('업로드 실패 ' + up.status + ': ' + t.slice(0, 200)); }
  const result = await up.json();
  return { videoId: result.id, url: 'https://youtu.be/' + result.id };
}

module.exports = { configured, uploadVideo };
