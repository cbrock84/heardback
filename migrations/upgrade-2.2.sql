-- Upgrade a 2.1 database to 2.2: page guides. Runs unchanged on SQLite, D1 and Postgres, and is safe to
-- run again (CREATE ... IF NOT EXISTS). The same tables are in sqlite.sql and postgres.sql for new installs.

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
