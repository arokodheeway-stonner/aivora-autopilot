-- AIVORA AUTOPILOT initial schema (Cloudflare D1 / SQLite)
-- Tokens and API keys are stored ONLY as AES-GCM ciphertext (encrypted_* columns).

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS owner_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  username TEXT UNIQUE,
  password_hash TEXT,
  timezone TEXT NOT NULL DEFAULT 'Africa/Lagos',
  autopilot_enabled INTEGER NOT NULL DEFAULT 1 CHECK (autopilot_enabled IN (0, 1)),
  autopilot_paused INTEGER NOT NULL DEFAULT 0 CHECK (autopilot_paused IN (0, 1)),
  brand_voice TEXT NOT NULL DEFAULT '',
  settings_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  csrf_token_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_token_hash ON sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS social_accounts (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL CHECK (platform IN ('facebook', 'instagram')),
  account_id TEXT NOT NULL,
  page_id TEXT,
  name TEXT,
  username TEXT,
  encrypted_token TEXT,
  token_expires_at TEXT,
  scopes TEXT,
  is_connected INTEGER NOT NULL DEFAULT 0 CHECK (is_connected IN (0, 1)),
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (platform, account_id)
);
CREATE INDEX IF NOT EXISTS idx_social_accounts_platform ON social_accounts(platform, is_connected);

CREATE TABLE IF NOT EXISTS ai_provider_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  provider TEXT NOT NULL DEFAULT 'openai-compatible',
  base_url TEXT NOT NULL DEFAULT 'https://api.openai.com/v1',
  model TEXT NOT NULL DEFAULT 'gpt-4o-mini',
  encrypted_api_key TEXT,
  temperature REAL NOT NULL DEFAULT 0.7,
  max_tokens INTEGER NOT NULL DEFAULT 1200,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS content_categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('AUTO', 'APPROVAL')),
  description TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS content_items (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  topic TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'ai-education' REFERENCES content_categories(id),
  platforms_json TEXT NOT NULL DEFAULT '["facebook","instagram"]',
  caption TEXT NOT NULL DEFAULT '',
  hashtags_json TEXT NOT NULL DEFAULT '[]',
  image_url TEXT,
  video_url TEXT,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN (
    'DRAFT','PENDING_APPROVAL','APPROVED','SCHEDULED','PUBLISHING',
    'PUBLISHED','FAILED','REJECTED','CANCELLED'
  )),
  scheduled_at TEXT,
  published_at TEXT,
  classification TEXT NOT NULL DEFAULT 'AUTO' CHECK (classification IN ('AUTO','APPROVAL')),
  classification_reason TEXT NOT NULL DEFAULT '',
  approved_at TEXT,
  approved_by TEXT,
  error TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0,
  next_retry_at TEXT,
  idempotency_key TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_content_status_due ON content_items(status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_content_status_retry ON content_items(status, next_retry_at);
CREATE INDEX IF NOT EXISTS idx_content_created ON content_items(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_content_category ON content_items(category);

CREATE TABLE IF NOT EXISTS publishing_queue (
  id TEXT PRIMARY KEY,
  content_id TEXT NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('facebook','instagram')),
  status TEXT NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','PUBLISHING','PUBLISHED','FAILED','CANCELLED')),
  scheduled_at TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_retry_at TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  locked_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (content_id, platform)
);
CREATE INDEX IF NOT EXISTS idx_queue_status_due ON publishing_queue(status, scheduled_at, next_retry_at);

CREATE TABLE IF NOT EXISTS published_posts (
  id TEXT PRIMARY KEY,
  content_id TEXT NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('facebook','instagram')),
  account_id TEXT,
  external_post_id TEXT NOT NULL,
  external_url TEXT,
  published_at TEXT NOT NULL DEFAULT (datetime('now')),
  raw_response_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (platform, external_post_id),
  UNIQUE (content_id, platform)
);
CREATE INDEX IF NOT EXISTS idx_published_content ON published_posts(content_id);
CREATE INDEX IF NOT EXISTS idx_published_at ON published_posts(published_at DESC);

CREATE TABLE IF NOT EXISTS approval_history (
  id TEXT PRIMARY KEY,
  content_id TEXT NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('SUBMITTED','APPROVED','REJECTED','CANCELLED','SCHEDULED')),
  actor TEXT NOT NULL DEFAULT 'owner',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_approval_content ON approval_history(content_id, created_at);

CREATE TABLE IF NOT EXISTS automation_logs (
  id TEXT PRIMARY KEY,
  level TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('info','warn','error')),
  event TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  content_id TEXT REFERENCES content_items(id) ON DELETE SET NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_logs_created ON automation_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_logs_event ON automation_logs(event, created_at DESC);

CREATE TABLE IF NOT EXISTS analytics_snapshots (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL CHECK (platform IN ('facebook','instagram')),
  account_id TEXT NOT NULL,
  metric_date TEXT NOT NULL,
  followers INTEGER,
  reach INTEGER,
  impressions INTEGER,
  engagement INTEGER,
  likes INTEGER,
  comments INTEGER,
  shares INTEGER,
  views INTEGER,
  raw_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (platform, account_id, metric_date)
);
CREATE INDEX IF NOT EXISTS idx_analytics_date ON analytics_snapshots(metric_date DESC, platform);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL DEFAULT 'info',
  title TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0,1)),
  content_id TEXT REFERENCES content_items(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  read_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications(is_read, created_at DESC);

CREATE TABLE IF NOT EXISTS agent_tasks (
  id TEXT PRIMARY KEY,
  instruction TEXT NOT NULL,
  intent TEXT NOT NULL DEFAULT 'unknown',
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','RUNNING','COMPLETED','FAILED','NEEDS_APPROVAL','NEEDS_CLARIFICATION')),
  result_text TEXT NOT NULL DEFAULT '',
  result_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_agent_tasks_created ON agent_tasks(created_at DESC);

CREATE TABLE IF NOT EXISTS media_items (
  id TEXT PRIMARY KEY,
  filename TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL,
  storage_key TEXT UNIQUE,
  mime_type TEXT,
  media_type TEXT NOT NULL DEFAULT 'image' CHECK (media_type IN ('image','video')),
  size_bytes INTEGER,
  source TEXT NOT NULL DEFAULT 'url' CHECK (source IN ('url','upload')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_media_created ON media_items(created_at DESC);

CREATE TABLE IF NOT EXISTS oauth_states (
  id TEXT PRIMARY KEY,
  state_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_oauth_states_hash ON oauth_states(state_hash, expires_at);

CREATE TABLE IF NOT EXISTS login_attempts (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  ip_hash TEXT,
  success INTEGER NOT NULL DEFAULT 0 CHECK (success IN (0,1)),
  attempted_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_login_attempts_user_time ON login_attempts(username, attempted_at DESC);

-- Stored copy of synced comments (so GET /api/comments works when Meta is unreachable).
CREATE TABLE IF NOT EXISTS social_comments (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL CHECK (platform IN ('facebook','instagram')),
  external_comment_id TEXT NOT NULL,
  external_post_id TEXT,
  author_name TEXT,
  message TEXT NOT NULL DEFAULT '',
  commented_at TEXT,
  replied_at TEXT,
  reply_text TEXT,
  raw_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (platform, external_comment_id)
);
CREATE INDEX IF NOT EXISTS idx_comments_created ON social_comments(commented_at DESC, platform);

-- Seed rows: owner placeholder (username/password set by one-time setup), AI config, categories.
INSERT OR IGNORE INTO owner_settings (id, timezone) VALUES (1, 'Africa/Lagos');
INSERT OR IGNORE INTO ai_provider_config (id) VALUES (1);

INSERT OR IGNORE INTO content_categories (id, name, mode, description, sort_order) VALUES
  ('ai-education',      'AI Education',      'AUTO',     'Routine educational AI content', 1),
  ('ai-tutorial',       'AI Tutorial',       'AUTO',     'How-to tutorials', 2),
  ('ai-tools',          'AI Tools',          'AUTO',     'AI tool explainers', 3),
  ('creator-education', 'Creator Education', 'AUTO',     'Creator skills education', 4),
  ('motivation',        'Motivation',        'AUTO',     'Motivational content', 5),
  ('marketing',         'Marketing',         'APPROVAL', 'Marketing content requires approval', 6),
  ('promotion',         'Promotion',         'APPROVAL', 'Promotions and pricing require approval', 7),
  ('announcement',      'Announcement',      'APPROVAL', 'Announcements require approval', 8);

-- ===== Migration 0002 (media / Supabase Storage) =====
-- AIVORA AUTOPILOT migration 0002: Supabase Storage media + video-required posts.
-- Additive and non-destructive: existing rows are copied, nothing is reset.
-- media_items is rebuilt only to widen the source CHECK ('generated') and
-- make url nullable (storage_path is the source of truth; signed URLs expire).

CREATE TABLE IF NOT EXISTS media_items_new (
  id TEXT PRIMARY KEY,
  filename TEXT NOT NULL DEFAULT '',
  url TEXT,
  storage_key TEXT UNIQUE,
  mime_type TEXT,
  media_type TEXT NOT NULL DEFAULT 'image' CHECK (media_type IN ('image','video')),
  size_bytes INTEGER,
  source TEXT NOT NULL DEFAULT 'url' CHECK (source IN ('url','upload','generated')),
  storage_provider TEXT NOT NULL DEFAULT 'url' CHECK (storage_provider IN ('url','supabase')),
  storage_bucket TEXT,
  storage_path TEXT,
  upload_status TEXT NOT NULL DEFAULT 'ready' CHECK (upload_status IN ('ready','pending','failed')),
  generation_status TEXT CHECK (generation_status IN ('pending','ready','failed')),
  generation_prompt TEXT,
  post_id TEXT REFERENCES content_items(id) ON DELETE SET NULL,
  campaign_id TEXT,
  width INTEGER,
  height INTEGER,
  duration_seconds REAL,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO media_items_new
  (id, filename, url, storage_key, mime_type, media_type, size_bytes, source, created_at)
  SELECT id, filename, url, storage_key, mime_type, media_type, size_bytes, source, created_at
  FROM media_items;

DROP TABLE media_items;
ALTER TABLE media_items_new RENAME TO media_items;

CREATE INDEX IF NOT EXISTS idx_media_created ON media_items(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_media_type_source ON media_items(media_type, source, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_media_post ON media_items(post_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_media_storage_path
  ON media_items(storage_bucket, storage_path) WHERE storage_path IS NOT NULL;

-- Content media requirements. media_requirement='video' means the owner must
-- supply the video; such a post can never publish without an attached video.
ALTER TABLE content_items ADD COLUMN media_id TEXT REFERENCES media_items(id) ON DELETE SET NULL;
ALTER TABLE content_items ADD COLUMN media_requirement TEXT NOT NULL DEFAULT 'none'
  CHECK (media_requirement IN ('none','image','video'));
ALTER TABLE content_items ADD COLUMN media_status TEXT NOT NULL DEFAULT 'ready'
  CHECK (media_status IN ('ready','waiting_for_video','waiting_for_image'));

CREATE INDEX IF NOT EXISTS idx_content_media ON content_items(media_id);
CREATE INDEX IF NOT EXISTS idx_content_media_status ON content_items(media_status, status);

-- Optional image-generation model for the configured AI provider
-- (AI_IMAGE_MODEL Worker variable takes precedence when set).
ALTER TABLE ai_provider_config ADD COLUMN image_model TEXT NOT NULL DEFAULT '';

-- AIVORA AUTOPILOT migration 0003: autonomous AI content strategist.
-- Additive only: two new tables, no existing data touched.
-- Autonomous settings (enabled flag + three daily posting times,
-- Africa/Lagos) live in owner_settings.settings_json, so no column
-- changes are needed there.

-- Single-row AI knowledge profile: what the business is, who it serves and
-- what the strategist may draw on. Editable by the owner at any time.
CREATE TABLE IF NOT EXISTS ai_knowledge (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  business_description TEXT NOT NULL DEFAULT '',
  goals TEXT NOT NULL DEFAULT '',
  projects TEXT NOT NULL DEFAULT '',
  products_services TEXT NOT NULL DEFAULT '',
  target_audience TEXT NOT NULL DEFAULT '',
  links TEXT NOT NULL DEFAULT '',
  materials_text TEXT NOT NULL DEFAULT '',
  brand_voice_notes TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO ai_knowledge (id) VALUES (1);

-- One row per planned daily slot (morning / afternoon / night).
-- UNIQUE(plan_date, slot) is the duplicate-prevention guarantee: the
-- planner can run on every cron tick and after restarts without ever
-- creating a second post for the same slot.
-- scheduled_at is stored in UTC; plan_date is the Africa/Lagos date.
CREATE TABLE IF NOT EXISTS content_plan_slots (
  id TEXT PRIMARY KEY,
  plan_date TEXT NOT NULL,
  slot TEXT NOT NULL CHECK (slot IN ('morning', 'afternoon', 'night')),
  scheduled_at TEXT NOT NULL,
  topic TEXT NOT NULL DEFAULT '',
  rationale TEXT NOT NULL DEFAULT '',
  series_key TEXT NOT NULL DEFAULT '',
  content_type TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN (
    'planned', 'scheduled', 'pending_approval', 'video_required',
    'needs_attention', 'published', 'failed', 'skipped'
  )),
  content_item_id TEXT REFERENCES content_items(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (plan_date, slot)
);
CREATE INDEX IF NOT EXISTS idx_plan_slots_date ON content_plan_slots(plan_date, slot);
CREATE INDEX IF NOT EXISTS idx_plan_slots_status ON content_plan_slots(status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_plan_slots_content ON content_plan_slots(content_item_id);

-- Long-form content quality metadata (migration 0004).
ALTER TABLE content_items ADD COLUMN content_format TEXT NOT NULL DEFAULT '';
ALTER TABLE content_items ADD COLUMN target_word_min INTEGER;
ALTER TABLE content_items ADD COLUMN target_word_max INTEGER;
ALTER TABLE content_items ADD COLUMN word_count INTEGER;
ALTER TABLE content_items ADD COLUMN quality_score INTEGER;
ALTER TABLE content_plan_slots ADD COLUMN content_format TEXT NOT NULL DEFAULT '';
ALTER TABLE content_plan_slots ADD COLUMN target_word_min INTEGER;
ALTER TABLE content_plan_slots ADD COLUMN target_word_max INTEGER;
ALTER TABLE content_plan_slots ADD COLUMN word_count INTEGER;
ALTER TABLE content_plan_slots ADD COLUMN quality_score INTEGER;
