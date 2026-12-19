'use strict';
// AI 기사 생성 엔진
// - ANTHROPIC_API_KEY 가 있으면 실제 Claude Messages API 호출
// - 없으면 구조화된 로컬 생성(폴백)으로 플랫폼이 멈추지 않도록 함
// - OPENAI_API_KEY 가 설정돼 있으면 OpenAI 경로도 지원

const API_KEY = process.env.ANTHROPIC_API_KEY || '';
const OPENAI_KEY = process.env.OPENAI_API_KEY || '';
const MODEL = process.env.IGPRESS_AI_MODEL || 'claude-sonnet-4-5-20250929';

function buildPrompt({ topic, keywords, tone, length, category, publicationName }) {
  const toneMap = {
    neutral: '중립적이고 사실 전달 위주의 보도체',
    analytical: '분석적이고 배경·맥락을 짚는 해설체',
    critical: '비판적 시각으로 쟁점을 드러내는 논평체',
    friendly: '독자 친화적이고 쉬운 설명체',
  };
  const lenMap = { short: '약 400자', medium: '약 800자', long: '약 1500자' };
  return `당신은 "${publicationName || '언론사'}"의 기자입니다. 아래 조건으로 기사를 작성하세요.

주제: ${topic}
핵심 키워드: ${keywords || '(없음)'}
카테고리: ${category || '종합'}
문체: ${toneMap[tone] || toneMap.neutral}
분량: ${lenMap[length] || lenMap.medium}

작성 규칙:
- 실제 신문 기사 형식(리드 문단 → 본문 → 마무리)으로 작성한다.
- 과장·허위 사실을 지어내지 말고, 일반적으로 알려진 사실과 합리적 서술 범위에서 쓴다.
- 특정 실존 인물의 허위 발언을 인용하지 않는다.
- 비유나 문학적 수사 없이 사실 서술 위주로 쓴다.

반드시 아래 JSON 형식으로만 응답한다(다른 텍스트 금지):
{"title":"기사 제목","summary":"1~2문장 요약","body":"본문 전체(문단은 \\n\\n 으로 구분)","byline":"기자명 또는 데스크"}`;
}

async function callAnthropic(prompt) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 2000,
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error('Anthropic API ' + res.status + ': ' + t.slice(0, 200));
  }
  const data = await res.json();
  const text = (data.content || []).map((b) => b.text || '').join('');
  return text;
}

async function callOpenAI(prompt) {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + OPENAI_KEY },
    body: JSON.stringify({
      model: process.env.IGPRESS_OPENAI_MODEL || 'gpt-4o-mini',
      max_tokens: 2000,
      messages: [{ role: 'user', content: prompt }],
      response_format: { type: 'json_object' },
    }),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error('OpenAI API ' + res.status + ': ' + t.slice(0, 200));
  }
  const data = await res.json();
  return data.choices?.[0]?.message?.content || '';
}

function extractJson(text) {
  if (!text) return null;
  // 코드펜스 제거
  let t = text.replace(/```json\s*/gi, '').replace(/```/g, '').trim();
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start === -1 || end === -1) return null;
  try {
    return JSON.parse(t.slice(start, end + 1));
  } catch (e) {
    return null;
  }
}

// 폴백: 키가 없을 때도 구조화된 초안을 즉시 생성(구조는 동일한 결과 스키마)
function localDraft({ topic, keywords, tone, length, category, publicationName }) {
  const kws = String(keywords || '')
    .split(/[,\s]+/).filter(Boolean);
  const kwLine = kws.length ? kws.join(', ') : topic;
  const lenMap = { short: 2, medium: 4, long: 6 };
  const paraCount = lenMap[length] || 4;
  const paras = [];
  paras.push(
    `${topic} 관련 사안이 주목받고 있다. ${kwLine}을(를) 중심으로 관심이 이어지는 가운데, 배경과 향후 전망을 정리한다.`
  );
  for (let i = 1; i < paraCount - 1; i++) {
    const kw = kws[(i - 1) % Math.max(kws.length, 1)] || topic;
    paras.push(
      `${kw}에 대해서는 여러 해석이 제기된다. 관련 동향을 짚어 보면, 당분간 이 사안을 둘러싼 논의가 계속될 것으로 보인다. 구체적 사실 확인과 추가 취재가 필요한 지점도 남아 있다.`
    );
  }
  paras.push(`${publicationName || '본지'}는 이 사안의 후속 전개를 지속적으로 다룰 예정이다.`);

  return {
    title: `${topic}, 쟁점과 전망 정리`,
    summary: `${topic} 관련 주요 내용을 ${category || '종합'} 관점에서 정리했다.`,
    body: paras.join('\n\n'),
    byline: `${publicationName || '본지'} 편집부`,
    _fallback: true,
  };
}

async function generateArticle(opts) {
  const prompt = buildPrompt(opts);
  let raw = null;
  let via = null;
  try {
    if (API_KEY) { raw = await callAnthropic(prompt); via = 'anthropic'; }
    else if (OPENAI_KEY) { raw = await callOpenAI(prompt); via = 'openai'; }
  } catch (e) {
    raw = null;
    via = 'error:' + e.message;
  }

  if (raw) {
    const parsed = extractJson(raw);
    if (parsed && parsed.title && parsed.body) {
      return {
        title: String(parsed.title).slice(0, 200),
        summary: String(parsed.summary || '').slice(0, 500),
        body: String(parsed.body),
        byline: String(parsed.byline || '').slice(0, 80),
        via,
        fallback: false,
      };
    }
  }

  const draft = localDraft(opts);
  return { ...draft, via: via || 'local', fallback: true };
}

// ── 외부 소스 기반 재작성 ──────────────────────────────────
// 원문을 복제/번안하지 않고, 사실 관계만 참고해 완전히 새 기사를 작성합니다.
function buildRewritePrompt({ srcTitle, srcSummary, tone, length, category, publicationName }) {
  const toneMap = {
    neutral: '중립적 보도체', analytical: '분석·해설체', critical: '비판적 논평체', friendly: '친화적 설명체',
  };
  const lenMap = { short: '약 400자', medium: '약 800자', long: '약 1500자' };
  return `당신은 "${publicationName || '언론사'}"의 기자입니다. 아래는 외부 매체가 보도한 기사의 제목과 요약입니다. 같은 사안을 당신 매체의 기사로 다시 작성하세요.

[외부 보도 제목] ${srcTitle}
[외부 보도 요약] ${srcSummary || '(요약 없음)'}
카테고리: ${category || '종합'}
문체: ${toneMap[tone] || toneMap.neutral}
분량: ${lenMap[length] || lenMap.medium}

작성 규칙(반드시 준수):
- 원문의 문장·표현·문단 구성을 그대로 베끼거나 단어만 바꾸지 말 것. 사실 관계만 참고해 완전히 새로운 문장으로 쓸 것.
- 원문 요약에 없는 사실, 수치, 발언을 지어내지 말 것. 확인되지 않은 내용은 쓰지 말 것.
- 특정 실존 인물의 허위 발언을 인용하지 말 것.
- 비유나 문학적 수사 없이 사실 서술 위주로 쓸 것.

반드시 아래 JSON 형식으로만 응답한다(다른 텍스트 금지):
{"title":"새 제목","summary":"1~2문장 요약","body":"본문(문단은 \\n\\n 으로 구분)","byline":"기자명 또는 데스크"}`;
}

function localRewrite({ srcTitle, srcSummary, length, category, publicationName }) {
  const base = (srcSummary || srcTitle || '').replace(/\s+/g, ' ').trim();
  const lenMap = { short: 2, medium: 3, long: 4 };
  const n = lenMap[length] || 3;
  const paras = [];
  paras.push(`${srcTitle} 관련 사안이 전해졌다. ${base}`);
  for (let i = 1; i < n - 1; i++) {
    paras.push('관련 내용에 대해서는 추가 확인이 필요하며, 후속 전개에 따라 상황이 달라질 수 있다. 사안의 배경과 영향에 관심이 모인다.');
  }
  paras.push(`${publicationName || '본지'}는 이 사안을 계속 확인해 보도할 예정이다.`);
  return {
    title: srcTitle || `${category || '종합'} 소식`,
    summary: (base.slice(0, 120) || srcTitle),
    body: paras.join('\n\n'),
    byline: `${publicationName || '본지'} 편집부`,
    _fallback: true,
  };
}

async function rewriteArticle(opts) {
  const prompt = buildRewritePrompt(opts);
  let raw = null, via = null;
  try {
    if (API_KEY) { raw = await callAnthropic(prompt); via = 'anthropic'; }
    else if (OPENAI_KEY) { raw = await callOpenAI(prompt); via = 'openai'; }
  } catch (e) { raw = null; via = 'error:' + e.message; }

  if (raw) {
    const parsed = extractJson(raw);
    if (parsed && parsed.title && parsed.body) {
      return {
        title: String(parsed.title).slice(0, 200),
        summary: String(parsed.summary || '').slice(0, 500),
        body: String(parsed.body),
        byline: String(parsed.byline || '').slice(0, 80),
        via, fallback: false,
      };
    }
  }
  const draft = localRewrite(opts);
  return { ...draft, via: via || 'local', fallback: true };
}

// ── 소셜(연예/셀럽) 게시물 기반 기사 ──────────────────────
const PLATFORM_LABEL = { youtube: '유튜브', instagram: '인스타그램', tiktok: '틱톡', twitter: 'X(트위터)', naverblog: '네이버 블로그' };
function buildSocialPrompt({ subjectName, platform, mediaType, caption, channelTitle, tone, length }) {
  const plat = PLATFORM_LABEL[platform] || platform || 'SNS';
  const who = subjectName || channelTitle || '해당 인물';
  const mt = mediaType || (platform === 'youtube' || platform === 'tiktok' ? '영상' : '게시물');
  const lenMap = { short: '약 350자', medium: '약 600자', long: '약 1000자' };
  const toneMap = { neutral: '담백한 연예 단신체', analytical: '배경을 짚는 해설체', friendly: '팬 친화적 소식체', critical: '중립적 관찰체' };
  return `당신은 "${channelTitle || '연예'}" 소식을 다루는 매체의 기자입니다. 아래 정보를 바탕으로 연예 소식 기사를 작성하세요.

[인물/계정] ${who}
[플랫폼] ${plat}
[게시물 유형] ${mt}
[제목 또는 캡션] ${caption || '(캡션 없음)'}

작성 규칙(반드시 준수):
- "${who}가 ${plat}에 새 ${mt}을(를) 공개했다"는 사실과, 위에 주어진 공개 캡션만을 근거로 쓸 것.
- 주어지지 않은 사실, 수치, 발언, 사생활, 관계, 논란을 지어내거나 암시하지 말 것.
- 특정인에 대한 허위·비방·명예훼손성 표현, 외모 평가, 자극적·선정적 표현을 쓰지 말 것.
- 비유나 문학적 수사 없이 사실 서술 위주로 쓸 것. 분량 ${lenMap[length] || lenMap.medium}, 문체는 ${toneMap[tone] || toneMap.neutral}.
- 원문(영상/사진) 자체를 복제·전재하지 말고, 공개 게시 사실만 전할 것.

반드시 아래 JSON 형식으로만 응답한다(다른 텍스트 금지):
{"title":"기사 제목","summary":"1문장 요약","body":"본문(문단은 \\n\\n 으로 구분)","byline":"기자명 또는 데스크"}`;
}

const { josa } = require('./util');
function localSocialDraft({ subjectName, platform, mediaType, caption, channelTitle, publicationName }) {
  const plat = PLATFORM_LABEL[platform] || platform || 'SNS';
  const who = subjectName || channelTitle || '해당 인물';
  const mt = mediaType || (platform === 'youtube' || platform === 'tiktok' ? '영상' : '게시물');
  const cap = (caption || '').replace(/\s+/g, ' ').trim();
  const whoJ = who + josa(who, '이/가');
  const mtJ = mt + josa(mt, '을/를');
  const paras = [];
  paras.push(`${whoJ} ${plat}에 새 ${mtJ} 공개했다.`);
  if (cap) paras.push(`이번 ${mt}에는 "${cap.slice(0, 120)}"라는 내용이 함께 담겼다.`);
  paras.push(`해당 게시물은 ${plat} 공식 계정을 통해 확인할 수 있다. ${publicationName || '본지'}는 관련 소식을 계속 전할 예정이다.`);
  return {
    title: `${who}, ${plat}에 새 ${mt} 공개`,
    summary: `${whoJ} ${plat}에 새 ${mtJ} 올렸다.`,
    body: paras.join('\n\n'),
    byline: `${publicationName || '본지'} 연예부`,
    _fallback: true,
  };
}

async function generateSocialArticle(opts) {
  const prompt = buildSocialPrompt(opts);
  let raw = null, via = null;
  try {
    if (API_KEY) { raw = await callAnthropic(prompt); via = 'anthropic'; }
    else if (OPENAI_KEY) { raw = await callOpenAI(prompt); via = 'openai'; }
  } catch (e) { raw = null; via = 'error:' + e.message; }
  if (raw) {
    const parsed = extractJson(raw);
    if (parsed && parsed.title && parsed.body) {
      return {
        title: String(parsed.title).slice(0, 200),
        summary: String(parsed.summary || '').slice(0, 500),
        body: String(parsed.body),
        byline: String(parsed.byline || '').slice(0, 80),
        via, fallback: false,
      };
    }
  }
  const draft = localSocialDraft(opts);
  return { ...draft, via: via || 'local', fallback: true };
}

function status() {
  return {
    provider: API_KEY ? 'anthropic' : OPENAI_KEY ? 'openai' : 'local',
    model: API_KEY ? MODEL : OPENAI_KEY ? (process.env.IGPRESS_OPENAI_MODEL || 'gpt-4o-mini') : null,
    live: !!(API_KEY || OPENAI_KEY),
  };
}

module.exports = { generateArticle, rewriteArticle, generateSocialArticle, status };
