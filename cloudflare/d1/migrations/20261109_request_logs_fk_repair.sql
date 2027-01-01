-- AttendSync — repair request_logs FK after approval_requests rename-swap migration
-- NOT APPLIED AUTOMATICALLY. Run only with explicit authorization.
--
-- Background: SQLite rewrites dependent FK targets when the referenced table is
-- renamed. The 20261109 approval_requests transfer migration performed:
--   ALTER TABLE approval_requests RENAME TO approval_requests_old;
-- which rewrote request_logs.request_id FK to approval_requests_old. That left
-- a dangling reference and caused approval creation to fail with:
--   "Could not record approval request notifications. The request was not created."
--
-- This script rebuilds request_logs with the correct FK to approval_requests.
-- Safe when request_logs is empty or small; preserves all rows and indexes.
-- Verify before/after with PRAGMA foreign_key_check and row counts.

PRAGMA foreign_keys=off;

DROP TABLE IF EXISTS request_logs_repair_new;

CREATE TABLE request_logs_repair_new (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL,
  action     TEXT NOT NULL CHECK (action IN ('created','reviewed','approved','rejected')),
  user_id    INTEGER NOT NULL,
  remarks    TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (request_id) REFERENCES approval_requests(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

INSERT INTO request_logs_repair_new (id, request_id, action, user_id, remarks, created_at)
SELECT id, request_id, action, user_id, remarks, created_at FROM request_logs;

DROP TABLE request_logs;
ALTER TABLE request_logs_repair_new RENAME TO request_logs;

CREATE INDEX IF NOT EXISTS idx_rl_request_id ON request_logs(request_id);
CREATE INDEX IF NOT EXISTS idx_rl_user_id    ON request_logs(user_id);

PRAGMA foreign_keys=on;
