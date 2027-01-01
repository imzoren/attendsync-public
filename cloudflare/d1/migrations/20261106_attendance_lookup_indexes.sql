-- AttendSync: indexes to keep the absence-scan path cheap on D1's free tier.
-- The scheduler selects classes with real scans for a date (attendance_date +
-- scanner_source) and re-checks "already processed" via the unique key
-- (student_id, attendance_date, session). These indexes are additive; no
-- existing table, column, or row is modified.

CREATE INDEX IF NOT EXISTS idx_attendance_date_source
  ON attendance(attendance_date, scanner_source);
