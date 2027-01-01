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
