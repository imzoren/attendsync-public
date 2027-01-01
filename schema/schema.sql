-- ============================================================
-- AttendSync schema snapshot (structure only)
-- Captured: 2026-09-25 16:46:24 (PHP 8.3.33)
-- Server  : 12.3.2-MariaDB-log
-- Source  : attendsync_db on 127.0.0.1 (LOCAL dev database)
--
-- NOT verified against production. Production MariaDB is not
-- reachable from the capture host (TCP 3306 filtered).
--
-- Contains: CREATE TABLE, indexes, constraints, engine, charset.
-- Contains: NO INSERT statements, NO row data, NO credentials,
--            NO settings values, NO PII, NO Telegram tokens.
--
-- 2026-10-17 fix: the original capture exported unnamed foreign keys as
-- CONSTRAINT `1`, `2`, `3` reused across tables. MySQL/MariaDB require foreign
-- key names to be unique per schema, so the file could NOT be re-imported into
-- a fresh database ("ERROR 1826: Duplicate foreign key constraint name '1'").
-- Each numeric name has been replaced with `fk_<table>_<column>`, which is
-- unique and descriptive. No column, index, key or relationship changed.
-- Verified re-importable on MariaDB 12.3.2 (24 tables, 22 foreign keys).
-- ============================================================

-- TABLES (24)
-- abc, approval_requests, attendance, attendance_notification_logs, guardians, import_errors, import_history, learner_status, message_log, notifications, request_logs, risk_alerts, risk_interventions, scan_audit, school_calendar, settings, sf4_snapshots, student_guardians, student_risk_cache, students, users, webrtc_participants, webrtc_sessions, webrtc_signals

-- ROW COUNTS
--   abc                                         0
--   approval_requests                          19
--   attendance                               3087
--   attendance_notification_logs               18
--   guardians                                3230
--   import_errors                              13
--   import_history                              3
--   learner_status                              0
--   message_log                                 7
--   notifications                             152
--   request_logs                               38
--   risk_alerts                                83
--   risk_interventions                          6
--   scan_audit                                 31
--   school_calendar                             2
--   settings                                   56
--   sf4_snapshots                               4
--   student_guardians                        1004
--   student_risk_cache                        994
--   students                                 1004
--   users                                      14
--   webrtc_participants                       190
--   webrtc_sessions                           110
--   webrtc_signals                           1095

-- ============================================================
-- CREATE TABLE (structure only)
-- ============================================================

DROP TABLE IF EXISTS `abc`;
CREATE TABLE `abc` (
  `id` int(11) DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `approval_requests`;
CREATE TABLE `approval_requests` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `request_type` enum('register','edit','drop') NOT NULL,
  `teacher_id` int(11) NOT NULL,
  `student_id` int(11) DEFAULT NULL,
  `is_batch` tinyint(1) DEFAULT 0,
  `batch_id` varchar(50) DEFAULT NULL,
  `student_count` int(11) DEFAULT 1,
  `request_data` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL CHECK (json_valid(`request_data`)),
  `original_data` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL CHECK (json_valid(`original_data`)),
  `status` enum('pending','approved','rejected') DEFAULT 'pending',
  `admin_remarks` text DEFAULT NULL,
  `created_at` datetime DEFAULT current_timestamp(),
  `reviewed_at` datetime DEFAULT NULL,
  `approved_by` int(11) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_teacher` (`teacher_id`),
  KEY `idx_status` (`status`),
  KEY `idx_created` (`created_at`),
  KEY `approved_by` (`approved_by`),
  KEY `idx_batch_id` (`batch_id`),
  KEY `idx_is_batch` (`is_batch`),
  CONSTRAINT `fk_approval_requests_teacher_id` FOREIGN KEY (`teacher_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_approval_requests_approved_by` FOREIGN KEY (`approved_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB AUTO_INCREMENT=216 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `attendance`;
CREATE TABLE `attendance` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `student_id` int(11) NOT NULL,
  `attendance_date` date NOT NULL,
  `session` enum('morning','afternoon') DEFAULT 'morning',
  `morning_status` varchar(20) DEFAULT NULL,
  `afternoon_status` varchar(20) DEFAULT NULL,
  `time_in` time DEFAULT NULL,
  `time_out` time DEFAULT NULL,
  `status` enum('Present','Late','Absent','Excused','Half-Day') NOT NULL DEFAULT 'Present',
  `scanner_source` varchar(50) DEFAULT NULL,
  `remarks` varchar(255) DEFAULT NULL,
  `notes` text DEFAULT NULL,
  `notification_sent` varchar(30) DEFAULT NULL,
  `notification_sent_at` datetime DEFAULT NULL,
  `created_at` datetime DEFAULT current_timestamp(),
  `updated_at` datetime DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  `updated_by` int(11) DEFAULT NULL,
  `excuse_proof_path` varchar(255) DEFAULT NULL,
  `excuse_proof_mime` varchar(100) DEFAULT NULL,
  `excuse_proof_original` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_student_date_session` (`student_id`,`attendance_date`,`session`),
  KEY `idx_student_date` (`student_id`,`attendance_date`),
  KEY `idx_date` (`attendance_date`),
  KEY `idx_session` (`session`),
  KEY `idx_date_session` (`attendance_date`,`session`),
  KEY `idx_time_out` (`time_out`),
  KEY `idx_attendance_notification` (`notification_sent`),
  KEY `idx_attendance_student_date` (`student_id`,`attendance_date`,`session`),
  KEY `idx_attendance_student_date_session` (`student_id`,`attendance_date`,`session`),
  KEY `idx_attendance_date_session` (`attendance_date`,`session`),
  KEY `idx_attendance_status` (`status`),
  KEY `idx_attendance_created_at` (`created_at`),
  KEY `idx_updated_by` (`updated_by`),
  KEY `idx_status_date_session` (`status`,`attendance_date`,`session`),
  KEY `idx_student_date_session` (`student_id`,`attendance_date`,`session`),
  CONSTRAINT `fk_attendance_student_id` FOREIGN KEY (`student_id`) REFERENCES `students` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_attendance_updated_by` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB AUTO_INCREMENT=38121 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `attendance_notification_logs`;
CREATE TABLE `attendance_notification_logs` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `attendance_id` int(11) NOT NULL,
  `student_id` int(11) NOT NULL,
  `attendance_date` date NOT NULL,
  `session` varchar(20) NOT NULL,
  `notification_type` varchar(30) NOT NULL,
  `sent_at` datetime NOT NULL,
  `status` varchar(20) DEFAULT 'sent',
  `resend_count` int(11) DEFAULT 0,
  `error_message` text DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `unique_notification` (`attendance_id`,`notification_type`),
  KEY `idx_attendance` (`attendance_id`),
  KEY `idx_student_date` (`student_id`,`attendance_date`,`session`),
  KEY `idx_type` (`notification_type`),
  KEY `idx_sent_at` (`sent_at`),
  KEY `idx_notification_attendance` (`attendance_id`),
  KEY `idx_notification_student_date` (`student_id`,`attendance_date`,`session`),
  KEY `idx_notification_type_status` (`notification_type`,`status`),
  CONSTRAINT `fk_attendance_notification_logs_attendance_id` FOREIGN KEY (`attendance_id`) REFERENCES `attendance` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_attendance_notification_logs_student_id` FOREIGN KEY (`student_id`) REFERENCES `students` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=14584 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `guardians`;
CREATE TABLE `guardians` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `full_name` varchar(255) NOT NULL,
  `phone_number` varchar(30) DEFAULT NULL,
  `telegram_token` varchar(64) DEFAULT NULL,
  `telegram_chat_id` varchar(64) DEFAULT NULL,
  `telegram_status` varchar(20) NOT NULL DEFAULT 'Pending',
  `linked_at` datetime DEFAULT NULL,
  `qr_path` varchar(255) DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT current_timestamp(),
  `updated_at` datetime NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_guardians_telegram_token` (`telegram_token`),
  UNIQUE KEY `uq_guardians_telegram_chat_id` (`telegram_chat_id`),
  KEY `idx_guardians_phone_number` (`phone_number`),
  KEY `idx_guardians_telegram_status` (`telegram_status`)
) ENGINE=InnoDB AUTO_INCREMENT=16366 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `import_errors`;
CREATE TABLE `import_errors` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `import_session_id` varchar(64) NOT NULL,
  `excel_row` int(11) NOT NULL,
  `raw_data` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL CHECK (json_valid(`raw_data`)),
  `corrected_data` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL CHECK (json_valid(`corrected_data`)),
  `validation_errors` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL CHECK (json_valid(`validation_errors`)),
  `status` enum('pending','fixed','imported') NOT NULL DEFAULT 'pending',
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_session_id` (`import_session_id`),
  KEY `idx_status` (`status`),
  KEY `idx_excel_row` (`excel_row`)
) ENGINE=InnoDB AUTO_INCREMENT=1537 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

DROP TABLE IF EXISTS `import_history`;
CREATE TABLE `import_history` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `import_session_id` varchar(64) NOT NULL,
  `filename` varchar(255) NOT NULL,
  `user_id` int(11) NOT NULL,
  `user_name` varchar(255) NOT NULL,
  `user_role` varchar(50) NOT NULL,
  `total` int(11) NOT NULL DEFAULT 0,
  `imported` int(11) NOT NULL DEFAULT 0,
  `skipped` int(11) NOT NULL DEFAULT 0,
  `failed` int(11) NOT NULL DEFAULT 0,
  `guardians_created` int(11) NOT NULL DEFAULT 0,
  `guardians_reused` int(11) NOT NULL DEFAULT 0,
  `photos_matched` int(11) NOT NULL DEFAULT 0,
  `photos_missing` int(11) NOT NULL DEFAULT 0,
  `photo_errors` int(11) NOT NULL DEFAULT 0,
  `status` enum('Completed','Completed with Warnings','Failed','Processing') NOT NULL DEFAULT 'Completed',
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_user_id` (`user_id`),
  KEY `idx_created_at` (`created_at`),
  KEY `idx_status` (`status`),
  KEY `idx_session` (`import_session_id`),
  CONSTRAINT `fk_import_history_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=36 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `learner_status`;
CREATE TABLE `learner_status` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `student_id` int(11) NOT NULL,
  `school_year` varchar(20) NOT NULL,
  `grade` varchar(10) NOT NULL,
  `section` varchar(10) NOT NULL,
  `status` enum('Active','Transferred Out','Dropped','NLPA') DEFAULT 'Active',
  `reason` varchar(255) DEFAULT NULL,
  `effective_date` date DEFAULT NULL,
  `remarks` text DEFAULT NULL,
  `updated_by` int(11) DEFAULT NULL,
  `updated_at` datetime DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  `created_at` datetime DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `unique_student_year` (`student_id`,`school_year`),
  KEY `idx_student` (`student_id`),
  KEY `idx_school_year` (`school_year`),
  KEY `idx_grade` (`grade`),
  KEY `idx_section` (`section`),
  KEY `idx_status` (`status`),
  KEY `updated_by` (`updated_by`),
  CONSTRAINT `fk_learner_status_student_id` FOREIGN KEY (`student_id`) REFERENCES `students` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_learner_status_updated_by` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB AUTO_INCREMENT=257 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `message_log`;
CREATE TABLE `message_log` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `guardian_id` int(11) NOT NULL,
  `original_message` text DEFAULT NULL,
  `processed_message` text DEFAULT NULL,
  `status` enum('sent','failed') DEFAULT 'sent',
  `message_type` enum('text','image','video') DEFAULT 'text',
  `attachment_url` varchar(255) DEFAULT NULL,
  `attachment_name` varchar(255) DEFAULT NULL,
  `attachment_size` int(11) DEFAULT NULL,
  `mime_type` varchar(100) DEFAULT NULL,
  `created_at` datetime DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_guardian` (`guardian_id`)
) ENGINE=InnoDB AUTO_INCREMENT=9 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `notifications`;
CREATE TABLE `notifications` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `recipient_user_id` int(11) NOT NULL,
  `type` varchar(50) NOT NULL,
  `title` varchar(255) NOT NULL,
  `message` text NOT NULL,
  `reference_type` varchar(50) NOT NULL DEFAULT 'approval_request',
  `reference_id` int(11) DEFAULT NULL,
  `is_read` tinyint(1) NOT NULL DEFAULT 0,
  `created_at` datetime NOT NULL DEFAULT current_timestamp(),
  `read_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_recipient_type_ref` (`recipient_user_id`,`type`,`reference_id`),
  KEY `idx_recipient_read` (`recipient_user_id`,`is_read`),
  KEY `idx_recipient_created` (`recipient_user_id`,`created_at`),
  CONSTRAINT `fk_notifications_recipient_user_id` FOREIGN KEY (`recipient_user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=171 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

DROP TABLE IF EXISTS `request_logs`;
CREATE TABLE `request_logs` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `request_id` int(11) NOT NULL,
  `action` enum('created','reviewed','approved','rejected') NOT NULL,
  `user_id` int(11) NOT NULL,
  `remarks` text DEFAULT NULL,
  `created_at` datetime DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `request_id` (`request_id`),
  KEY `user_id` (`user_id`),
  CONSTRAINT `fk_request_logs_request_id` FOREIGN KEY (`request_id`) REFERENCES `approval_requests` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_request_logs_user_id` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=340 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `risk_alerts`;
CREATE TABLE `risk_alerts` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `student_id` int(11) NOT NULL,
  `risk_level` enum('LOW','MODERATE','HIGH') NOT NULL,
  `alert_type` varchar(50) NOT NULL,
  `message` text DEFAULT NULL,
  `trigger_reason` varchar(255) DEFAULT NULL,
  `status` enum('active','acknowledged','resolved') NOT NULL DEFAULT 'active',
  `assigned_to` int(11) DEFAULT NULL,
  `acknowledged_at` datetime DEFAULT NULL,
  `resolved_at` datetime DEFAULT NULL,
  `resolution_notes` text DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_alert_student` (`student_id`),
  KEY `idx_alert_status` (`status`),
  KEY `idx_alert_risk_level` (`risk_level`),
  KEY `idx_alert_assigned` (`assigned_to`),
  CONSTRAINT `fk_risk_alerts_student_id` FOREIGN KEY (`student_id`) REFERENCES `students` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_risk_alerts_assigned_to` FOREIGN KEY (`assigned_to`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB AUTO_INCREMENT=337 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

DROP TABLE IF EXISTS `risk_interventions`;
CREATE TABLE `risk_interventions` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `student_id` int(11) NOT NULL,
  `alert_id` int(11) DEFAULT NULL,
  `risk_level` enum('LOW','MODERATE','HIGH') NOT NULL,
  `reason` varchar(255) NOT NULL,
  `assigned_to` int(11) DEFAULT NULL,
  `status` enum('open','in_progress','resolved') NOT NULL DEFAULT 'open',
  `intervention_notes` text DEFAULT NULL,
  `resolution_notes` text DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  `resolved_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_intervention_student` (`student_id`),
  KEY `idx_intervention_status` (`status`),
  KEY `idx_intervention_assigned` (`assigned_to`),
  KEY `alert_id` (`alert_id`),
  CONSTRAINT `fk_risk_interventions_student_id` FOREIGN KEY (`student_id`) REFERENCES `students` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_risk_interventions_alert_id` FOREIGN KEY (`alert_id`) REFERENCES `risk_alerts` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_risk_interventions_assigned_to` FOREIGN KEY (`assigned_to`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB AUTO_INCREMENT=39 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

DROP TABLE IF EXISTS `scan_audit`;
CREATE TABLE `scan_audit` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `student_id` int(11) NOT NULL,
  `attendance_id` int(11) DEFAULT NULL,
  `scanned_by_user_id` int(11) DEFAULT NULL,
  `scanner_source` varchar(50) DEFAULT NULL,
  `scanned_at` datetime NOT NULL DEFAULT current_timestamp(),
  `attendance_date` date DEFAULT NULL,
  `session` varchar(20) DEFAULT NULL,
  `status` varchar(50) DEFAULT NULL,
  `result` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_scanned_at` (`scanned_at`),
  KEY `idx_student_date` (`student_id`,`attendance_date`),
  KEY `idx_scanned_by` (`scanned_by_user_id`)
) ENGINE=InnoDB AUTO_INCREMENT=41 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

DROP TABLE IF EXISTS `school_calendar`;
CREATE TABLE `school_calendar` (
  `calendar_date` date NOT NULL,
  `day_type` varchar(20) NOT NULL DEFAULT 'school_day',
  `notes` varchar(255) DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`calendar_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

DROP TABLE IF EXISTS `settings`;
CREATE TABLE `settings` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `setting_key` varchar(100) NOT NULL,
  `setting_value` text DEFAULT NULL,
  `setting_group` varchar(50) DEFAULT 'general',
  `description` varchar(255) DEFAULT NULL,
  `created_at` datetime DEFAULT current_timestamp(),
  `updated_at` datetime DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `setting_key` (`setting_key`),
  KEY `idx_key` (`setting_key`),
  KEY `idx_group` (`setting_group`)
) ENGINE=InnoDB AUTO_INCREMENT=475 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `sf4_snapshots`;
CREATE TABLE `sf4_snapshots` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `school_year` varchar(9) NOT NULL,
  `month` int(11) NOT NULL,
  `grade` varchar(10) NOT NULL,
  `section` varchar(10) NOT NULL,
  `adviser_user_id` int(11) DEFAULT NULL,
  `registered_m` int(11) DEFAULT 0,
  `registered_f` int(11) DEFAULT 0,
  `attendance_daily_avg` decimal(5,2) DEFAULT 0.00,
  `attendance_percentage` decimal(5,2) DEFAULT 0.00,
  `school_days` int(11) DEFAULT 0,
  `nlpa_previous` int(11) DEFAULT 0,
  `nlpa_month` int(11) DEFAULT 0,
  `transferred_out_previous` int(11) DEFAULT 0,
  `transferred_out_month` int(11) DEFAULT 0,
  `transferred_in_previous` int(11) DEFAULT 0,
  `transferred_in_month` int(11) DEFAULT 0,
  `generated_at` datetime DEFAULT current_timestamp(),
  `generated_by_user_id` int(11) DEFAULT NULL,
  `status` enum('draft','final','archived') DEFAULT 'draft',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_snapshot` (`school_year`,`month`,`grade`,`section`,`status`),
  KEY `idx_school_year` (`school_year`),
  KEY `idx_year_month` (`school_year`,`month`),
  KEY `idx_month` (`month`),
  KEY `idx_grade` (`grade`),
  KEY `idx_section` (`section`),
  KEY `idx_adviser` (`adviser_user_id`),
  KEY `idx_generated_by` (`generated_by_user_id`),
  KEY `idx_status` (`status`),
  CONSTRAINT `fk_sf4_snapshots_adviser_user_id` FOREIGN KEY (`adviser_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_sf4_snapshots_generated_by_user_id` FOREIGN KEY (`generated_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB AUTO_INCREMENT=5 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `student_guardians`;
CREATE TABLE `student_guardians` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `student_id` int(11) NOT NULL,
  `guardian_id` int(11) NOT NULL,
  `relationship` varchar(100) NOT NULL DEFAULT 'Guardian',
  `is_primary` tinyint(1) NOT NULL DEFAULT 0,
  `notifications_enabled` tinyint(1) NOT NULL DEFAULT 1,
  `created_at` datetime NOT NULL DEFAULT current_timestamp(),
  `updated_at` datetime NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_student_guardians_student_guardian` (`student_id`,`guardian_id`),
  KEY `idx_student_guardians_student_id` (`student_id`),
  KEY `idx_student_guardians_guardian_id` (`guardian_id`),
  CONSTRAINT `fk_student_guardians_guardian` FOREIGN KEY (`guardian_id`) REFERENCES `guardians` (`id`),
  CONSTRAINT `fk_student_guardians_student` FOREIGN KEY (`student_id`) REFERENCES `students` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=28658 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `student_risk_cache`;
CREATE TABLE `student_risk_cache` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `student_id` int(11) NOT NULL,
  `risk_level` enum('LOW','MODERATE','HIGH') NOT NULL DEFAULT 'LOW',
  `trigger_type` varchar(50) DEFAULT NULL,
  `trigger_value` varchar(50) DEFAULT NULL,
  `trigger_reasons` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL CHECK (json_valid(`trigger_reasons`)),
  `attendance_pct` decimal(5,2) DEFAULT NULL,
  `consecutive_absences` int(11) NOT NULL DEFAULT 0,
  `consecutive_lates` int(11) NOT NULL DEFAULT 0,
  `total_absences` int(11) NOT NULL DEFAULT 0,
  `requires_intervention` tinyint(1) NOT NULL DEFAULT 0,
  `evaluated_at` timestamp NULL DEFAULT current_timestamp(),
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_student_risk` (`student_id`),
  KEY `idx_risk_level` (`risk_level`),
  KEY `idx_evaluated_at` (`evaluated_at`),
  CONSTRAINT `fk_student_risk_cache_student_id` FOREIGN KEY (`student_id`) REFERENCES `students` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=11660 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

DROP TABLE IF EXISTS `students`;
CREATE TABLE `students` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `student_id` varchar(20) NOT NULL,
  `school_id` varchar(50) NOT NULL,
  `first_name` varchar(100) NOT NULL,
  `middle_name` varchar(100) DEFAULT NULL,
  `last_name` varchar(100) NOT NULL,
  `gender` enum('Male','Female','Other') NOT NULL,
  `other_gender` varchar(50) DEFAULT NULL,
  `birthdate` date DEFAULT NULL,
  `grade` varchar(20) NOT NULL,
  `section` varchar(50) NOT NULL,
  `address` text DEFAULT NULL,
  `father_name` varchar(150) DEFAULT NULL,
  `mother_name` varchar(150) DEFAULT NULL,
  `guardian_name` varchar(150) NOT NULL,
  `guardian_relationship` varchar(50) NOT NULL,
  `guardian_contact` varchar(20) NOT NULL,
  `telegram_chat_id` varchar(50) DEFAULT NULL,
  `telegram_token` varchar(64) DEFAULT NULL,
  `telegram_status` enum('Pending','Linked') DEFAULT 'Pending',
  `linked_at` datetime DEFAULT NULL,
  `qr_code` varchar(100) NOT NULL,
  `photo` varchar(255) DEFAULT NULL,
  `status` enum('Active','Inactive') DEFAULT 'Active',
  `enrollment_type` enum('new','transfer') NOT NULL DEFAULT 'new',
  `remarks` text DEFAULT NULL,
  `notes` text DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `student_id` (`student_id`),
  UNIQUE KEY `school_id` (`school_id`),
  UNIQUE KEY `qr_code` (`qr_code`),
  KEY `idx_students_grade_section` (`grade`,`section`),
  KEY `idx_students_status` (`status`)
) ENGINE=InnoDB AUTO_INCREMENT=37069 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `users`;
CREATE TABLE `users` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `username` varchar(50) NOT NULL,
  `first_name` varchar(100) DEFAULT NULL,
  `middle_name` varchar(100) DEFAULT NULL,
  `last_name` varchar(100) DEFAULT NULL,
  `suffix` varchar(20) DEFAULT NULL,
  `password` varchar(255) NOT NULL,
  `role` enum('Administrator','Teacher','Guard') NOT NULL DEFAULT 'Teacher',
  `grade` varchar(10) DEFAULT NULL,
  `section` varchar(20) DEFAULT NULL,
  `last_login` datetime DEFAULT NULL,
  `created_at` datetime DEFAULT current_timestamp(),
  `updated_at` datetime DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `username` (`username`),
  KEY `idx_role` (`role`),
  KEY `idx_grade_section` (`grade`,`section`)
) ENGINE=InnoDB AUTO_INCREMENT=107 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `webrtc_participants`;
CREATE TABLE `webrtc_participants` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `room_id` varchar(50) NOT NULL,
  `participant_type` enum('teacher','mobile') NOT NULL,
  `joined_at` datetime DEFAULT current_timestamp(),
  `left_at` datetime DEFAULT NULL,
  `last_heartbeat` datetime DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_room_participant` (`room_id`,`participant_type`),
  KEY `idx_room_active` (`room_id`,`left_at`)
) ENGINE=InnoDB AUTO_INCREMENT=191 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `webrtc_sessions`;
CREATE TABLE `webrtc_sessions` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `room_id` varchar(50) NOT NULL,
  `teacher_id` int(11) NOT NULL,
  `grade` varchar(10) DEFAULT NULL,
  `section` varchar(10) DEFAULT NULL,
  `status` enum('waiting','active','ended') DEFAULT 'waiting',
  `created_at` datetime DEFAULT current_timestamp(),
  `updated_at` datetime DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `room_id` (`room_id`),
  KEY `idx_room_id` (`room_id`),
  KEY `idx_teacher` (`teacher_id`)
) ENGINE=InnoDB AUTO_INCREMENT=111 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `webrtc_signals`;
CREATE TABLE `webrtc_signals` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `room_id` varchar(50) NOT NULL,
  `sender` enum('teacher','mobile') NOT NULL,
  `signal_type` varchar(30) NOT NULL,
  `signal_data` longtext NOT NULL,
  `created_at` datetime DEFAULT current_timestamp(),
  `delivered_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_room_sender` (`room_id`,`sender`),
  KEY `idx_room_delivered` (`room_id`,`delivered_at`),
  KEY `idx_created` (`created_at`)
) ENGINE=InnoDB AUTO_INCREMENT=1096 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================
-- INDEX / CONSTRAINT DETAIL
-- ============================================================

-- abc
--   (no indexes)

-- approval_requests
--   PRIMARY                      UNIQUE BTREE    (id (1))
--   idx_teacher                  index  BTREE    (teacher_id (1))
--   idx_status                   index  BTREE    (status (1))
--   idx_created                  index  BTREE    (created_at (1))
--   approved_by                  index  BTREE    (approved_by (1))
--   idx_batch_id                 index  BTREE    (batch_id (1))
--   idx_is_batch                 index  BTREE    (is_batch (1))
--   FK  1: (`teacher_id`) -> `users`
--   FK  2: (`approved_by`) -> `users`

-- attendance   [FOCUS TABLE]
--   PRIMARY                      UNIQUE BTREE    (id (1))
--   uq_student_date_session      UNIQUE BTREE    (student_id (1), attendance_date (2), session (3))
--   idx_student_date             index  BTREE    (student_id (1), attendance_date (2))
--   idx_date                     index  BTREE    (attendance_date (1))
--   idx_session                  index  BTREE    (session (1))
--   idx_date_session             index  BTREE    (attendance_date (1), session (2))
--   idx_time_out                 index  BTREE    (time_out (1))
--   idx_attendance_notification  index  BTREE    (notification_sent (1))
--   idx_attendance_student_date  index  BTREE    (student_id (1), attendance_date (2), session (3))
--   idx_attendance_student_date_session index  BTREE    (student_id (1), attendance_date (2), session (3))
--   idx_attendance_date_session  index  BTREE    (attendance_date (1), session (2))
--   idx_attendance_status        index  BTREE    (status (1))
--   idx_attendance_created_at    index  BTREE    (created_at (1))
--   idx_updated_by               index  BTREE    (updated_by (1))
--   idx_status_date_session      index  BTREE    (status (1), attendance_date (2), session (3))
--   idx_student_date_session     index  BTREE    (student_id (1), attendance_date (2), session (3))
--   FK  1: (`student_id`) -> `students`
--   FK  fk_attendance_updated_by: (`updated_by`) -> `users`

-- attendance_notification_logs   [FOCUS TABLE]
--   PRIMARY                      UNIQUE BTREE    (id (1))
--   unique_notification          UNIQUE BTREE    (attendance_id (1), notification_type (2))
--   idx_attendance               index  BTREE    (attendance_id (1))
--   idx_student_date             index  BTREE    (student_id (1), attendance_date (2), session (3))
--   idx_type                     index  BTREE    (notification_type (1))
--   idx_sent_at                  index  BTREE    (sent_at (1))
--   idx_notification_attendance  index  BTREE    (attendance_id (1))
--   idx_notification_student_date index  BTREE    (student_id (1), attendance_date (2), session (3))
--   idx_notification_type_status index  BTREE    (notification_type (1), status (2))
--   FK  1: (`attendance_id`) -> `attendance`
--   FK  2: (`student_id`) -> `students`

-- guardians   [FOCUS TABLE]
--   PRIMARY                      UNIQUE BTREE    (id (1))
--   uq_guardians_telegram_token  UNIQUE BTREE    (telegram_token (1))
--   uq_guardians_telegram_chat_id UNIQUE BTREE    (telegram_chat_id (1))
--   idx_guardians_phone_number   index  BTREE    (phone_number (1))
--   idx_guardians_telegram_status index  BTREE    (telegram_status (1))

-- import_errors
--   PRIMARY                      UNIQUE BTREE    (id (1))
--   idx_session_id               index  BTREE    (import_session_id (1))
--   idx_status                   index  BTREE    (status (1))
--   idx_excel_row                index  BTREE    (excel_row (1))

-- import_history
--   PRIMARY                      UNIQUE BTREE    (id (1))
--   idx_user_id                  index  BTREE    (user_id (1))
--   idx_created_at               index  BTREE    (created_at (1))
--   idx_status                   index  BTREE    (status (1))
--   idx_session                  index  BTREE    (import_session_id (1))
--   FK  fk_import_history_user: (`user_id`) -> `users`

-- learner_status
--   PRIMARY                      UNIQUE BTREE    (id (1))
--   unique_student_year          UNIQUE BTREE    (student_id (1), school_year (2))
--   idx_student                  index  BTREE    (student_id (1))
--   idx_school_year              index  BTREE    (school_year (1))
--   idx_grade                    index  BTREE    (grade (1))
--   idx_section                  index  BTREE    (section (1))
--   idx_status                   index  BTREE    (status (1))
--   updated_by                   index  BTREE    (updated_by (1))
--   FK  1: (`student_id`) -> `students`
--   FK  2: (`updated_by`) -> `users`

-- message_log
--   PRIMARY                      UNIQUE BTREE    (id (1))
--   idx_guardian                 index  BTREE    (guardian_id (1))

-- notifications
--   PRIMARY                      UNIQUE BTREE    (id (1))
--   uq_recipient_type_ref        UNIQUE BTREE    (recipient_user_id (1), type (2), reference_id (3))
--   idx_recipient_read           index  BTREE    (recipient_user_id (1), is_read (2))
--   idx_recipient_created        index  BTREE    (recipient_user_id (1), created_at (2))
--   FK  1: (`recipient_user_id`) -> `users`

-- request_logs
--   PRIMARY                      UNIQUE BTREE    (id (1))
--   request_id                   index  BTREE    (request_id (1))
--   user_id                      index  BTREE    (user_id (1))
--   FK  1: (`request_id`) -> `approval_requests`
--   FK  2: (`user_id`) -> `users`

-- risk_alerts   [FOCUS TABLE]
--   PRIMARY                      UNIQUE BTREE    (id (1))
--   idx_alert_student            index  BTREE    (student_id (1))
--   idx_alert_status             index  BTREE    (status (1))
--   idx_alert_risk_level         index  BTREE    (risk_level (1))
--   idx_alert_assigned           index  BTREE    (assigned_to (1))
--   FK  1: (`student_id`) -> `students`
--   FK  2: (`assigned_to`) -> `users`

-- risk_interventions   [FOCUS TABLE]
--   PRIMARY                      UNIQUE BTREE    (id (1))
--   idx_intervention_student     index  BTREE    (student_id (1))
--   idx_intervention_status      index  BTREE    (status (1))
--   idx_intervention_assigned    index  BTREE    (assigned_to (1))
--   alert_id                     index  BTREE    (alert_id (1))
--   FK  1: (`student_id`) -> `students`
--   FK  2: (`alert_id`) -> `risk_alerts`
--   FK  3: (`assigned_to`) -> `users`

-- scan_audit
--   PRIMARY                      UNIQUE BTREE    (id (1))
--   idx_scanned_at               index  BTREE    (scanned_at (1))
--   idx_student_date             index  BTREE    (student_id (1), attendance_date (2))
--   idx_scanned_by               index  BTREE    (scanned_by_user_id (1))

-- school_calendar
--   PRIMARY                      UNIQUE BTREE    (calendar_date (1))

-- settings   [FOCUS TABLE]
--   PRIMARY                      UNIQUE BTREE    (id (1))
--   setting_key                  UNIQUE BTREE    (setting_key (1))
--   idx_key                      index  BTREE    (setting_key (1))
--   idx_group                    index  BTREE    (setting_group (1))

-- sf4_snapshots
--   PRIMARY                      UNIQUE BTREE    (id (1))
--   uk_snapshot                  UNIQUE BTREE    (school_year (1), month (2), grade (3), section (4), status (5))
--   idx_school_year              index  BTREE    (school_year (1))
--   idx_year_month               index  BTREE    (school_year (1), month (2))
--   idx_month                    index  BTREE    (month (1))
--   idx_grade                    index  BTREE    (grade (1))
--   idx_section                  index  BTREE    (section (1))
--   idx_adviser                  index  BTREE    (adviser_user_id (1))
--   idx_generated_by             index  BTREE    (generated_by_user_id (1))
--   idx_status                   index  BTREE    (status (1))
--   FK  1: (`adviser_user_id`) -> `users`
--   FK  2: (`generated_by_user_id`) -> `users`

-- student_guardians   [FOCUS TABLE]
--   PRIMARY                      UNIQUE BTREE    (id (1))
--   uq_student_guardians_student_guardian UNIQUE BTREE    (student_id (1), guardian_id (2))
--   idx_student_guardians_student_id index  BTREE    (student_id (1))
--   idx_student_guardians_guardian_id index  BTREE    (guardian_id (1))
--   FK  fk_student_guardians_guardian: (`guardian_id`) -> `guardians`
--   FK  fk_student_guardians_student: (`student_id`) -> `students`

-- student_risk_cache   [FOCUS TABLE]
--   PRIMARY                      UNIQUE BTREE    (id (1))
--   uq_student_risk              UNIQUE BTREE    (student_id (1))
--   idx_risk_level               index  BTREE    (risk_level (1))
--   idx_evaluated_at             index  BTREE    (evaluated_at (1))
--   FK  1: (`student_id`) -> `students`

-- students   [FOCUS TABLE]
--   PRIMARY                      UNIQUE BTREE    (id (1))
--   student_id                   UNIQUE BTREE    (student_id (1))
--   school_id                    UNIQUE BTREE    (school_id (1))
--   qr_code                      UNIQUE BTREE    (qr_code (1))
--   idx_students_grade_section   index  BTREE    (grade (1), section (2))
--   idx_students_status          index  BTREE    (status (1))

-- users
--   PRIMARY                      UNIQUE BTREE    (id (1))
--   username                     UNIQUE BTREE    (username (1))
--   idx_role                     index  BTREE    (role (1))
--   idx_grade_section            index  BTREE    (grade (1), section (2))

-- webrtc_participants
--   PRIMARY                      UNIQUE BTREE    (id (1))
--   idx_room_participant         index  BTREE    (room_id (1), participant_type (2))
--   idx_room_active              index  BTREE    (room_id (1), left_at (2))

-- webrtc_sessions
--   PRIMARY                      UNIQUE BTREE    (id (1))
--   room_id                      UNIQUE BTREE    (room_id (1))
--   idx_room_id                  index  BTREE    (room_id (1))
--   idx_teacher                  index  BTREE    (teacher_id (1))

-- webrtc_signals
--   PRIMARY                      UNIQUE BTREE    (id (1))
--   idx_room_sender              index  BTREE    (room_id (1), sender (2))
--   idx_room_delivered           index  BTREE    (room_id (1), delivered_at (2))
--   idx_created                  index  BTREE    (created_at (1))

-- ============================================================
-- BLUEPRINT CRITICAL-ASSUMPTION VERDICTS
-- ============================================================

-- attendance: UNIQUE (student_id, attendance_date, session)  [dup-row guard] YES  (uq_student_date_session)
-- settings: UNIQUE (setting_key)  [watermark upsert]             YES  (setting_key)
-- student_risk_cache: UNIQUE (student_id)  [risk upsert + row lock] YES  (uq_student_risk)
-- guardians: index leading telegram_token  [token lookup]        YES  (uq_guardians_telegram_token, UNIQUE)
-- attendance_notification_logs: ANY index on attendance_id       YES  (idx_attendance, index)
-- attendance_notification_logs: ANY unique index at all          YES (PRIMARY)
-- student_guardians: index leading student_id                    YES  (idx_student_guardians_student_id, index)
-- student_guardians: index leading guardian_id                   YES  (idx_student_guardians_guardian_id, index)

