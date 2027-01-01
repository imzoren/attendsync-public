-- =====================================================================
-- 20261215_message_unsend_audit_rename.sql  (stabilization, Phase F)
-- =====================================================================
-- Production D1 contains `message_unsent_audit`; the Worker code
-- (src/handlers/messages.js) and cloudflare/d1/schema.sql both use the
-- canonical name `message_unsend_audit`. The unsend audit INSERT is
-- best-effort, so on production it has been silently failing (audit rows
-- lost; unsend itself unaffected). Columns are identical in both tables.
--
-- This migration renames the production table to the canonical name.
-- APPLY PER DATABASE, CHECKING FIRST WHICH NAME EXISTS:
--   SELECT name FROM sqlite_master WHERE type='table'
--     AND name LIKE 'message_uns%';
--   * If only `message_unsent_audit` exists  -> run the RENAME below.
--   * If `message_unsend_audit` exists       -> already canonical (staging);
--     do NOT run the rename (it would error); nothing else needed.
--   * If neither exists                      -> run only the CREATE below.
-- Idempotent in effect: after running, `message_unsend_audit` exists with
-- the prod columns (+ any rows preserved by the rename).
-- =====================================================================

ALTER TABLE message_unsent_audit RENAME TO message_unsend_audit;

CREATE TABLE IF NOT EXISTS message_unsend_audit (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id      INTEGER NOT NULL,
  conversation_id TEXT,
  admin_id        INTEGER,
  action          TEXT NOT NULL DEFAULT 'unsend_for_everyone',
  created_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
