INSERT OR IGNORE INTO students
  (student_id, school_id, first_name, middle_name, last_name, gender, grade, section,
   guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type, created_at)
SELECT 'STU-2026-' || printf('%06d', v), 'ASNHS-2026-' || printf('%06d', v), 'Meas', NULL,
       'Fixture' || v, 'Other', '7', 'A', 'Meas Guardian', 'Mother', '09170000099',
       'QR-MEAS-' || printf('%06d', v), 'Active', 'new', '2026-01-01 00:00:00'
FROM (WITH RECURSIVE cnt(v) AS (SELECT 100000 UNION ALL SELECT v + 1 FROM cnt WHERE v < 100498) SELECT v FROM cnt);
