-- Tables used only by the standalone app (app/), which runs on SQLite (Node) or D1. Run after sqlite.sql.

CREATE TABLE IF NOT EXISTS hb_rate (               -- fixed-window rate limits
  k   TEXT NOT NULL,
  win INTEGER NOT NULL,
  n   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (k, win)
);

CREATE TABLE IF NOT EXISTS hb_outbox (             -- demo mode: email that would have been sent
  id         INTEGER PRIMARY KEY,
  org_id     TEXT NOT NULL,
  to_addr    TEXT NOT NULL,
  subject    TEXT NOT NULL,
  body       TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS hb_outbox_org ON hb_outbox (org_id, id);

CREATE TABLE IF NOT EXISTS hb_visitors (           -- demo mode: one sandbox per visitor, wiped after an hour
  id         TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS hb_visitors_age ON hb_visitors (created_at);

CREATE TABLE IF NOT EXISTS hb_settings (           -- branding and app settings; scope 'global', or a demo sandbox
  scope TEXT NOT NULL,
  k     TEXT NOT NULL,
  v     TEXT,
  PRIMARY KEY (scope, k)
);
