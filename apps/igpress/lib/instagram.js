'use strict';
// Instagram Reels 업로드 — Graph API Content Publishing
// 요건: 인스타 "비즈니스/크리에이터" 계정 + 연결된 Facebook 페이지, Meta 앱에
//       instagram_content_publish 권한(앱 심사) 및 장기 액세스 토큰.
//       영상은 Meta가 가져갈 수 있는 "공개 URL(video_url)"로 제공해야 한다(파일 직접 업로드 불가).
const GRAPH = 'https://graph.facebook.com/v21.0';

function cfgFrom(pub) {
  const c = {
    ig_user_id: (pub && pub.ig_user_id) || process.env.IG_USER_ID || '',
    access_token: (pub && pub.ig_access_token) || process.env.IG_ACCESS_TOKEN || '',
  };
  return (c.ig_user_id && c.access_token) ? c : null;
}
function configured(pub) { return !!cfgFrom(pub); }

async function jpost(url) {
  const res = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(20000) });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((d.error && d.error.message) || ('HTTP ' + res.status));
  return d;
}
async function jget(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((d.error && d.error.message) || ('HTTP ' + res.status));
  return d;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// publicUrl: Meta가 접근 가능한 mp4 공개 URL. 반환 { mediaId, url }
async function uploadVideo({ pub, publicUrl, caption }) {
  const cfg = cfgFrom(pub);
  if (!cfg) throw new Error('인스타그램 연동이 설정되지 않았습니다. (ig_user_id/ig_access_token 필요)');
  if (!publicUrl || !/^https?:\/\//.test(publicUrl)) throw new Error('인스타 업로드는 공개 접근 가능한 영상 URL이 필요합니다(언론사 설정의 공개 지면 URL을 채워 주세요).');
  const tok = encodeURIComponent(cfg.access_token);
  const cap = encodeURIComponent(String(caption || '').slice(0, 2200));
  // 1) 미디어 컨테이너(REELS) 생성
  const create = await jpost(`${GRAPH}/${cfg.ig_user_id}/media?media_type=REELS&video_url=${encodeURIComponent(publicUrl)}&caption=${cap}&access_token=${tok}`);
  const creationId = create.id;
  if (!creationId) throw new Error('컨테이너 생성 실패');
  // 2) 처리 완료까지 상태 폴링(최대 ~90초)
  for (let i = 0; i < 30; i++) {
    await sleep(3000);
    const st = await jget(`${GRAPH}/${creationId}?fields=status_code,status&access_token=${tok}`).catch(() => ({}));
    if (st.status_code === 'FINISHED') break;
    if (st.status_code === 'ERROR') throw new Error('영상 처리 실패: ' + (st.status || ''));
    if (i === 29) throw new Error('영상 처리 시간 초과');
  }
  // 3) 발행
  const pubd = await jpost(`${GRAPH}/${cfg.ig_user_id}/media_publish?creation_id=${creationId}&access_token=${tok}`);
  const mediaId = pubd.id;
  // 퍼머링크 조회(선택)
  let url = '';
  try { const pm = await jget(`${GRAPH}/${mediaId}?fields=permalink&access_token=${tok}`); url = pm.permalink || ''; } catch (e) {}
  return { mediaId, url };
}

module.exports = { configured, uploadVideo };
