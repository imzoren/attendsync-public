-- ============================================================================
-- AttendSync - one-time guardian notification link repair
-- Date: 2026-12-20
--
-- WHY
--   Guardian links imported by the Cloudflare Worker were created with
--   student_guardians.notifications_enabled = 0, and the Telegram /start flow
--   never turned them back on. A guardian could complete the guardian QR
--   linking flow and still be treated as opted out forever.
--
--   The code fix makes /start enable the guardian's links from now on
--   (linkGuardian in the Worker, linkGuardianToTelegram in the legacy PHP).
--   This migration repairs guardians that are ALREADY linked and therefore
--   may never send /start again.
--
-- SCOPE
--   ONLY guardians that already have a Telegram chat id. Unlinked guardians
--   are deliberately untouched: their links are enabled when they complete
--   the guardian QR /start flow.
--
-- SAFETY
--   Idempotent (the WHERE clause matches nothing after the first run).
--   Touches no student record, attendance row, guardian link identity,
--   chat id or message template.
--
-- RUN (after a verified D1 backup, owner-approved):
--   npx wrangler d1 execute attendsync-db --remote \
--     --file=cloudflare/d1/migrations/20261220_guardian_notification_link_repair.sql
-- ============================================================================

UPDATE student_guardians
   SET notifications_enabled = 1,
       updated_at = CURRENT_TIMESTAMP
 WHERE notifications_enabled = 0
   AND guardian_id IN (
     SELECT id FROM guardians
      WHERE telegram_chat_id IS NOT NULL
        AND TRIM(telegram_chat_id) <> ''
   );
