-- AttendSync — widen import_history.status CHECK to cover approval workflow states
-- NOT APPLIED AUTOMATICALLY. Run only with explicit authorization.
--
-- Background: the teacher bulk-import approval workflow (reports.importStudents
-- teacher branch) writes an import_history row with status 'Pending Approval' right
-- after persisting the batch approval request. The original CHECK constraint only
-- allowed ('Completed','Completed with Warnings','Failed','Processing'), so the
-- pending insert failed with:
--   CHECK constraint failed: status IN ('Completed','Completed with Warnings','Failed','Processing')
--     : SQLITE_CONSTRAINT_CHECK [code: 7500]
-- The D1 error propagated through the Worker catch-all as a generic HTTP 500
-- ("An unexpected error occurred. Please try again.") which the Teacher UI rendered
-- as "Import Failed - An unexpected error occurred. Please try again." even though the
-- approval request itself had been created successfully.
--
-- This migration rebuilds import_history with an expanded status CHECK that also
-- allows the approval workflow states ('Pending Approval', 'Approved', 'Rejected',
-- 'Cancelled') while preserving all existing rows and columns.

PRAGMA foreign_keys=off;

DROP TABLE IF EXISTS import_history_repair_new;

CREATE TABLE import_history_repair_new (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  import_session_id   TEXT NOT NULL,
  filename            TEXT NOT NULL,
  user_id             INTEGER NOT NULL,
  user_name           TEXT NOT NULL,
  user_role           TEXT NOT NULL,
  total               INTEGER NOT NULL DEFAULT 0,
  imported            INTEGER NOT NULL DEFAULT 0,
  skipped             INTEGER NOT NULL DEFAULT 0,
  failed              INTEGER NOT NULL DEFAULT 0,
  guardians_created   INTEGER NOT NULL DEFAULT 0,
  guardians_reused    INTEGER NOT NULL DEFAULT 0,
  photos_matched      INTEGER NOT NULL DEFAULT 0,
  photos_missing      INTEGER NOT NULL DEFAULT 0,
  photo_errors        INTEGER NOT NULL DEFAULT 0,
  status              TEXT NOT NULL DEFAULT 'Completed'
                      CHECK (status IN ('Completed','Completed with Warnings','Failed','Processing','Pending Approval','Approved','Rejected','Cancelled')),
  created_at          TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

INSERT INTO import_history_repair_new (id, import_session_id, filename, user_id, user_name, user_role, total, imported, skipped, failed, guardians_created, guardians_reused, photos_matched, photos_missing, photo_errors, status, created_at)
SELECT id, import_session_id, filename, user_id, user_name, user_role, total, imported, skipped, failed, guardians_created, guardians_reused, photos_matched, photos_missing, photo_errors, status, created_at
FROM import_history;

DROP TABLE import_history;
ALTER TABLE import_history_repair_new RENAME TO import_history;

PRAGMA foreign_keys=on;
