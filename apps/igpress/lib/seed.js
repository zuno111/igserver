'use strict';
// 데모 데이터 시드: 체험용 언론사 2곳 + 기사. (기존 데이터는 비우지 않고 중복 시 건너뜀)
const bcrypt = require('bcryptjs');
const db = require('./db');
const { slugify, uniqueSlug } = require('./util');

function ensureUser(email, name, pw) {
  let u = db.prepare('SELECT * FROM users WHERE email=?').get(email);
  if (u) return u;
  const info = db.prepare('INSERT INTO users (email,password,name) VALUES (?,?,?)')
    .run(email, bcrypt.hashSync(pw, 10), name);
  return db.prepare('SELECT * FROM users WHERE id=?').get(info.lastInsertRowid);
}

function foundPub(owner, p) {
  let exist = db.prepare('SELECT * FROM publications WHERE slug=?').get(p.slug);
  if (exist) return exist;
  const info = db.prepare(`INSERT INTO publications
    (owner_id,slug,name,tagline,description,brand_color,accent_color,logo_text,publisher,contact)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
    owner.id, p.slug, p.name, p.tagline, p.description, p.brand, p.accent, p.name, p.publisher, owner.email);
  const pubId = info.lastInsertRowid;
  db.prepare('INSERT INTO memberships (publication_id,user_id,role,pen_name) VALUES (?,?,?,?)')
    .run(pubId, owner.id, 'owner', owner.name);
  ['속보', '정치', '경제', '사회', '문화', 'IT', '오피니언'].forEach((c, i) =>
    db.prepare('INSERT INTO categories (publication_id,name,slug,sort_order) VALUES (?,?,?,?)').run(pubId, c, slugify(c, 'c'), i));
  return db.prepare('SELECT * FROM publications WHERE id=?').get(pubId);
}

function addArticle(pub, owner, a) {
  const cat = db.prepare('SELECT id FROM categories WHERE publication_id=? AND name=?').get(pub.id, a.category);
  const base = slugify(a.title, 'art');
  const slug = uniqueSlug(base, (s) => !!db.prepare('SELECT id FROM articles WHERE publication_id=? AND slug=?').get(pub.id, s));
  if (db.prepare('SELECT id FROM articles WHERE publication_id=? AND title=?').get(pub.id, a.title)) return;
  db.prepare(`INSERT INTO articles
    (publication_id,author_id,category_id,title,slug,summary,body,byline,status,is_lead,source,views,published_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'))`).run(
    pub.id, owner.id, cat?.id || null, a.title, slug, a.summary, a.body,
    a.byline || (pub.name + ' 편집부'), 'published', a.lead ? 1 : 0, a.source || 'manual',
    a.views || Math.floor(Math.random() * 400), a.date || new Date().toISOString());
}

const kim = ensureUser('demo@igpress.com', '데모 기자', 'demo123');

const p1 = foundPub(kim, {
  slug: 'techdaily', name: '테크데일리', tagline: '기술이 바꾸는 오늘',
  description: '국내외 IT·스타트업·AI 동향을 다루는 기술 전문 매체', brand: '#0f172a', accent: '#2563eb', publisher: '데모 기자',
});
addArticle(p1, kim, { category: 'IT', lead: 1, views: 1280, title: '생성형 AI, 뉴스룸 작업 방식을 바꾸다', summary: '국내 언론사들이 기사 초안 작성과 자료 정리에 생성형 AI를 도입하는 사례가 늘고 있다.', body: '국내 언론사들이 기사 초안 작성과 자료 정리 단계에 생성형 AI를 도입하는 사례가 늘고 있다.\n\n업계에 따르면 반복적인 속보 처리와 데이터 정리 작업에 AI를 활용하면서 기자들이 심층 취재에 더 많은 시간을 쓰고 있다는 평가가 나온다. 다만 사실 확인과 최종 편집은 사람이 맡는 구조가 일반적이다.\n\n전문가들은 AI 도입이 생산성을 높이는 동시에, 출처 검증과 책임 소재를 명확히 하는 편집 원칙이 함께 마련돼야 한다고 지적한다.\n\n테크데일리는 이 사안의 후속 전개를 지속적으로 다룰 예정이다.' });
addArticle(p1, kim, { category: 'IT', views: 640, title: '온디바이스 AI, 스마트폰 경쟁의 새 축으로', summary: '클라우드 없이 기기 자체에서 AI를 구동하는 온디바이스 기술이 주목받는다.', body: '클라우드 서버를 거치지 않고 기기 자체에서 AI 모델을 구동하는 온디바이스 AI 기술이 스마트폰 경쟁의 새로운 축으로 떠오르고 있다.\n\n온디바이스 방식은 응답 속도가 빠르고 개인정보가 기기 밖으로 나가지 않는다는 장점이 있다. 제조사들은 번역, 요약, 사진 보정 등에서 관련 기능을 확대하고 있다.\n\n다만 기기 성능에 따라 구현 수준이 갈리는 점은 과제로 남아 있다.' });
addArticle(p1, kim, { category: '경제', views: 420, title: '스타트업 투자 심리 회복 조짐', summary: '올해 들어 초기 단계 스타트업에 대한 투자 문의가 늘고 있다는 분석이 나온다.', body: '지난해 위축됐던 스타트업 투자 심리가 회복 조짐을 보이고 있다는 분석이 나온다.\n\n업계 관계자들은 특히 AI와 B2B 소프트웨어 분야에서 초기 단계 투자 문의가 늘고 있다고 전했다. 다만 투자자들이 수익성 지표를 더 엄격하게 따지는 경향은 이어지고 있다.' });
addArticle(p1, kim, { category: '사회', views: 310, title: '디지털 격차 해소 위한 공공 교육 확대', summary: '지방자치단체들이 고령층 대상 디지털 교육 프로그램을 늘리고 있다.', body: '지방자치단체들이 고령층을 대상으로 한 디지털 기기·서비스 교육 프로그램을 확대하고 있다.\n\n키오스크 사용법, 모바일 금융, 공공 앱 활용 등이 주요 교육 내용이다. 참여자들의 만족도가 높아 프로그램을 상설화하는 지역도 늘고 있다.' });

const lee = ensureUser('culture@igpress.com', '문화부 데스크', 'demo123');
const p2 = foundPub(lee, {
  slug: 'citylife', name: '시티라이프', tagline: '도시의 문화를 기록하다',
  description: '공연·전시·로컬 문화를 전하는 생활문화 매체', brand: '#3d1a4a', accent: '#d7263d', publisher: '문화부 데스크',
});
addArticle(p2, lee, { category: '문화', lead: 1, views: 890, title: '도심 속 작은 서점, 다시 늘어나는 이유', summary: '대형 서점 사이에서 개성 있는 동네 책방이 다시 주목받고 있다.', body: '대형 서점과 온라인 서점 사이에서 개성 있는 동네 책방이 다시 주목받고 있다.\n\n큐레이션과 북토크, 전시 등 공간을 매개로 한 경험이 사람들을 불러 모으는 요인으로 꼽힌다. 책을 파는 곳을 넘어 지역 커뮤니티의 거점 역할을 하는 사례가 늘고 있다.\n\n시티라이프는 지역 문화 공간의 변화를 계속 기록해 나갈 예정이다.' });
addArticle(p2, lee, { category: '문화', views: 530, title: '가을 공연 시즌, 소극장 무대가 풍성하다', summary: '중소 규모 극장을 중심으로 다양한 창작 공연이 무대에 오른다.', body: '가을 공연 시즌을 맞아 중소 규모 극장을 중심으로 다양한 창작 공연이 무대에 오르고 있다.\n\n대형 뮤지컬과 달리 실험적인 연출과 밀착된 관객 경험이 소극장 무대의 매력으로 꼽힌다. 관객들은 배우와 가까운 거리에서 호흡하는 점을 장점으로 든다.' });
addArticle(p2, lee, { category: '사회', views: 280, title: '지역 축제, 관광에서 주민 참여형으로', summary: '보여주기식 행사에서 벗어나 주민이 기획에 참여하는 축제가 늘고 있다.', body: '지역 축제가 외부 관광객을 겨냥한 보여주기식 행사에서 주민 참여형으로 바뀌고 있다.\n\n주민이 기획 단계부터 참여하고 지역 상인과 예술가가 함께 콘텐츠를 만드는 방식이 확산되고 있다. 지속 가능성과 지역 정체성을 함께 살린다는 평가가 나온다.' });

// 데모 구독자 (세그먼트 포함) — 테크데일리
function addSubscriber(pub, email, catNames) {
  let s = db.prepare('SELECT id FROM subscribers WHERE publication_id=? AND email=?').get(pub.id, email);
  if (!s) { const info = db.prepare('INSERT INTO subscribers (publication_id,email) VALUES (?,?)').run(pub.id, email); s = { id: info.lastInsertRowid }; }
  (catNames || []).forEach((cn) => {
    const c = db.prepare('SELECT id FROM categories WHERE publication_id=? AND name=?').get(pub.id, cn);
    if (c) db.prepare('INSERT OR IGNORE INTO subscriber_categories (subscriber_id,category_id) VALUES (?,?)').run(s.id, c.id);
  });
}
addSubscriber(p1, 'it-reader@example.com', ['IT']);
addSubscriber(p1, 'eco-reader@example.com', ['경제']);
addSubscriber(p1, 'all-reader@example.com', []);

console.log('시드 완료:');
console.log(' - 데모 계정: demo@igpress.com / demo123 (테크데일리)');
console.log(' - 데모 계정: culture@igpress.com / demo123 (시티라이프)');
console.log(' - 언론사 2곳, 기사 ' + db.prepare("SELECT COUNT(*) c FROM articles WHERE status='published'").get().c + '건 발행');
