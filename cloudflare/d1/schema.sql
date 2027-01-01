-- ============================================================================
-- AttendSync — D1 (SQLite) schema
-- ============================================================================
-- Converted from schema/schema.sql (MariaDB 12.3.2) for Cloudflare D1.
--
-- CONVERSION NOTES (faithful translation, no semantic change intended):
--   int(11) AUTO_INCREMENT  -> INTEGER PRIMARY KEY AUTOINCREMENT
--   enum('a','b')           -> TEXT + CHECK (values preserved)
--   varchar(n)/text/longtext-> TEXT
--   date/time/datetime/ts   -> TEXT (ISO-8601 / CURRENT_TIMESTAMP)
--   decimal(p,s)            -> REAL
--   tinyint(1)              -> INTEGER (0/1)
--   ON UPDATE CURRENT_TIMESTAMP -> AFTER UPDATE trigger (see bottom)
--   KEY/UNIQUE KEY          -> CREATE INDEX / UNIQUE INDEX
--   FK names + ON DELETE    -> preserved
--   utf8mb4 / COLLATE       -> dropped (SQLite is UTF-8, one collation)
--   json_valid() CHECK      -> kept (D1 includes JSON1)
--
-- D1 DIFFERENCES THAT MATTER (documented, not hidden):
--   * MySQL GET_LOCK() advisory locks are unavailable. D1 is single-writer;
--     the app must use a D1 row/flag for mutual exclusion instead.
--   * ALTER TABLE is limited in SQLite (ADD COLUMN only, no CHANGE). The PHP
--     runtime defensive DDL (ALTER ... ADD COLUMN) becomes unnecessary because
--     this schema already contains those columns.
-- ============================================================================

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------------
-- Rebuild support: drop children before parents.
-- (SQLite performs an implicit DELETE FROM on DROP TABLE when foreign_keys is
--  ON, so a parent cannot be dropped while a populated child still references
--  it. This block is a no-op for a fresh database and makes re-application of
--  this file safe on a populated database. The per-table DROP lines below are
--  then no-ops. PRODUCTION MUST USE migrations/, NOT this file.)
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS files;
DROP TABLE IF EXISTS webrtc_signals;
DROP TABLE IF EXISTS webrtc_sessions;
DROP TABLE IF EXISTS webrtc_participants;
DROP TABLE IF EXISTS sf4_snapshots;
DROP TABLE IF EXISTS student_risk_cache;
DROP TABLE IF EXISTS risk_interventions;
DROP TABLE IF EXISTS risk_alerts;
DROP TABLE IF EXISTS message_log;
DROP TABLE IF EXISTS learner_status;
DROP TABLE IF EXISTS import_errors;
DROP TABLE IF EXISTS import_history;
DROP TABLE IF EXISTS notifications;
DROP TABLE IF EXISTS request_logs;
DROP TABLE IF EXISTS approval_requests;
DROP TABLE IF EXISTS settings;
DROP TABLE IF EXISTS school_calendar;
DROP TABLE IF EXISTS scan_audit;
DROP TABLE IF EXISTS attendance_notification_logs;
DROP TABLE IF EXISTS attendance;
DROP TABLE IF EXISTS student_guardians;
DROP TABLE IF EXISTS students;
DROP TABLE IF EXISTS guardians;
DROP TABLE IF EXISTS users;
DROP TABLE IF EXISTS abc;

-- ---------------------------------------------------------------------------
-- abc  (orphan table preserved verbatim for parity; no references in app)
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS abc;
CREATE TABLE abc (
  id INTEGER
);

-- ---------------------------------------------------------------------------
-- users
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS users;
CREATE TABLE users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE,
  first_name    TEXT,
  middle_name   TEXT,
  last_name     TEXT,
  suffix        TEXT,
  password      TEXT NOT NULL,               -- bcrypt ($2y$...) from PHP password_hash
  role          TEXT NOT NULL DEFAULT 'Teacher'
                CHECK (role IN ('Administrator','Teacher','Guard')),
  grade         TEXT,
  section       TEXT,
  last_login    TEXT,
  last_seen_at  TEXT,                         -- server-side presence timestamp (UTC)
  created_at    TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at    TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_users_role ON users(role);
CREATE INDEX idx_users_grade_section ON users(grade, section);
CREATE INDEX idx_users_last_seen_at ON users(last_seen_at);

-- ---------------------------------------------------------------------------
-- guardians
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS guardians;
CREATE TABLE guardians (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  full_name        TEXT NOT NULL,
  phone_number     TEXT,
  telegram_token   TEXT UNIQUE,
  telegram_chat_id TEXT UNIQUE,
  telegram_status  TEXT NOT NULL DEFAULT 'Pending',
  linked_at        TEXT,
  qr_path          TEXT,
  created_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_guardians_phone_number ON guardians(phone_number);
CREATE INDEX idx_guardians_telegram_status ON guardians(telegram_status);

-- ---------------------------------------------------------------------------
-- students
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS students;
CREATE TABLE students (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id             TEXT NOT NULL UNIQUE,
  school_id              TEXT NOT NULL UNIQUE,
  first_name             TEXT NOT NULL,
  middle_name            TEXT,
  last_name              TEXT NOT NULL,
  gender                 TEXT NOT NULL CHECK (gender IN ('Male','Female','Other')),
  other_gender           TEXT,
  birthdate              TEXT,
  grade                  TEXT NOT NULL,
  section                TEXT NOT NULL,
  address                TEXT,
  father_name            TEXT,
  mother_name            TEXT,
  guardian_name          TEXT NOT NULL,
  guardian_relationship  TEXT NOT NULL,
  guardian_contact       TEXT NOT NULL,
  telegram_chat_id       TEXT,
  telegram_token         TEXT,
  telegram_status        TEXT DEFAULT 'Pending' CHECK (telegram_status IN ('Pending','Linked')),
  linked_at              TEXT,
  qr_code                TEXT NOT NULL UNIQUE,
  photo                  TEXT,
  status                 TEXT DEFAULT 'Active' CHECK (status IN ('Active','Inactive')),
  enrollment_type        TEXT NOT NULL DEFAULT 'new' CHECK (enrollment_type IN ('new','transfer')),
  remarks                TEXT,
  notes                  TEXT,
  created_at             TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at             TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_students_grade_section ON students(grade, section);
CREATE INDEX idx_students_status ON students(status);

-- ---------------------------------------------------------------------------
-- student_guardians
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS student_guardians;
CREATE TABLE student_guardians (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id            INTEGER NOT NULL,
  guardian_id           INTEGER NOT NULL,
  relationship          TEXT NOT NULL DEFAULT 'Guardian',
  is_primary            INTEGER NOT NULL DEFAULT 0,
  notifications_enabled INTEGER NOT NULL DEFAULT 1,
  created_at            TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at            TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (student_id, guardian_id),
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
  FOREIGN KEY (guardian_id) REFERENCES guardians(id)
);
CREATE INDEX idx_student_guardians_student_id ON student_guardians(student_id);
CREATE INDEX idx_student_guardians_guardian_id ON student_guardians(guardian_id);

-- ---------------------------------------------------------------------------
-- guardian_registration_tokens (single-use, expiring, revocable)
--
-- See cloudflare/d1/migrations/20261106_guardian_registration_tokens.sql.
-- The raw token is never stored: it is "<row id>.<HMAC signature>".
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS guardian_registration_tokens;
CREATE TABLE guardian_registration_tokens (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id          INTEGER NOT NULL,
  created_at          TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at          TEXT NOT NULL,
  used_at             TEXT,
  used_guardian_id    INTEGER,
  revoked_at          TEXT,
  created_by_user_id  INTEGER,
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
);
CREATE INDEX idx_grt_student ON guardian_registration_tokens(student_id);
CREATE INDEX idx_grt_expires ON guardian_registration_tokens(expires_at);
CREATE INDEX idx_grt_active ON guardian_registration_tokens(student_id, used_at, revoked_at, expires_at);

-- ---------------------------------------------------------------------------
-- attendance
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS attendance;
CREATE TABLE attendance (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id          INTEGER NOT NULL,
  attendance_date     TEXT NOT NULL,
  session             TEXT DEFAULT 'morning' CHECK (session IN ('morning','afternoon')),
  morning_status      TEXT,
  afternoon_status    TEXT,
  time_in             TEXT,
  time_out            TEXT,
  status              TEXT NOT NULL DEFAULT 'Present'
                      CHECK (status IN ('Present','Late','Absent','Excused','Half-Day')),
  scanner_source      TEXT,
  remarks             TEXT,
  notes               TEXT,
  notification_sent   TEXT,
  notification_sent_at TEXT,
  created_at          TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at          TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_by          INTEGER,
  excuse_proof_path   TEXT,
  excuse_proof_mime   TEXT,
  excuse_proof_original TEXT,
  UNIQUE (student_id, attendance_date, session),
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
  FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX idx_attendance_student_date ON attendance(student_id, attendance_date);
CREATE INDEX idx_attendance_date ON attendance(attendance_date);
CREATE INDEX idx_attendance_session ON attendance(session);
CREATE INDEX idx_attendance_date_session ON attendance(attendance_date, session);
CREATE INDEX idx_attendance_time_out ON attendance(time_out);
CREATE INDEX idx_attendance_notification ON attendance(notification_sent);
CREATE INDEX idx_attendance_status ON attendance(status);
CREATE INDEX idx_attendance_created_at ON attendance(created_at);
CREATE INDEX idx_attendance_updated_by ON attendance(updated_by);
CREATE INDEX idx_attendance_status_date_session ON attendance(status, attendance_date, session);

-- ---------------------------------------------------------------------------
-- attendance_notification_logs
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS attendance_notification_logs;
-- D1 equivalent of schema/migrations/2026_09_notification_idempotency.sql:
--   * attendance_id is NULLABLE (risk notifications are student-scoped, no row)
--   * sent_at has a DEFAULT
--   * student-scoped unique key added (NULLs are distinct in SQLite, so
--     attendance-scoped rows are unaffected) — matches the migration's intent.
CREATE TABLE attendance_notification_logs (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  attendance_id     INTEGER,
  student_id        INTEGER NOT NULL,
  attendance_date   TEXT NOT NULL,
  session           TEXT NOT NULL,
  notification_type TEXT NOT NULL,
  sent_at           TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  status            TEXT DEFAULT 'sent',
  resend_count      INTEGER DEFAULT 0,
  error_message     TEXT,
  UNIQUE (attendance_id, notification_type),
  UNIQUE (student_id, notification_type, attendance_date),
  FOREIGN KEY (attendance_id) REFERENCES attendance(id) ON DELETE CASCADE,
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
);
CREATE INDEX idx_anl_attendance ON attendance_notification_logs(attendance_id);
CREATE INDEX idx_anl_student_date ON attendance_notification_logs(student_id, attendance_date, session);
CREATE INDEX idx_anl_type ON attendance_notification_logs(notification_type);
CREATE INDEX idx_anl_sent_at ON attendance_notification_logs(sent_at);
CREATE INDEX idx_anl_type_status ON attendance_notification_logs(notification_type, status);

-- ---------------------------------------------------------------------------
-- scan_audit
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS scan_audit;
CREATE TABLE scan_audit (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id         INTEGER NOT NULL,
  attendance_id      INTEGER,
  scanned_by_user_id INTEGER,
  scanner_source     TEXT,
  scanned_at         TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  attendance_date    TEXT,
  session            TEXT,
  status             TEXT,
  result             TEXT
);
CREATE INDEX idx_scan_audit_scanned_at ON scan_audit(scanned_at);
CREATE INDEX idx_scan_audit_student_date ON scan_audit(student_id, attendance_date);
CREATE INDEX idx_scan_audit_scanned_by ON scan_audit(scanned_by_user_id);

-- ---------------------------------------------------------------------------
-- school_calendar
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS school_calendar;
CREATE TABLE school_calendar (
  calendar_date TEXT PRIMARY KEY,
  day_type      TEXT NOT NULL DEFAULT 'school_day',
  notes         TEXT,
  source        TEXT,
  source_ref    TEXT,
  review_required INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at    TEXT DEFAULT CURRENT_TIMESTAMP
);

-- ---------------------------------------------------------------------------
-- settings
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS settings;
CREATE TABLE settings (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  setting_key   TEXT NOT NULL UNIQUE,
  setting_value TEXT,
  setting_group TEXT DEFAULT 'general',
  description   TEXT,
  created_at    TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at    TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_settings_group ON settings(setting_group);

-- ---------------------------------------------------------------------------
-- approval_requests
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS approval_requests;
CREATE TABLE approval_requests (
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
CREATE INDEX idx_ar_teacher ON approval_requests(teacher_id);
CREATE INDEX idx_ar_status ON approval_requests(status);
CREATE INDEX idx_ar_created ON approval_requests(created_at);
CREATE INDEX idx_ar_approved_by ON approval_requests(approved_by);
CREATE INDEX idx_ar_batch_id ON approval_requests(batch_id);
CREATE INDEX idx_ar_is_batch ON approval_requests(is_batch);

-- ---------------------------------------------------------------------------
-- request_logs
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS request_logs;
CREATE TABLE request_logs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL,
  action     TEXT NOT NULL CHECK (action IN ('created','reviewed','approved','rejected')),
  user_id    INTEGER NOT NULL,
  remarks    TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (request_id) REFERENCES approval_requests(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX idx_rl_request_id ON request_logs(request_id);
CREATE INDEX idx_rl_user_id ON request_logs(user_id);

-- ---------------------------------------------------------------------------
-- notifications
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS notifications;
CREATE TABLE notifications (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  recipient_user_id INTEGER NOT NULL,
  type              TEXT NOT NULL,
  title             TEXT NOT NULL,
  message           TEXT NOT NULL,
  reference_type    TEXT NOT NULL DEFAULT 'approval_request',
  reference_id      INTEGER,
  is_read           INTEGER NOT NULL DEFAULT 0,
  created_at        TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  read_at           TEXT,
  UNIQUE (recipient_user_id, type, reference_id),
  FOREIGN KEY (recipient_user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX idx_ntf_recipient_read ON notifications(recipient_user_id, is_read);
CREATE INDEX idx_ntf_recipient_created ON notifications(recipient_user_id, created_at);

-- ---------------------------------------------------------------------------
-- import_history
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS import_history;
CREATE TABLE import_history (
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
                      CHECK (status IN ('Completed','Completed with Warnings','Failed','Processing')),
  created_at          TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX idx_ih_user_id ON import_history(user_id);
CREATE INDEX idx_ih_created_at ON import_history(created_at);
CREATE INDEX idx_ih_status ON import_history(status);
CREATE INDEX idx_ih_session ON import_history(import_session_id);

-- ---------------------------------------------------------------------------
-- import_errors
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS import_errors;
CREATE TABLE import_errors (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  import_session_id TEXT NOT NULL,
  excel_row         INTEGER NOT NULL,
  raw_data          TEXT NOT NULL CHECK (json_valid(raw_data)),
  corrected_data    TEXT CHECK (corrected_data IS NULL OR json_valid(corrected_data)),
  validation_errors TEXT NOT NULL CHECK (json_valid(validation_errors)),
  status            TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','fixed','imported')),
  created_at        TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at        TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_ie_session_id ON import_errors(import_session_id);
CREATE INDEX idx_ie_status ON import_errors(status);
CREATE INDEX idx_ie_excel_row ON import_errors(excel_row);

-- ---------------------------------------------------------------------------
-- learner_status
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS learner_status;
CREATE TABLE learner_status (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id     INTEGER NOT NULL,
  school_year    TEXT NOT NULL,
  grade          TEXT NOT NULL,
  section        TEXT NOT NULL,
  status         TEXT DEFAULT 'Active' CHECK (status IN ('Active','Transferred Out','Dropped','NLPA')),
  reason         TEXT,
  effective_date TEXT,
  remarks        TEXT,
  updated_by     INTEGER,
  updated_at     TEXT DEFAULT CURRENT_TIMESTAMP,
  created_at     TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (student_id, school_year),
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
  FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX idx_ls_student ON learner_status(student_id);
CREATE INDEX idx_ls_school_year ON learner_status(school_year);
CREATE INDEX idx_ls_grade ON learner_status(grade);
CREATE INDEX idx_ls_section ON learner_status(section);
CREATE INDEX idx_ls_status ON learner_status(status);

-- ---------------------------------------------------------------------------
-- message_log
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS message_log;
CREATE TABLE message_log (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  guardian_id       INTEGER,
  original_message  TEXT,
  processed_message TEXT,
  status            TEXT DEFAULT 'sent' CHECK (status IN ('sent','failed')),
  message_type      TEXT DEFAULT 'text' CHECK (message_type IN ('text','image','video')),
  attachment_url    TEXT,
  attachment_name   TEXT,
  attachment_size   INTEGER,
  mime_type         TEXT,
  -- Legacy PHP parity (schema/schema.sql): messaging lifecycle columns.
  student_id            INTEGER,
  chat_id               TEXT,
  direction             TEXT,
  sender_user_id        INTEGER,
  sender_role           TEXT,
  file_key              TEXT,
  is_read               INTEGER NOT NULL DEFAULT 0,
  telegram_message_id   TEXT,
  telegram_update_id    TEXT,
  send_error            TEXT,
  created_at            TEXT DEFAULT CURRENT_TIMESTAMP,
  -- Admin unsend-for-everyone (soft-delete; original_message/processed_message retained server-side for audit, never returned once unsent)
  unsent_at             TEXT,
  unsent_by             INTEGER,
  unsend_action         TEXT
);
CREATE INDEX idx_ml_guardian ON message_log(guardian_id);

-- Internal audit for Admin unsend-for-everyone. message_id + conversation_id + admin + timestamp + action. No original message text stored here.
CREATE TABLE IF NOT EXISTS message_unsend_audit (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id      INTEGER NOT NULL,
  conversation_id TEXT,
  admin_id        INTEGER,
  action          TEXT NOT NULL DEFAULT 'unsend_for_everyone',
  created_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_mua_message ON message_unsend_audit(message_id);

-- ---------------------------------------------------------------------------
-- risk_alerts
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS risk_alerts;
CREATE TABLE risk_alerts (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id       INTEGER NOT NULL,
  risk_level       TEXT NOT NULL CHECK (risk_level IN ('LOW','MODERATE','HIGH','INSUFFICIENT_DATA')),
  alert_type       TEXT NOT NULL,
  message          TEXT,
  trigger_reason   TEXT,
  status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','acknowledged','resolved')),
  assigned_to      INTEGER,
  acknowledged_at  TEXT,
  resolved_at      TEXT,
  resolution_notes TEXT,
  created_at       TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at       TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
  FOREIGN KEY (assigned_to) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX idx_ra_student ON risk_alerts(student_id);
CREATE INDEX idx_ra_status ON risk_alerts(status);
CREATE INDEX idx_ra_risk_level ON risk_alerts(risk_level);
CREATE INDEX idx_ra_assigned ON risk_alerts(assigned_to);

-- ---------------------------------------------------------------------------
-- risk_interventions
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS risk_interventions;
CREATE TABLE risk_interventions (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id         INTEGER NOT NULL,
  alert_id           INTEGER,
  risk_level         TEXT NOT NULL CHECK (risk_level IN ('LOW','MODERATE','HIGH','INSUFFICIENT_DATA')),
  reason             TEXT NOT NULL,
  assigned_to        INTEGER,
  status             TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','resolved')),
  intervention_notes TEXT,
  resolution_notes   TEXT,
  created_at         TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at         TEXT DEFAULT CURRENT_TIMESTAMP,
  resolved_at        TEXT,
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
  FOREIGN KEY (alert_id) REFERENCES risk_alerts(id) ON DELETE SET NULL,
  FOREIGN KEY (assigned_to) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX idx_ri_student ON risk_interventions(student_id);
CREATE INDEX idx_ri_status ON risk_interventions(status);
CREATE INDEX idx_ri_assigned ON risk_interventions(assigned_to);
CREATE INDEX idx_ri_alert_id ON risk_interventions(alert_id);

-- ---------------------------------------------------------------------------
-- student_risk_cache
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS student_risk_cache;
CREATE TABLE student_risk_cache (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id           INTEGER NOT NULL UNIQUE,
  risk_level           TEXT NOT NULL DEFAULT 'LOW' CHECK (risk_level IN ('LOW','MODERATE','HIGH','INSUFFICIENT_DATA')),
  trigger_type         TEXT,
  trigger_value        TEXT,
  trigger_reasons      TEXT CHECK (trigger_reasons IS NULL OR json_valid(trigger_reasons)),
  attendance_pct       REAL,
  consecutive_absences INTEGER NOT NULL DEFAULT 0,
  consecutive_lates    INTEGER NOT NULL DEFAULT 0,
  total_absences       INTEGER NOT NULL DEFAULT 0,
  requires_intervention INTEGER NOT NULL DEFAULT 0,
  evaluated_at         TEXT DEFAULT CURRENT_TIMESTAMP,
  created_at           TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at           TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
);
CREATE INDEX idx_src_risk_level ON student_risk_cache(risk_level);
CREATE INDEX idx_src_evaluated_at ON student_risk_cache(evaluated_at);

-- ---------------------------------------------------------------------------
-- sf4_snapshots
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS sf4_snapshots;
CREATE TABLE sf4_snapshots (
  id                       INTEGER PRIMARY KEY AUTOINCREMENT,
  school_year              TEXT NOT NULL,
  month                    INTEGER NOT NULL,
  grade                    TEXT NOT NULL,
  section                  TEXT NOT NULL,
  adviser_user_id          INTEGER,
  registered_m             INTEGER DEFAULT 0,
  registered_f             INTEGER DEFAULT 0,
  attendance_daily_avg     REAL DEFAULT 0.00,
  attendance_percentage    REAL DEFAULT 0.00,
  school_days              INTEGER DEFAULT 0,
  nlpa_previous            INTEGER DEFAULT 0,
  nlpa_month               INTEGER DEFAULT 0,
  transferred_out_previous INTEGER DEFAULT 0,
  transferred_out_month    INTEGER DEFAULT 0,
  transferred_in_previous  INTEGER DEFAULT 0,
  transferred_in_month     INTEGER DEFAULT 0,
  generated_at             TEXT DEFAULT CURRENT_TIMESTAMP,
  generated_by_user_id     INTEGER,
  status                   TEXT DEFAULT 'draft' CHECK (status IN ('draft','final','archived')),
  UNIQUE (school_year, month, grade, section, status),
  FOREIGN KEY (adviser_user_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (generated_by_user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX idx_sf4_school_year ON sf4_snapshots(school_year);
CREATE INDEX idx_sf4_year_month ON sf4_snapshots(school_year, month);
CREATE INDEX idx_sf4_month ON sf4_snapshots(month);
CREATE INDEX idx_sf4_grade ON sf4_snapshots(grade);
CREATE INDEX idx_sf4_section ON sf4_snapshots(section);
CREATE INDEX idx_sf4_status ON sf4_snapshots(status);

-- ---------------------------------------------------------------------------
-- webrtc_* (unused feature tables preserved for parity)
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS webrtc_participants;
CREATE TABLE webrtc_participants (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id           TEXT NOT NULL,
  participant_type  TEXT NOT NULL CHECK (participant_type IN ('teacher','mobile')),
  joined_at         TEXT DEFAULT CURRENT_TIMESTAMP,
  left_at           TEXT,
  last_heartbeat    TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_wp_room_participant ON webrtc_participants(room_id, participant_type);
CREATE INDEX idx_wp_room_active ON webrtc_participants(room_id, left_at);

DROP TABLE IF EXISTS webrtc_sessions;
CREATE TABLE webrtc_sessions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id    TEXT NOT NULL UNIQUE,
  teacher_id INTEGER NOT NULL,
  grade      TEXT,
  section    TEXT,
  status     TEXT DEFAULT 'waiting' CHECK (status IN ('waiting','active','ended')),
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_ws_room_id ON webrtc_sessions(room_id);
CREATE INDEX idx_ws_teacher ON webrtc_sessions(teacher_id);

DROP TABLE IF EXISTS webrtc_signals;
CREATE TABLE webrtc_signals (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id      TEXT NOT NULL,
  sender       TEXT NOT NULL CHECK (sender IN ('teacher','mobile')),
  signal_type  TEXT NOT NULL,
  signal_data  TEXT NOT NULL,
  created_at   TEXT DEFAULT CURRENT_TIMESTAMP,
  delivered_at TEXT
);
CREATE INDEX idx_wsl_room_sender ON webrtc_signals(room_id, sender);
CREATE INDEX idx_wsl_room_delivered ON webrtc_signals(room_id, delivered_at);
CREATE INDEX idx_wsl_created ON webrtc_signals(created_at);

-- ---------------------------------------------------------------------------
-- files  (D1-BLOB fallback store; R2 is the preferred durable store)
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS files;
CREATE TABLE files (
  key          TEXT PRIMARY KEY,
  content_type TEXT NOT NULL,
  size         INTEGER NOT NULL,
  data         BLOB NOT NULL,
  uploaded_by  INTEGER,
  created_at   TEXT DEFAULT CURRENT_TIMESTAMP
);

-- ---------------------------------------------------------------------------
-- handover_state — durable handover operational state (D1-primary).
-- Moved off Workers KV (free tier ~1k writes/day) to D1 (~100k rows written/day).
-- Holds backup artifacts, audit trail, checklist, completion state, approved
-- test data, and reset run state as key -> JSON value. KV is retained only as a
-- migration/rollback fallback. See migrations/20261124_handover_state_d1.sql.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS handover_state (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_handover_state_updated ON handover_state(updated_at);

-- ---------------------------------------------------------------------------
-- session_revocations — durable logout markers (D1-primary, zero-cost).
-- Security state must not depend on the scarce KV write quota. Key is
-- sess:revoked:<uid>:<jti> (per-session) or sess:revoked:<uid> (user-wide epoch).
-- expires_at is epoch-ms (D1 has no TTL); expired rows are ignored on read.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS session_revocations (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_session_revocations_expires ON session_revocations(expires_at);

-- ============================================================================
-- updated_at triggers (replace MySQL "ON UPDATE CURRENT_TIMESTAMP")
-- ============================================================================
CREATE TRIGGER IF NOT EXISTS trg_users_updated_at
  AFTER UPDATE ON users FOR EACH ROW
  WHEN NEW.updated_at = OLD.updated_at
  BEGIN UPDATE users SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id; END;

CREATE TRIGGER IF NOT EXISTS trg_guardians_updated_at
  AFTER UPDATE ON guardians FOR EACH ROW
  WHEN NEW.updated_at = OLD.updated_at
  BEGIN UPDATE guardians SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id; END;

CREATE TRIGGER IF NOT EXISTS trg_students_updated_at
  AFTER UPDATE ON students FOR EACH ROW
  WHEN NEW.updated_at = OLD.updated_at
  BEGIN UPDATE students SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id; END;

CREATE TRIGGER IF NOT EXISTS trg_attendance_updated_at
  AFTER UPDATE ON attendance FOR EACH ROW
  WHEN NEW.updated_at = OLD.updated_at
  BEGIN UPDATE attendance SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id; END;

CREATE TRIGGER IF NOT EXISTS trg_settings_updated_at
  AFTER UPDATE ON settings FOR EACH ROW
  WHEN NEW.updated_at = OLD.updated_at
  BEGIN UPDATE settings SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id; END;

CREATE TRIGGER IF NOT EXISTS trg_approval_requests_reviewed
  AFTER UPDATE ON approval_requests FOR EACH ROW
  WHEN NEW.status <> 'pending' AND OLD.status = 'pending' AND NEW.reviewed_at IS NULL
  BEGIN UPDATE approval_requests SET reviewed_at = CURRENT_TIMESTAMP WHERE id = NEW.id; END;
-- Quota-optimization indexes (2026-11-05): speed up guardian resolution and
-- class-scoped list/count queries without changing result sets.
CREATE INDEX IF NOT EXISTS idx_guardians_phone_name ON guardians(phone_number, full_name);
CREATE INDEX IF NOT EXISTS idx_students_grade_section_status ON students(grade, section, status);
CREATE INDEX IF NOT EXISTS idx_attendance_date_student ON attendance(attendance_date, student_id);
