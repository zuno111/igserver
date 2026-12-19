'use strict';
// 영상 템플릿 — 규격(화면 비율)과 디자인 스타일 프리셋.
// 규격별 레이아웃 상수(L)를 두고, 영상 엔진이 비율에 맞춰 카드를 그린다.

const FORMATS = {
  portrait: {
    label: '세로 9:16 (쇼츠·릴스·틱톡)', w: 1080, h: 1920,
    L: { mx: 90, titleSize: 86, titlePer: 13, titleLines: 5, barH: 200, logoSize: 40,
         headSize: 66, headPer: 15, headLines: 3, bodySize: 46, bodyPer: 20, bodyTop: 420, bodyLH: 66, maxBody: 10,
         idxSize: 40, footH: 100, footSize: 30, coverLogoSize: 44, coverTagSize: 40 },
  },
  square: {
    label: '정사각 1:1 (인스타 피드)', w: 1080, h: 1080,
    L: { mx: 80, titleSize: 72, titlePer: 16, titleLines: 3, barH: 150, logoSize: 36,
         headSize: 56, headPer: 18, headLines: 2, bodySize: 40, bodyPer: 25, bodyTop: 300, bodyLH: 58, maxBody: 7,
         idxSize: 34, footH: 80, footSize: 27, coverLogoSize: 40, coverTagSize: 34 },
  },
  landscape: {
    label: '가로 16:9 (유튜브·페북)', w: 1920, h: 1080,
    L: { mx: 130, titleSize: 88, titlePer: 26, titleLines: 3, barH: 150, logoSize: 40,
         headSize: 62, headPer: 34, headLines: 2, bodySize: 46, bodyPer: 44, bodyTop: 330, bodyLH: 66, maxBody: 7,
         idxSize: 38, footH: 90, footSize: 30, coverLogoSize: 46, coverTagSize: 40 },
  },
};
const DEFAULT_FORMAT = 'portrait';

// 스타일 프리셋 — 본문 카드의 배경·글자색·악센트 처리
const STYLES = {
  classic: { label: '클래식', bodyBg: '#ffffff', headText: '#141416', bodyText: '#333333',
    footBg: '#fafafb', footText: '#999999', barUsesBrand: true, accentBar: true },
  bold:    { label: '볼드 (임팩트)', bodyBg: '#141416', headText: '#ffffff', bodyText: '#d4d4d8',
    footBg: '#0e0e10', footText: '#8a8a90', barUsesBrand: true, accentBar: true, heavy: true },
  minimal: { label: '미니멀', bodyBg: '#ffffff', headText: '#111114', bodyText: '#555558',
    footBg: '#ffffff', footText: '#bbbbbe', barUsesBrand: false, accentBar: true, thin: true },
};
const DEFAULT_STYLE = 'classic';

function format(key) { return FORMATS[key] || FORMATS[DEFAULT_FORMAT]; }
function style(key) { return STYLES[key] || STYLES[DEFAULT_STYLE]; }
function isFormat(key) { return !!FORMATS[key]; }
function isStyle(key) { return !!STYLES[key]; }
function options() {
  return {
    formats: Object.entries(FORMATS).map(([k, v]) => ({ key: k, label: v.label, w: v.w, h: v.h })),
    styles: Object.entries(STYLES).map(([k, v]) => ({ key: k, label: v.label })),
    defaults: { format: DEFAULT_FORMAT, style: DEFAULT_STYLE },
  };
}

module.exports = { FORMATS, STYLES, DEFAULT_FORMAT, DEFAULT_STYLE, format, style, isFormat, isStyle, options };
