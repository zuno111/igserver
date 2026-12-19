'use strict';
// 폰트 레지스트리 — 영상(fontconfig용 TTF/OTF)과 지면·메일(웹폰트 CDN)을 분리 관리.
// 고딕(산세리프) 계열만 제공한다(명조/이탤릭 배제).
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');

const FONT_DIR = path.join(__dirname, '..', 'assets', 'fonts');

// ── 영상 폰트 (ffmpeg/sharp가 fontconfig로 렌더. 설치된 패밀리만 적용, 없으면 자동 폴백) ──
// guaranteed: 기본 제공(Noto 시스템 / Pretendard 번들). 그 외는 설치 시 활성(Docker: fonts-nanum).
const VIDEO_FONTS = {
  noto:        { label: '노토 산스 (본고딕)',  family: 'Noto Sans CJK KR, Noto Sans KR, sans-serif', guaranteed: true },
  pretendard:  { label: '프리텐다드',          family: 'Pretendard, Noto Sans CJK KR, sans-serif',    guaranteed: true },
  nanumgothic: { label: '나눔고딕',            family: 'NanumGothic, Noto Sans CJK KR, sans-serif',   guaranteed: false },
  nanumsquare: { label: '나눔스퀘어',          family: 'NanumSquare, NanumSquareOTF, Noto Sans CJK KR, sans-serif', guaranteed: false },
};
const DEFAULT_VIDEO_FONT = 'noto';

// ── 지면·메일 폰트 (방문자/메일 클라이언트 브라우저가 CDN에서 직접 로드) ──
// css: <link> 로 넣을 스타일시트 URL(들). stack: font-family 스택.
const GF = (spec) => `https://fonts.googleapis.com/css2?family=${spec}&display=swap`;
const PRETENDARD_CSS = 'https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/static/pretendard.min.css';
const BASE_STACK = "-apple-system,BlinkMacSystemFont,'Apple SD Gothic Neo','Malgun Gothic',sans-serif";
const WEB_FONTS = {
  pretendard:  { label: '프리텐다드',      stack: `'Pretendard',${BASE_STACK}`,       css: [PRETENDARD_CSS] },
  noto:        { label: '노토 산스 KR',    stack: `'Noto Sans KR',${BASE_STACK}`,     css: [GF('Noto+Sans+KR:wght@400;500;700;900')] },
  nanumgothic: { label: '나눔고딕',        stack: `'Nanum Gothic',${BASE_STACK}`,     css: [GF('Nanum+Gothic:wght@400;700;800')] },
  gothica1:    { label: '고딕 A1',         stack: `'Gothic A1',${BASE_STACK}`,        css: [GF('Gothic+A1:wght@400;600;800;900')] },
  ibmplex:     { label: 'IBM Plex Sans KR', stack: `'IBM Plex Sans KR',${BASE_STACK}`, css: [GF('IBM+Plex+Sans+KR:wght@400;500;700')] },
  gowundodum:  { label: '고운돋움',        stack: `'Gowun Dodum',${BASE_STACK}`,      css: [GF('Gowun+Dodum')] },
  blackhansans:{ label: '검은고딕 (제목형)', stack: `'Black Han Sans',${BASE_STACK}`,  css: [GF('Black+Han+Sans')] },
  dohyeon:     { label: '도현 (제목형)',    stack: `'Do Hyeon',${BASE_STACK}`,        css: [GF('Do+Hyeon')] },
  jua:         { label: '주아 (둥근 고딕)', stack: `'Jua',${BASE_STACK}`,             css: [GF('Jua')] },
};
const DEFAULT_WEB_FONT = 'pretendard';

// 번들 폰트(assets/fonts/*.otf,*.ttf)를 사용자 fontconfig 디렉터리에 등록.
// Docker/실서버·로컬 공통. 실패해도 조용히 넘어간다(시스템 폰트로 폴백).
let registered = false;
function registerBundledFonts() {
  if (registered) return;
  registered = true;
  try {
    if (!fs.existsSync(FONT_DIR)) return;
    const files = fs.readdirSync(FONT_DIR).filter((f) => /\.(otf|ttf|ttc)$/i.test(f));
    if (!files.length) return;
    const dest = path.join(os.homedir() || '/root', '.fonts');
    fs.mkdirSync(dest, { recursive: true });
    let copied = 0;
    for (const f of files) {
      const to = path.join(dest, f);
      try { if (!fs.existsSync(to)) { fs.copyFileSync(path.join(FONT_DIR, f), to); copied++; } } catch (e) {}
    }
    // fontconfig 캐시 갱신(있으면). 비동기, 실패 무시.
    try { execFile('fc-cache', ['-f', dest], () => {}); } catch (e) {}
    if (copied) console.log(`  번들 폰트 등록: ${copied}개 (${dest})`);
  } catch (e) { /* 무시: 시스템 폰트로 폴백 */ }
}

function videoFamily(key) {
  return (VIDEO_FONTS[key] || VIDEO_FONTS[DEFAULT_VIDEO_FONT]).family;
}
function webStack(key) {
  return (WEB_FONTS[key] || WEB_FONTS[DEFAULT_WEB_FONT]).stack;
}
// 지면/메일 <head>에 넣을 스타일시트 link 태그들
function webFontLinks(key) {
  const f = WEB_FONTS[key] || WEB_FONTS[DEFAULT_WEB_FONT];
  const pre = '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>';
  return pre + (f.css || []).map((u) => `<link rel="stylesheet" href="${u}">`).join('');
}
function isVideoFont(key) { return !!VIDEO_FONTS[key]; }
function isWebFont(key) { return !!WEB_FONTS[key]; }

// 설정 UI용 옵션 목록
function options() {
  return {
    video: Object.entries(VIDEO_FONTS).map(([k, v]) => ({ key: k, label: v.label, guaranteed: v.guaranteed })),
    web: Object.entries(WEB_FONTS).map(([k, v]) => ({ key: k, label: v.label })),
    defaults: { video: DEFAULT_VIDEO_FONT, web: DEFAULT_WEB_FONT },
  };
}

module.exports = {
  VIDEO_FONTS, WEB_FONTS, DEFAULT_VIDEO_FONT, DEFAULT_WEB_FONT,
  registerBundledFonts, videoFamily, webStack, webFontLinks, isVideoFont, isWebFont, options,
};
