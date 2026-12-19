'use strict';
const crypto = require('crypto');

// 한글/영문 혼용 슬러그 생성
function slugify(text, fallbackPrefix) {
  let s = String(text || '').trim().toLowerCase();
  // 한글은 유지, 공백/특수문자 정리
  s = s.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
  if (!s) s = (fallbackPrefix || 'item') + '-' + crypto.randomBytes(3).toString('hex');
  if (s.length > 80) s = s.slice(0, 80).replace(/-+$/g, '');
  return s;
}

// 중복 시 뒤에 숫자 붙여 유일 슬러그 확보
function uniqueSlug(base, existsFn) {
  let slug = base;
  let n = 2;
  while (existsFn(slug)) {
    slug = base + '-' + n;
    n++;
  }
  return slug;
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// 한글 조사 선택 (받침 유무). pair 예: '을/를', '이/가', '은/는', '와/과'
function josa(word, pair) {
  const [withF, noF] = pair.split('/');
  const ch = String(word || '').trim().slice(-1);
  const code = ch.charCodeAt(0);
  if (code < 0xac00 || code > 0xd7a3) return noF; // 한글 아니면 받침 없음 취급
  const hasFinal = (code - 0xac00) % 28 !== 0;
  return hasFinal ? withF : noF;
}

module.exports = { slugify, uniqueSlug, escapeHtml, josa };
