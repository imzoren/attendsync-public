-- 2026-11-24: Zero-cost storage architecture — durable handover state moves to D1.
-- Workers KV free tier allows only ~1,000 writes/day; D1 free tier allows
-- ~100,000 rows written/day. Durable handover records (backup artifacts,
-- audit trail, checklist, completion state, approved test data, run state)
-- therefore belong in D1, not KV. KV is retained only as a read/list fallback
-- during migration and for rollback, and for genuinely short-lived state.
--
-- Non-destructive: CREATE TABLE IF NOT EXISTS only. Existing KV data is NOT
-- deleted by this migration; it is copied into D1 by the application-level
-- migration endpoint (POST /api/handover/migrate-kv) and retained for rollback.
CREATE TABLE IF NOT EXISTS handover_state (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_handover_state_updated ON handover_state(updated_at);

-- Durable logout markers (security state) also move off the KV write quota.
CREATE TABLE IF NOT EXISTS session_revocations (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_session_revocations_expires ON session_revocations(expires_at);
