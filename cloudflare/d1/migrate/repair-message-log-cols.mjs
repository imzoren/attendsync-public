// One-off/idempotent repair for the message_log schema parity gap.
// Usage (staging):
//   node cloudflare/d1/migrate/repair-message-log-cols.mjs attendsync-staging --remote
// Usage (local dev DB):
//   node cloudflare/d1/migrate/repair-message-log-cols.mjs my-db
// Alters only columns that are missing; safe to re-run.
import { execSync } from 'node:child_process';

const [db, mode] = process.argv.slice(2);
if (!db) { console.error('usage: node repair-message-log-cols.mjs <db> [--remote]'); process.exit(1); }

function d1(sql) {
  const out = execSync(`npx --yes wrangler@4 d1 execute ${db} ${mode === '--remote' ? '--remote' : ''} --json --command ${JSON.stringify(sql)}`, {
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, cwd: 'Z:\\laragon\\www\\AttendSync\\cloudflare\\api-worker',
  });
  const parsed = JSON.parse(out);
  return (Array.isArray(parsed) ? parsed[0]?.results : null) || [];
}

const before = d1("SELECT name FROM pragma_table_info('message_log')").map((r) => r.name);
const wanted = {
  student_id: 'INTEGER',
  chat_id: 'TEXT',
  direction: 'TEXT',
  sender_user_id: 'INTEGER',
  sender_role: 'TEXT',
  file_key: 'TEXT',
  is_read: 'INTEGER NOT NULL DEFAULT 0',
  telegram_message_id: 'TEXT',
  telegram_update_id: 'TEXT',
  send_error: 'TEXT',
};
for (const [col, def] of Object.entries(wanted)) {
  if (!before.includes(col)) {
    d1(`ALTER TABLE message_log ADD COLUMN ${col} ${def}`);
    console.log(`added column ${col} to message_log (${db})`);
  }
}
const after = d1("SELECT name FROM pragma_table_info('message_log')").map((r) => r.name);
console.log(`columns after: ${after.length}; missing now: ${JSON.stringify(Object.keys(wanted).filter((c) => !after.includes(c)))}`);
