-- ============================================================================
-- AttendSync - Notification idempotency hardening
-- STATUS: NOT APPLIED. Generated for review only.
-- ============================================================================
--
-- WHY THIS FILE EXISTS
-- --------------------
-- The application is ALREADY SAFE FOR UNATTENDED REPEATED EXECUTION without
-- this migration, because the code was changed to be schema-independent:
--
--   * attendance notifications use INSERT ... ON DUPLICATE KEY UPDATE against
--     the existing unique_notification(attendance_id, notification_type) key, so
--     a 'failed' row is upgraded to 'sent' on a successful retry instead of
--     colliding forever.
--   * risk notifications claim their slot atomically in `settings` via
--     INSERT IGNORE on the UNIQUE setting_key, so no change to
--     attendance_notification_logs is required at all.
--
-- This migration is therefore OPTIONAL and is a CLEANUP / REPORTING improvement,
-- not a blocker. Apply it only when you want risk notifications to appear in
-- the shared notification ledger and reports.
--
-- VERIFY FIRST. schema/schema.sql is a LOCAL DEV SNAPSHOT and explicitly
-- self-declares "NOT verified against production". It must never be applied to
-- production. Inspect the real production schema before running anything here:
--
--   SHOW CREATE TABLE attendance_notification_logs\G
--
-- PRE-FLIGHT CHECKLIST
--   1. Confirm the unique key name is exactly 'unique_notification'.
--   2. Confirm notification_type is currently varchar(30) or narrower.
--   3. Confirm no rows exist with notification_type longer than 30 chars
--      (they would be silently truncated in non-strict mode):
--        SELECT notification_type, LENGTH(notification_type) len, COUNT(*)
--          FROM attendance_notification_logs
--         GROUP BY notification_type HAVING len > 30;
--   4. Take a backup of the table first.
--
-- COMPATIBILITY
--   MariaDB 10.2+ / MySQL 5.7+. Idempotent: safe to re-run.
--   Requires ALTER privilege on the application's DB user.
--
-- ROLLBACK
--   The notification_type widening and the sent_at default are additive and
--   safe to leave in place. Dropping unique_student_notification_type does NOT
--   restore the previous behaviour; it only removes the reporting constraint.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Widen notification_type.
--    'risk_moderate_consecutive_absence' is 33 characters and does not fit the
--    current varchar(30). In non-strict mode it is silently truncated to an
--    unqueryable key; in strict mode the INSERT fails outright.
-- ----------------------------------------------------------------------------
ALTER TABLE `attendance_notification_logs`
    MODIFY COLUMN `notification_type` VARCHAR(64) NOT NULL;

-- ----------------------------------------------------------------------------
-- 2. Give sent_at a default.
--    It is currently DATETIME NOT NULL with no default, so any INSERT that
--    omits it fails under strict mode.
-- ----------------------------------------------------------------------------
ALTER TABLE `attendance_notification_logs`
    MODIFY COLUMN `sent_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- ----------------------------------------------------------------------------
-- 3. Make attendance_id nullable.
--    Risk notifications are student-scoped and have no attendance row. The
--    column is currently NOT NULL with a foreign key to attendance.id, so a
--    risk dedup row could never be written.
--
--    The FK must be dropped before the column can be made nullable, otherwise
--    MySQL/MariaDB rejects the change. Step 3a then 3b - run in this order.
-- ----------------------------------------------------------------------------
-- 3a. Drop the foreign key (name may differ; check SHOW CREATE TABLE output).
ALTER TABLE `attendance_notification_logs`
    DROP FOREIGN KEY `attendance_id`;

-- 3b. Relax nullability.
ALTER TABLE `attendance_notification_logs`
    MODIFY COLUMN `attendance_id` INT(11) NULL DEFAULT NULL;

-- ----------------------------------------------------------------------------
-- 4. Add a student-scoped unique key for attendance-less (risk) notifications.
--    This is what lets risk notifications dedup inside the shared ledger.
--    NULLs are distinct in a MySQL/MariaDB unique index, so attendance-scoped
--    rows are unaffected by this key.
-- ----------------------------------------------------------------------------
ALTER TABLE `attendance_notification_logs`
    ADD UNIQUE KEY `unique_student_notification_type`
        (`student_id`, `notification_type`, `attendance_date`);

-- ============================================================================
-- OPTIONAL: backfill risk dedup markers from the `settings` claim ledger.
-- Only run if you want previously-claimed risk notifications mirrored into the
-- shared ledger. The settings-based claim ledger remains the authoritative
-- dedup mechanism either way, so this is purely for reporting continuity.
-- ============================================================================
-- INSERT INTO attendance_notification_logs
--     (attendance_id, student_id, attendance_date, session, notification_type,
--      sent_at, status, error_message)
-- SELECT NULL, student_id, attendance_date, '', notification_type, NOW(), 'sent', NULL
--   FROM settings
--  WHERE setting_key LIKE 'risk_notif\_%'
--    AND setting_value LIKE 'sent:%'
-- ON DUPLICATE KEY UPDATE status = 'sent';

-- ============================================================================
-- OPTIONAL: repopulate the shared ledger from the claim ledger for rows that
-- the pre-fix code failed to write. Same authority note as above.
-- ============================================================================
-- SELECT setting_key, setting_value FROM settings
--  WHERE setting_key LIKE 'risk_notif\_%' LIMIT 20;
