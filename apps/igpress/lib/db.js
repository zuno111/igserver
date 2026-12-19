'use strict';
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

// 데이터 저장 위치 결정
// - 단독 실행파일(pkg)로 구동 시: 실행파일이 놓인 폴더 옆의 data/ (쓰기 가능)
// - 일반 node 실행 시: 프로젝트 루트의 data/
// - 환경변수 IGPRESS_DATA_DIR 가 있으면 최우선
function resolveDataDir() {
  if (process.env.IGPRESS_DATA_DIR) return process.env.IGPRESS_DATA_DIR;
  if (process.pkg) return path.join(path.dirname(process.execPath), 'data');
  return path.join(__dirname, '..', 'data');
}
const DATA_DIR = resolveDataDir();
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = path.join(DATA_DIR, 'igpress.db');
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  email        TEXT UNIQUE NOT NULL,
  password     TEXT NOT NULL,
  name         TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 언론사(테넌트)
CREATE TABLE IF NOT EXISTS publications (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  slug         TEXT UNIQUE NOT NULL,
  name         TEXT NOT NULL,
  tagline      TEXT DEFAULT '',
  description  TEXT DEFAULT '',
  brand_color  TEXT DEFAULT '#1a1a2e',
  accent_color TEXT DEFAULT '#e94560',
  logo_text    TEXT DEFAULT '',
  established  TEXT NOT NULL DEFAULT (date('now')),
  publisher    TEXT DEFAULT '',
  contact      TEXT DEFAULT '',
  ads_enabled  INTEGER NOT NULL DEFAULT 1,
  ad_client    TEXT DEFAULT '',
  ad_slot      TEXT DEFAULT '',
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 필진/편집진 (언론사 멤버십)
CREATE TABLE IF NOT EXISTS memberships (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  publication_id INTEGER NOT NULL REFERENCES publications(id) ON DELETE CASCADE,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role           TEXT NOT NULL DEFAULT 'reporter', -- owner / editor / reporter
  pen_name       TEXT DEFAULT '',
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(publication_id, user_id)
);

CREATE TABLE IF NOT EXISTS categories (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  publication_id INTEGER NOT NULL REFERENCES publications(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  slug           TEXT NOT NULL,
  sort_order     INTEGER NOT NULL DEFAULT 0,
  UNIQUE(publication_id, slug)
);

CREATE TABLE IF NOT EXISTS articles (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  publication_id INTEGER NOT NULL REFERENCES publications(id) ON DELETE CASCADE,
  author_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  category_id    INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  title          TEXT NOT NULL,
  slug           TEXT NOT NULL,
  summary        TEXT DEFAULT '',
  body           TEXT NOT NULL,
  cover_url      TEXT DEFAULT '',
  byline         TEXT DEFAULT '',
  status         TEXT NOT NULL DEFAULT 'draft', -- draft / published
  is_lead        INTEGER NOT NULL DEFAULT 0,
  views          INTEGER NOT NULL DEFAULT 0,
  source         TEXT DEFAULT 'manual', -- manual / ai
  published_at   TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(publication_id, slug)
);

CREATE TABLE IF NOT EXISTS subscribers (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  publication_id INTEGER NOT NULL REFERENCES publications(id) ON DELETE CASCADE,
  email          TEXT NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(publication_id, email)
);

CREATE TABLE IF NOT EXISTS comments (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id     INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  nickname       TEXT NOT NULL,
  body           TEXT NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 외부 언론사 소스 모니터링 (언론사별로 타겟 사이트/RSS 등록)
CREATE TABLE IF NOT EXISTS sources (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  publication_id INTEGER NOT NULL REFERENCES publications(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  feed_url       TEXT NOT NULL,
  platform       TEXT NOT NULL DEFAULT 'rss',   -- rss / youtube / instagram / tiktok
  handle         TEXT DEFAULT '',               -- 표시용(채널명/계정명 등)
  subject_name   TEXT DEFAULT '',               -- 기사 대상(셀럽/인물명)
  category_id    INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  tone           TEXT DEFAULT 'neutral',
  length         TEXT DEFAULT 'medium',
  auto_publish   INTEGER NOT NULL DEFAULT 0,  -- 1이면 재생성 후 바로 발행, 0이면 초안
  show_source    INTEGER NOT NULL DEFAULT 1,  -- 출처 링크 표기
  active         INTEGER NOT NULL DEFAULT 1,
  last_checked   TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 수집 이력 (중복 방지 + 재생성 결과 추적)
CREATE TABLE IF NOT EXISTS ingested_items (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id      INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  publication_id INTEGER NOT NULL REFERENCES publications(id) ON DELETE CASCADE,
  guid           TEXT NOT NULL,           -- 원문 식별자(link 또는 guid)
  src_title      TEXT DEFAULT '',
  src_link       TEXT DEFAULT '',
  src_summary    TEXT DEFAULT '',
  image_url      TEXT DEFAULT '',
  article_id     INTEGER REFERENCES articles(id) ON DELETE SET NULL,
  status         TEXT NOT NULL DEFAULT 'generated', -- generated / failed / skipped
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(source_id, guid)
);

-- 수집 실행 로그 (소스별 성공/실패 이력)
CREATE TABLE IF NOT EXISTS run_logs (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id      INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  publication_id INTEGER NOT NULL REFERENCES publications(id) ON DELETE CASCADE,
  ok             INTEGER NOT NULL DEFAULT 0,
  found          INTEGER NOT NULL DEFAULT 0,
  created        INTEGER NOT NULL DEFAULT 0,
  skipped        INTEGER NOT NULL DEFAULT 0,
  attempts       INTEGER NOT NULL DEFAULT 1,
  duration_ms    INTEGER NOT NULL DEFAULT 0,
  error          TEXT DEFAULT '',
  trigger        TEXT DEFAULT 'manual',   -- manual / auto
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_runlogs_src ON run_logs(source_id, created_at);
CREATE INDEX IF NOT EXISTS idx_runlogs_pub ON run_logs(publication_id, created_at);

-- 뉴스레터 발송 이력
CREATE TABLE IF NOT EXISTS newsletters (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  publication_id INTEGER NOT NULL REFERENCES publications(id) ON DELETE CASCADE,
  subject        TEXT NOT NULL,
  article_ids    TEXT DEFAULT '',   -- JSON 배열
  recipients     INTEGER NOT NULL DEFAULT 0,
  sent           INTEGER NOT NULL DEFAULT 0,
  failed         INTEGER NOT NULL DEFAULT 0,
  status         TEXT NOT NULL DEFAULT 'sent', -- sent / queued(폴백) / partial
  via            TEXT DEFAULT '',   -- smtp / fallback
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_newsletters_pub ON newsletters(publication_id, created_at);

-- 구독자별 관심 카테고리 (세그먼트). 행이 없으면 전체 수신으로 간주
CREATE TABLE IF NOT EXISTS subscriber_categories (
  subscriber_id  INTEGER NOT NULL REFERENCES subscribers(id) ON DELETE CASCADE,
  category_id    INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  PRIMARY KEY (subscriber_id, category_id)
);
CREATE INDEX IF NOT EXISTS idx_subcat_sub ON subscriber_categories(subscriber_id);
CREATE INDEX IF NOT EXISTS idx_subcat_cat ON subscriber_categories(category_id);

-- 생성된 카드뉴스 영상
CREATE TABLE IF NOT EXISTS videos (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  publication_id INTEGER NOT NULL REFERENCES publications(id) ON DELETE CASCADE,
  article_id     INTEGER REFERENCES articles(id) ON DELETE SET NULL,
  title          TEXT NOT NULL,
  file           TEXT NOT NULL,       -- 파일 경로(상대/절대)
  filename       TEXT NOT NULL,
  cards          INTEGER NOT NULL DEFAULT 0,
  duration       REAL NOT NULL DEFAULT 0,
  size           INTEGER NOT NULL DEFAULT 0,
  yt_video_id    TEXT DEFAULT '',     -- 업로드된 유튜브 영상 ID
  yt_url         TEXT DEFAULT '',
  upload_status  TEXT DEFAULT '',     -- '' / uploaded / failed
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_videos_pub ON videos(publication_id, created_at);

-- 구독자에 구독취소 토큰


CREATE INDEX IF NOT EXISTS idx_sources_pub ON sources(publication_id);
CREATE INDEX IF NOT EXISTS idx_ingested_src ON ingested_items(source_id);
CREATE INDEX IF NOT EXISTS idx_articles_pub ON articles(publication_id, status, published_at);
CREATE INDEX IF NOT EXISTS idx_articles_cat ON articles(category_id);
CREATE INDEX IF NOT EXISTS idx_members_pub ON memberships(publication_id);
CREATE INDEX IF NOT EXISTS idx_members_user ON memberships(user_id);
CREATE INDEX IF NOT EXISTS idx_subs_pub ON subscribers(publication_id);
CREATE INDEX IF NOT EXISTS idx_comments_article ON comments(article_id);
`);

// 기존 DB 호환: 없는 컬럼만 안전하게 추가
function ensureColumn(table, col, decl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${decl}`);
}
ensureColumn('sources', 'platform', "TEXT NOT NULL DEFAULT 'rss'");
ensureColumn('sources', 'handle', "TEXT DEFAULT ''");
ensureColumn('sources', 'subject_name', "TEXT DEFAULT ''");
ensureColumn('ingested_items', 'image_url', "TEXT DEFAULT ''");
ensureColumn('ingested_items', 'gallery', "TEXT DEFAULT ''");   // JSON 배열(이미지 여러 장)
ensureColumn('articles', 'gallery', "TEXT DEFAULT ''");          // JSON 배열(기사 이미지 갤러리)
ensureColumn('publications', 'rsshub_base', "TEXT DEFAULT ''");  // 언론사별 RSS 브릿지 베이스
ensureColumn('publications', 'webhook_url', "TEXT DEFAULT ''");  // 실패 알림 웹훅(Slack/Discord)
// 뉴스레터 SMTP 설정 (언론사별)
ensureColumn('publications', 'smtp_host', "TEXT DEFAULT ''");
ensureColumn('publications', 'smtp_port', "INTEGER DEFAULT 587");
ensureColumn('publications', 'smtp_user', "TEXT DEFAULT ''");
ensureColumn('publications', 'smtp_pass', "TEXT DEFAULT ''");
ensureColumn('publications', 'smtp_from', "TEXT DEFAULT ''");
ensureColumn('publications', 'site_url', "TEXT DEFAULT ''");   // 공개 지면 베이스 URL(메일 링크용)
// 구독자 구독취소 토큰
ensureColumn('subscribers', 'unsub_token', "TEXT DEFAULT ''");
// 발행 즉시 알림 / 예약 발송
ensureColumn('publications', 'instant_notify', "INTEGER NOT NULL DEFAULT 0");  // 발행 즉시 구독자 알림
ensureColumn('publications', 'nl_schedule_day', "INTEGER DEFAULT -1");  // 예약 요일 0=일~6=토, 7=매일, -1=끔
ensureColumn('publications', 'nl_schedule_hour', "INTEGER DEFAULT 9");  // 예약 시(0-23)
ensureColumn('publications', 'nl_schedule_count', "INTEGER DEFAULT 5"); // 예약 발송 포함 기사 수
ensureColumn('publications', 'nl_last_sent', "TEXT DEFAULT ''");        // 마지막 예약 발송 일시(중복방지)
ensureColumn('publications', 'nl_include_report', "INTEGER NOT NULL DEFAULT 0"); // 예약 발송에 성과 리포트 포함
ensureColumn('publications', 'nl_segment', "INTEGER NOT NULL DEFAULT 0");        // 예약 발송 카테고리 맞춤
// YouTube 연동 (언론사별)
ensureColumn('publications', 'yt_client_id', "TEXT DEFAULT ''");
ensureColumn('publications', 'yt_client_secret', "TEXT DEFAULT ''");
ensureColumn('publications', 'yt_refresh_token', "TEXT DEFAULT ''");
// 발행 시 카드뉴스 영상 자동 생성·업로드 파이프라인
ensureColumn('publications', 'auto_video', "INTEGER NOT NULL DEFAULT 0");          // 발행 시 영상 자동 생성
ensureColumn('publications', 'auto_video_upload', "INTEGER NOT NULL DEFAULT 0");   // 생성 후 유튜브 자동 업로드
ensureColumn('publications', 'auto_video_privacy', "TEXT DEFAULT 'private'");       // private / unlisted / public
ensureColumn('publications', 'auto_video_delay_min', "INTEGER NOT NULL DEFAULT 0"); // 업로드까지 지연(분), 0=즉시 큐잉
// 영상: 예약 업로드 / 자동 생성 / 오류
ensureColumn('videos', 'scheduled_at', "TEXT DEFAULT ''");   // 예약 업로드 시각(ISO)
ensureColumn('videos', 'auto', "INTEGER NOT NULL DEFAULT 0"); // 발행 시 자동 생성 여부
ensureColumn('videos', 'error', "TEXT DEFAULT ''");          // 마지막 업로드 오류
// 폰트 설정 (언론사별) — 고딕 계열만
ensureColumn('publications', 'video_font', "TEXT DEFAULT 'noto'");       // 영상 카드 폰트
ensureColumn('publications', 'web_font', "TEXT DEFAULT 'pretendard'");   // 지면·메일 폰트
// 영상 템플릿(규격·스타일)
ensureColumn('publications', 'video_format', "TEXT DEFAULT 'portrait'"); // portrait / square / landscape
ensureColumn('publications', 'video_style', "TEXT DEFAULT 'classic'");   // classic / bold / minimal
ensureColumn('videos', 'format', "TEXT DEFAULT 'portrait'");             // 생성 당시 규격
ensureColumn('videos', 'style', "TEXT DEFAULT 'classic'");
ensureColumn('videos', 'w', "INTEGER DEFAULT 1080");
ensureColumn('videos', 'h', "INTEGER DEFAULT 1920");
// 배경음악 / 전환 효과
ensureColumn('publications', 'video_transition', "INTEGER NOT NULL DEFAULT 1"); // 카드 간 크로스페이드
ensureColumn('publications', 'bgm_file', "TEXT DEFAULT ''");             // 업로드된 배경음악 파일 경로
ensureColumn('publications', 'bgm_name', "TEXT DEFAULT ''");             // 배경음악 표시 이름
ensureColumn('publications', 'bgm_volume', "INTEGER NOT NULL DEFAULT 35"); // 배경음악 볼륨(0-100)
// 멀티플랫폼 업로드(인스타그램/틱톡) 연동 (언론사별)
ensureColumn('publications', 'ig_user_id', "TEXT DEFAULT ''");           // 인스타 비즈니스 계정 ID
ensureColumn('publications', 'ig_access_token', "TEXT DEFAULT ''");      // 인스타 장기 액세스 토큰
ensureColumn('publications', 'tiktok_access_token', "TEXT DEFAULT ''");  // 틱톡 액세스 토큰
ensureColumn('publications', 'tiktok_refresh_token', "TEXT DEFAULT ''"); // 틱톡 리프레시 토큰
ensureColumn('publications', 'tiktok_client_key', "TEXT DEFAULT ''");
ensureColumn('publications', 'tiktok_client_secret', "TEXT DEFAULT ''");
// 영상 업로드 대상 플랫폼별 결과
ensureColumn('videos', 'ig_media_id', "TEXT DEFAULT ''");
ensureColumn('videos', 'ig_status', "TEXT DEFAULT ''");
ensureColumn('videos', 'tiktok_publish_id', "TEXT DEFAULT ''");
ensureColumn('videos', 'tiktok_status', "TEXT DEFAULT ''");
ensureColumn('videos', 'public_token', "TEXT DEFAULT ''");   // 공개 영상 URL 서명 토큰(인스타/틱톡 호스팅용)
ensureColumn('videos', 'platforms', "TEXT DEFAULT ''");      // 예약/자동 업로드 대상 플랫폼(JSON 배열)
ensureColumn('publications', 'auto_platforms', "TEXT DEFAULT 'youtube'"); // 자동 업로드 대상(콤마: youtube,instagram,tiktok)
// 소스 수집 상태
ensureColumn('sources', 'last_status', "TEXT DEFAULT ''");       // ok / error
ensureColumn('sources', 'last_error', "TEXT DEFAULT ''");
ensureColumn('sources', 'fail_streak', "INTEGER NOT NULL DEFAULT 0");
ensureColumn('sources', 'run_count', "INTEGER NOT NULL DEFAULT 0");
ensureColumn('sources', 'ok_count', "INTEGER NOT NULL DEFAULT 0");

module.exports = db;
