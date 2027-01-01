INSERT INTO attendance (student_id, attendance_date, session, status, scanner_source, remarks, notes, created_at)
SELECT s.id, d.d, 'morning', 'Absent', 'system', 'Auto-marked as Absent', 'Auto-marked as Absent', d.d || ' 00:00:59'
  FROM students s, (WITH RECURSIVE days(d) AS (SELECT '2026-10-18' UNION ALL SELECT date(d,'+1 day') FROM days WHERE d < '2026-11-06') SELECT d FROM days) d;
