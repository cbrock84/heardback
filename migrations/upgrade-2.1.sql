-- Upgrade a 2.0 database to 2.1. Runs unchanged on SQLite and Postgres (on Postgres, BIGINT
-- matches the BIGSERIAL id; SQLite accepts it as INTEGER). Run once.
ALTER TABLE feedback ADD COLUMN element TEXT;
ALTER TABLE feedback ADD COLUMN trail TEXT;
ALTER TABLE feedback ADD COLUMN priority TEXT CHECK (priority IS NULL OR priority IN ('p1', 'p2', 'p3'));
ALTER TABLE feedback ADD COLUMN tags TEXT;
ALTER TABLE feedback ADD COLUMN assignee TEXT;
ALTER TABLE feedback ADD COLUMN duplicate_of BIGINT REFERENCES feedback (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS feedback_dup ON feedback (duplicate_of);
