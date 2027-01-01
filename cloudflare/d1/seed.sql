-- ============================================================================
-- AttendSync — D1 seed data (TEST/DEV ONLY)
-- ============================================================================
-- This is synthetic seed data for the Cloudflare migration validation.
-- It is NOT production data (production MariaDB is not reachable from here).
-- Passwords are bcrypt hashes of a well-known test password; rotate before any
-- real use. Do not treat these accounts as production credentials.
-- ============================================================================

-- password for all three seeded users: <well-known test-seed password; see test harness>
-- $2y$10$mLStDshzdv61Zkhe8KpWaujkjKnSAkp3Qv2HEVCtt1f0n3mSzfttG

INSERT OR IGNORE INTO users (id, username, first_name, middle_name, last_name, suffix, password, role, grade, section)
VALUES
  (107, 'admin',    'Ada',  'M', 'Admin',   NULL, '$2y$10$mLStDshzdv61Zkhe8KpWaujkjKnSAkp3Qv2HEVCtt1f0n3mSzfttG', 'Administrator', NULL, NULL),
  (108, 'teacher1', 'Tom',  'R', 'Teacher', NULL, '$2y$10$mLStDshzdv61Zkhe8KpWaujkjKnSAkp3Qv2HEVCtt1f0n3mSzfttG', 'Teacher',       '7',  'A'),
  (109, 'guard1',   'Gina', 'S', 'Guard',   NULL, '$2y$10$mLStDshzdv61Zkhe8KpWaujkjKnSAkp3Qv2HEVCtt1f0n3mSzfttG', 'Guard',         NULL, NULL);

INSERT OR IGNORE INTO settings (setting_key, setting_value, setting_group, description) VALUES
  ('school_name',              'AttendSync National High School', 'general',   'School display name'),
  ('timezone',                 'Asia/Manila',                    'general',   'Application timezone'),
  ('time_in_start',            '06:00',                          'attendance','Morning time-in window start'),
  ('time_in_end',              '08:00',                          'attendance','Morning time-in window end'),
  ('time_out_start',           '11:00',                          'attendance','Morning time-out window start'),
  ('time_out_end',             '12:30',                          'attendance','Morning time-out window end'),
  ('afternoon_time_in_start',  '12:00',                          'attendance','Afternoon time-in start'),
  ('afternoon_time_in_end',    '13:30',                          'attendance','Afternoon time-in end'),
  ('afternoon_time_out_start', '16:00',                          'attendance','Afternoon time-out start'),
  ('afternoon_time_out_end',   '17:30',                          'attendance','Afternoon time-out end'),
  ('enable_afternoon',         '0',                              'attendance','Afternoon session enabled'),
  ('late_threshold',           '15',                             'attendance','Minutes after start = Late'),
  ('qr_scan_duration',         '5',                              'attendance','Dedupe window for duplicate scans (minutes)'),
  ('school_year',              '2026-2027',                      'general',   'Current school year'),
  ('school_calendar_status',      'verified',                     'general',   'Local dev: seeded calendar treated as verified'),
  ('school_calendar_verified_at', '2026-06-01T00:00:00.000Z',     'general',   'Local dev verification stamp'),
  ('school_calendar_verified_by', 'seed',                         'general',   'Local dev verification stamp'),
  ('school_calendar_verified_note','Seeded local calendar (school_day) verified for development/tests only — NOT official data', 'general', 'Local dev verification note');

INSERT OR IGNORE INTO school_calendar (calendar_date, day_type, notes)
SELECT d, 'school_day', 'Seed day' FROM (
  WITH RECURSIVE days(d) AS (
    SELECT '2026-09-01' UNION ALL SELECT date(d, '+1 day') FROM days WHERE d < '2026-11-30'
  ) SELECT d FROM days
);

INSERT OR IGNORE INTO guardians (id, full_name, phone_number, telegram_token, telegram_status) VALUES
  (1, 'Guardian One',   '09171234567', 'g-token-0001', 'Pending'),
  (2, 'Guardian Two',   '09179876543', 'g-token-0002', 'Pending');

INSERT OR IGNORE INTO students
  (id, student_id, school_id, first_name, middle_name, last_name, gender, grade, section,
   address, guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type)
VALUES
  (1, 'STU-2026-000001', 'ASNHS-2026-000001', 'Juan', 'D', 'Dela Cruz', 'Male', '7', 'A',
   '123 Rizal Street', 'Guardian One', 'Mother', '09171234567', 'QR-2026-000001', 'Active', 'new'),
  (2, 'STU-2026-000002', 'ASNHS-2026-000002', '=HYPERLINK("http://evil.example","x")', 'P', 'Injection', 'Female', '7', 'A',
   '456 Mabini Street', 'Guardian Two', 'Father', '09179876543', 'QR-2026-000002', 'Active', 'new');

INSERT OR IGNORE INTO student_guardians (student_id, guardian_id, relationship, is_primary) VALUES
  (1, 1, 'Mother', 1),
  (2, 2, 'Father', 1);
