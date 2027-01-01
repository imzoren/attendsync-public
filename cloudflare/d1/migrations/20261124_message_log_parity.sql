-- 2026-11-24: message_log parity repair.
-- The Worker code (src/handlers/messages.js) selects/inserts messaging
-- lifecycle columns (direction, is_read, student_id, chat_id, sender_user_id,
-- sender_role, file_key, telegram_message_id, telegram_update_id, send_error)
-- that were missing from the converted D1 schema. Canonical definition is in
-- cloudflare/d1/schema.sql message_log. Idempotency: SQLite has no
-- ADD COLUMN IF NOT EXISTS, so run via cloudflare/d1/migrate/repair-message-log-cols.mjs
-- or a hand-run script that first checks pragma_table_info('message_log').
--
-- Apply with:
--   node cloudflare/d1/migrate/repair-message-log-cols.mjs attendsync-staging
--   node cloudflare/d1/migrate/repair-message-log-cols.mjs attendsync (after approval)
ALTER TABLE message_log ADD COLUMN student_id INTEGER;
ALTER TABLE message_log ADD COLUMN chat_id TEXT;
ALTER TABLE message_log ADD COLUMN direction TEXT;
ALTER TABLE message_log ADD COLUMN sender_user_id INTEGER;
ALTER TABLE message_log ADD COLUMN sender_role TEXT;
ALTER TABLE message_log ADD COLUMN file_key TEXT;
ALTER TABLE message_log ADD COLUMN is_read INTEGER NOT NULL DEFAULT 0;
ALTER TABLE message_log ADD COLUMN telegram_message_id TEXT;
ALTER TABLE message_log ADD COLUMN telegram_update_id TEXT;
ALTER TABLE message_log ADD COLUMN send_error TEXT;
