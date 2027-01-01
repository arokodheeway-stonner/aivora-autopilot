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
