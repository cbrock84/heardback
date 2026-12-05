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
  element         TEXT,                          -- JSON: picked element {selector, tag, text, box, shot_w, shot_h}
  trail           TEXT,                          -- JSON array of the last clicks and page changes, <= 20
  status          TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'known', 'planned', 'fixed', 'closed')),
  title           TEXT,                          -- public Known issues line, <= 140
  staff_note      TEXT,                          -- admins only, <= 2000
  roadmap_item_id BIGINT REFERENCES roadmap_items (id) ON DELETE SET NULL,
  priority        TEXT CHECK (priority IS NULL OR priority IN ('p1', 'p2', 'p3')),
  tags            TEXT,                          -- comma-separated, lowercase, <= 8
  assignee        TEXT,                          -- admin email, lowercased
  duplicate_of    BIGINT REFERENCES feedback (id) ON DELETE SET NULL,  -- merged into this report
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
CREATE INDEX IF NOT EXISTS feedback_dup    ON feedback (duplicate_of);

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

CREATE TABLE IF NOT EXISTS feedback_guides (     -- page guides: numbered steps behind the ? button
  scope      TEXT NOT NULL DEFAULT '',          -- '' for the whole app, or an organization (ctx.scope.orgId)
  page       TEXT NOT NULL,                      -- "/projects/", "/projects/:id/" or "/settings/*"
  title      TEXT NOT NULL,
  steps      TEXT NOT NULL,                      -- JSON [{ "text": "...", "target": "css selector or empty" }]
  auto_open  INTEGER NOT NULL DEFAULT 1,         -- 1: opens by itself the first time someone visits the page
  version    INTEGER NOT NULL DEFAULT 1,         -- goes up on every change, so a changed guide opens once more
  source     TEXT NOT NULL DEFAULT 'admin',      -- 'admin': written on the Guides page; 'file': from the guides file (read-only here)
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (scope, page)
);

CREATE TABLE IF NOT EXISTS feedback_guide_events ( -- per guide, per day: opens, Show me, finished, Did this help
  scope TEXT NOT NULL DEFAULT '',
  page  TEXT NOT NULL,
  kind  TEXT NOT NULL,                           -- open, auto, show, done, yes, no, or miss1..miss12 (step not found)
  day   TEXT NOT NULL,                           -- YYYY-MM-DD UTC
  n     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (scope, page, kind, day)
);

CREATE TABLE IF NOT EXISTS feedback_guide_reports ( -- reports sent from a guide (a No vote or "This step is wrong")
  feedback_id BIGINT NOT NULL PRIMARY KEY,         -- feedback.id
  scope       TEXT NOT NULL DEFAULT '',
  page        TEXT NOT NULL,                      -- the guide's page, so "Tell them it's fixed" finds them
  step        INTEGER                             -- 1-12, or empty for the guide as a whole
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
