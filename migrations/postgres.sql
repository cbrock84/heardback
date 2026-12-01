-- Heardback schema, Postgres. One migration; split as you like. The reference server writes ISO-8601 UTC strings;
-- Postgres casts them to timestamptz on insert and compare. Swap TEXT for UUID on id columns if the host uses UUIDs.

CREATE TABLE IF NOT EXISTS roadmap_items (
  id           BIGSERIAL PRIMARY KEY,
  title        TEXT NOT NULL,
  description  TEXT,
  bucket       TEXT NOT NULL DEFAULT 'next' CHECK (bucket IN ('progress', 'next', 'later', 'considering', 'shipped')),
  audience     TEXT NOT NULL DEFAULT 'all' CHECK (audience IN ('all', 'admins')),
  area         TEXT,
  sort         INTEGER NOT NULL DEFAULT 0,
  shipped_at   TIMESTAMPTZ,
  shipped_note TEXT,
  shipped_link TEXT,
  created_by   TEXT,
  created_at   TIMESTAMPTZ NOT NULL,
  updated_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS roadmap_bucket ON roadmap_items (bucket, sort, id);

CREATE TABLE IF NOT EXISTS feedback (
  id              BIGSERIAL PRIMARY KEY,
  created_at      TIMESTAMPTZ NOT NULL,
  email           TEXT NOT NULL,                 -- reporter, lowercased
  user_id         TEXT,
  side            TEXT NOT NULL DEFAULT 'app' CHECK (side IN ('app', 'staff')),
  org_id          TEXT,                          -- workspace the reporter was in, if any
  kind            TEXT NOT NULL CHECK (kind IN ('problem', 'idea', 'question', 'praise')),
  page            TEXT NOT NULL,                 -- cleaned path + safe query, <= 400
  comment         TEXT NOT NULL,                 -- <= 4000
  shot_key        TEXT,                          -- feedback/<org|none>/<id>-shot.<ext>
  viewport        TEXT,
  agent           TEXT,
  errors          TEXT,                          -- JSON array (jsonb works too) of strings, <= 10
  status          TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'known', 'planned', 'fixed', 'closed')),
  title           TEXT,                          -- public Known issues line, <= 140
  staff_note      TEXT,                          -- admins only, <= 2000
  roadmap_item_id BIGINT REFERENCES roadmap_items (id) ON DELETE SET NULL,
  updated_by      TEXT,
  updated_at      TIMESTAMPTZ,
  -- closure notice
  change_note     TEXT,                          -- "What changed", shown to the reporter, <= 2000
  change_link     TEXT,                          -- same-site path to see it
  change_kind     TEXT CHECK (change_kind IS NULL OR change_kind IN ('fix', 'feature')),
  change_steps    TEXT,                          -- JSON array of up to 6 how-to steps
  guide_url       TEXT,                          -- help page on one of GUIDE_ORIGINS
  guide_title     TEXT,
  after_shot_key  TEXT,
  notified_at     TIMESTAMPTZ,
  notice_result   TEXT,                          -- shown in the app | emailed | email failed | before notices
  seen_at         TIMESTAMPTZ,
  -- housekeeping
  alerted_at      TIMESTAMPTZ,                          -- admin alert claimed or sent
  shots_purged_at TIMESTAMPTZ                           -- screenshots deleted by retention
);
CREATE INDEX IF NOT EXISTS feedback_status ON feedback (status, id);
CREATE INDEX IF NOT EXISTS feedback_email  ON feedback (email, id);
CREATE INDEX IF NOT EXISTS feedback_org    ON feedback (org_id);
CREATE INDEX IF NOT EXISTS feedback_road   ON feedback (roadmap_item_id);

CREATE TABLE IF NOT EXISTS feedback_views (
  day   DATE NOT NULL,
  email TEXT NOT NULL,
  side  TEXT NOT NULL DEFAULT 'app',
  path  TEXT NOT NULL,                           -- page shape: numbers and UUIDs become :id
  n     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, email, path)
);

CREATE TABLE IF NOT EXISTS feedback_strip_hidden (
  email        TEXT PRIMARY KEY,           -- store lowercased,
  hidden_until TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS feedback_orgs (       -- optional: FEEDBACK_ORGS_ENABLED
  org_id   TEXT PRIMARY KEY,
  added_by TEXT,
  added_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS feedback_errors (     -- optional: when the host has no error log
  ref         TEXT PRIMARY KEY,                  -- "<page shape> <message>", <= 200
  message     TEXT NOT NULL,
  count       INTEGER NOT NULL DEFAULT 1,
  first_seen  TIMESTAMPTZ NOT NULL,
  last_seen   TIMESTAMPTZ NOT NULL,
  resolved_at TIMESTAMPTZ
);

-- Installing notices on a database that already has fixed reports? Mark them noticed first so
-- nobody gets a stale email:
-- UPDATE feedback SET notified_at = :now, notice_result = 'before notices', seen_at = :now WHERE status IN ('fixed', 'closed');
