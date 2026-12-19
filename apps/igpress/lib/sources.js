'use strict';
// 외부 언론사 소스(RSS/Atom) 수집기 — 추가 의존성 없이 구현
// 실서비스 환경에서는 외부 피드에 그대로 접근합니다.
// (프록시 환경이면 HTTPS_PROXY 를 참고하되, 기본은 표준 fetch)

function unwrapCdata(s) {
  return String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
}
function decodeEntities(s) {
  if (!s) return '';
  return String(s)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
}
function stripTags(s) {
  // CDATA 를 먼저 벗긴 뒤 태그 제거, 마지막에 엔티티 해제
  let t = unwrapCdata(s).replace(/<[^>]+>/g, ' ');
  return decodeEntities(t).replace(/\s+/g, ' ').trim();
}
function tag(block, name) {
  // <name ...>...</name> 또는 <ns:name>...</ns:name>
  const re = new RegExp('<(?:[a-zA-Z0-9]+:)?' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9]+:)?' + name + '>', 'i');
  const m = block.match(re);
  return m ? m[1].trim() : '';
}
function attr(block, name, at) {
  const re = new RegExp('<(?:[a-zA-Z0-9]+:)?' + name + '[^>]*\\b' + at + '=["\']([^"\']*)["\']', 'i');
  const m = block.match(re);
  return m ? m[1] : '';
}

const IMG_EXT = /\.(jpg|jpeg|png|webp|gif|avif)(\?|$)/i;

// 항목 내 모든 이미지 추출 (인스타·틱톡 캐러셀, 여러 media:content/img 대응)
function extractImages(block) {
  const out = [];
  const push = (u) => { if (u && !out.includes(u)) out.push(u); };
  let m;
  const reThumb = /<media:thumbnail[^>]*\burl=["']([^"']+)["']/gi;
  while ((m = reThumb.exec(block))) push(m[1]);
  const reContent = /<media:content[^>]*\burl=["']([^"']+)["'][^>]*>/gi;
  while ((m = reContent.exec(block))) { const tag = m[0]; if (/type=["']image/i.test(tag) || IMG_EXT.test(m[1])) push(m[1]); }
  const reEnc = /<enclosure[^>]*\burl=["']([^"']+)["'][^>]*>/gi;
  while ((m = reEnc.exec(block))) { if (/type=["']image/i.test(m[0]) || IMG_EXT.test(m[1])) push(m[1]); }
  const reImg = /<img[^>]*\bsrc=["']([^"']+)["']/gi;
  while ((m = reImg.exec(block))) push(m[1]);
  return out;
}
// 단일 대표 이미지 (하위호환)
function extractImage(block) {
  const imgs = extractImages(block);
  return imgs[0] || '';
}

// XML(RSS 2.0 / Atom) → 표준 항목 배열 (미디어 썸네일 포함)
function parseFeed(xml) {
  const items = [];
  if (!xml) return items;
  const isAtom = /<feed[\s>]/i.test(xml) && !/<rss[\s>]/i.test(xml);
  const blocks = xml.match(isAtom ? /<entry[\s\S]*?<\/entry>/gi : /<item[\s\S]*?<\/item>/gi) || [];
  for (const b of blocks) {
    let title = stripTags(tag(b, 'title'));
    let link = '', summary = '', guid = '', published = '', author = '';
    let videoId = '';
    if (isAtom) {
      link = attr(b, 'link', 'href') || stripTags(tag(b, 'link'));
      // YouTube Atom 은 media:description 에 설명이 들어감
      summary = stripTags(tag(b, 'description') || tag(b, 'summary') || tag(b, 'content'));
      videoId = stripTags(tag(b, 'videoId'));
      guid = videoId || stripTags(tag(b, 'id')) || link;
      published = stripTags(tag(b, 'published') || tag(b, 'updated'));
      author = stripTags(tag(b, 'name'));
    } else {
      link = stripTags(tag(b, 'link'));
      summary = stripTags(tag(b, 'description') || tag(b, 'encoded'));
      guid = stripTags(tag(b, 'guid')) || link;
      published = stripTags(tag(b, 'pubDate'));
      author = stripTags(tag(b, 'creator') || tag(b, 'author'));
    }
    // 유튜브 링크에서 videoId 보강
    if (!videoId && link) {
      const mv = link.match(/[?&]v=([0-9A-Za-z_-]{6,})/) || link.match(/youtu\.be\/([0-9A-Za-z_-]{6,})/) || link.match(/\/watch\/([0-9A-Za-z_-]{6,})/);
      if (mv) videoId = mv[1];
    }
    const imgs = extractImages(b);
    const image = imgs[0] || '';
    // 유튜브는 영상 프레임 썸네일, 그 외는 피드에 담긴 이미지들(캐러셀 등)
    const gallery = videoId ? youtubeGallery(videoId) : imgs.slice(0, 8);
    if (!title && !summary) continue;
    items.push({ guid: guid || link || title, title, link, summary, published, author, image, videoId, gallery });
  }
  return items;
}

// 유튜브 videoId → 공개 썸네일/프레임 갤러리 (ytimg CDN, 추가 API 불필요)
// hqdefault: 커버, 1/2/3.jpg: 영상 시작·중간·끝 프레임(핵심 장면)
function youtubeGallery(videoId) {
  const base = 'https://i.ytimg.com/vi/' + videoId + '/';
  return [
    base + 'hqdefault.jpg',
    base + '1.jpg',
    base + '2.jpg',
    base + '3.jpg',
  ];
}

// 플랫폼 + 입력값(채널ID/핸들/URL) → 수집용 피드 URL
// youtube: channel_id(UC...) → 공식 RSS. @handle 또는 전체 URL은 호출측에서 보강 가능.
// instagram/tiktok: 공식 피드가 없어 브릿지(RSSHub 등) URL 또는 사용자가 넣은 피드 URL 사용.
function buildFeedUrl(platform, input, opts = {}) {
  const v = String(input || '').trim();
  if (platform === 'youtube') {
    // 이미 피드 URL이면 그대로
    if (/feeds\/videos\.xml/i.test(v)) return v;
    // 채널 ID(UC...)
    let cid = v;
    const mUrl = v.match(/channel\/(UC[0-9A-Za-z_-]{20,})/);
    if (mUrl) cid = mUrl[1];
    if (/^UC[0-9A-Za-z_-]{20,}$/.test(cid)) return 'https://www.youtube.com/feeds/videos.xml?channel_id=' + cid;
    // 레거시 사용자명
    const mUser = v.match(/youtube\.com\/user\/([^/?#]+)/i);
    if (mUser) return 'https://www.youtube.com/feeds/videos.xml?user=' + mUser[1];
    // 핸들(@name) 또는 평문 → 채널ID를 모르면 해석 불가. 호출측에서 resolve 필요.
    return null;
  }
  // RSS 브릿지(RSSHub) 기반 플랫폼: 인스타·틱톡·X(트위터)·네이버 블로그
  const BRIDGE_PATH = {
    instagram: (u) => '/instagram/user/' + u,
    tiktok: (u) => '/tiktok/user/' + u,
    twitter: (u) => '/twitter/user/' + u,     // X(트위터)
    naverblog: (u) => '/naver/blog/' + u,     // 네이버 블로그 (RSSHub 경로)
  };
  if (BRIDGE_PATH[platform]) {
    if (/^https?:\/\//i.test(v)) return v; // 사용자가 직접 넣은 브릿지/피드 URL
    // 네이버 블로그는 자체 RSS(rss.blog.naver.com)도 지원
    if (platform === 'naverblog') {
      const id = v.replace(/^@/, '').replace(/^https?:\/\/[^/]+\//i, '').replace(/\/$/, '');
      // 브릿지가 없으면 네이버 공식 블로그 RSS로 바로 연결
      const bridge0 = opts.rsshubBase || process.env.IGPRESS_RSSHUB_BASE || '';
      if (!bridge0) return 'https://rss.blog.naver.com/' + id + '.xml';
    }
    const bridge = opts.rsshubBase || process.env.IGPRESS_RSSHUB_BASE || '';
    if (bridge) {
      const user = v.replace(/^@/, '').replace(/^https?:\/\/[^/]+\//i, '').replace(/\/$/, '');
      return bridge.replace(/\/$/, '') + BRIDGE_PATH[platform](user);
    }
    return null;
  }
  // rss
  if (/^https?:\/\//i.test(v)) return v;
  return 'https://' + v;
}

// YouTube 핸들(@name) → channelId (YOUTUBE_API_KEY 있을 때만)
async function resolveYouTubeChannelId(handleOrName) {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) return null;
  const q = String(handleOrName || '').replace(/^@/, '');
  try {
    // handle 우선 조회
    let r = await fetch(`https://www.googleapis.com/youtube/v3/channels?part=id&forHandle=@${encodeURIComponent(q)}&key=${key}`, { signal: AbortSignal.timeout(10000) });
    let d = await r.json();
    if (d.items && d.items[0]) return d.items[0].id;
    // 검색 폴백
    r = await fetch(`https://www.googleapis.com/youtube/v3/search?part=snippet&type=channel&q=${encodeURIComponent(q)}&maxResults=1&key=${key}`, { signal: AbortSignal.timeout(10000) });
    d = await r.json();
    if (d.items && d.items[0]) return d.items[0].snippet.channelId;
  } catch (e) {}
  return null;
}

async function fetchFeed(url, timeoutMs = 12000) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'user-agent': 'igPress-SourceBot/1.0 (+https://studio-ig)' },
  });
  if (!res.ok) throw new Error('피드 응답 ' + res.status);
  return res.text();
}

// 피드를 가져와 파싱. 실패 시 에러 throw
async function pullFeed(url) {
  const xml = await fetchFeed(url);
  const items = parseFeed(xml);
  if (!items.length && !/<item[\s>]|<entry[\s>]/i.test(xml)) {
    throw new Error('RSS/Atom 형식이 아니거나 항목이 없습니다.');
  }
  return items;
}

module.exports = { parseFeed, fetchFeed, pullFeed, stripTags, buildFeedUrl, resolveYouTubeChannelId, youtubeGallery };
