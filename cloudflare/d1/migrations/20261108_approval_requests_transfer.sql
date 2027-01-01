-- AttendSync — add 'transfer' as an approval_requests.request_type
--
-- The frontend/backend now supports Teacher transfer requests in addition to
-- the previous register/edit/drop types. Production databases created before
-- this migration need the CHECK constraint widened.
--
-- Safe/transactional pattern for D1 (SQLite): rebuild the table.

PRAGMA foreign_keys=off;
BEGIN TRANSACTION;

CREATE TABLE approval_requests_new (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  request_type  TEXT NOT NULL CHECK (request_type IN ('register','edit','drop','transfer')),
  teacher_id    INTEGER NOT NULL,
  student_id    INTEGER,
  is_batch      INTEGER DEFAULT 0,
  batch_id      TEXT,
  student_count INTEGER DEFAULT 1,
  request_data  TEXT NOT NULL CHECK (json_valid(request_data)),
  original_data TEXT CHECK (original_data IS NULL OR json_valid(original_data)),
  status        TEXT DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  admin_remarks TEXT,
  created_at    TEXT DEFAULT CURRENT_TIMESTAMP,
  reviewed_at   TEXT,
  approved_by   INTEGER,
  FOREIGN KEY (teacher_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE SET NULL
);

INSERT INTO approval_requests_new
  (id, request_type, teacher_id, student_id, is_batch, batch_id, student_count,
   request_data, original_data, status, admin_remarks, created_at, reviewed_at, approved_by)
SELECT id, request_type, teacher_id, student_id, is_batch, batch_id, student_count,
       request_data, original_data, status, admin_remarks, created_at, reviewed_at, approved_by
  FROM approval_requests;

DROP TABLE approval_requests;
ALTER TABLE approval_requests_new RENAME TO approval_requests;

CREATE INDEX IF NOT EXISTS idx_ar_teacher   ON approval_requests(teacher_id);
CREATE INDEX IF NOT EXISTS idx_ar_status    ON approval_requests(status);
CREATE INDEX IF NOT EXISTS idx_ar_created   ON approval_requests(created_at);
CREATE INDEX IF NOT EXISTS idx_ar_approved_by ON approval_requests(approved_by);
CREATE INDEX IF NOT EXISTS idx_ar_batch_id  ON approval_requests(batch_id);
CREATE INDEX IF NOT EXISTS idx_ar_is_batch  ON approval_requests(is_batch);

COMMIT;
PRAGMA foreign_keys=on;
