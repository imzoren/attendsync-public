-- Add server-side presence timestamp (UTC, set by app; no user device clock).
ALTER TABLE users ADD COLUMN last_seen_at TEXT;
CREATE INDEX IF NOT EXISTS idx_users_last_seen_at ON users(last_seen_at);