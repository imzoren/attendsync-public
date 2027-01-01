/**
 * Regression ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÂ¢Ã¢â€šÂ¬Ã‚Â Admin Unsend-for-Everyone on message_log (soft-delete, idempotent,
 * Admin-only, conversation + sender ownership, original hidden, audit, invalid ids).
 * Real node:sqlite; message_log + message_unsend_audit; message_log.status CHECK preserved.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { messageUnsend, messagesThread, UNSENT_MESSAGE_TEXT } from '../src/handlers/messages.js';

const ML = `CREATE TABLE message_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, guardian_id INTEGER, original_message TEXT, processed_message TEXT,
  status TEXT DEFAULT 'sent' CHECK (status IN ('sent','failed')), message_type TEXT DEFAULT 'text',
  attachment_url TEXT, attachment_name TEXT, attachment_size INTEGER, mime_type TEXT, student_id INTEGER,
  chat_id TEXT, direction TEXT, sender_user_id INTEGER, sender_role TEXT, file_key TEXT,
  is_read INTEGER NOT NULL DEFAULT 0, telegram_message_id TEXT, telegram_update_id TEXT, send_error TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP, unsent_at TEXT, unsent_by INTEGER, unsend_action TEXT)`;
const AUD = `CREATE TABLE message_unsend_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, message_id INTEGER NOT NULL,
  conversation_id TEXT, admin_id INTEGER, action TEXT NOT NULL DEFAULT 'unsend_for_everyone', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`;

function dbAdapter(db) {
  return { prepare(sql) {
    const stmt = db.prepare(sql);
    const exec = (args, mode) => {
      const s = stmt;
      if (mode === 'first') { try { return s.get(...args) ?? null; } catch { return null; } }
      if (mode === 'all') { try { return { results: s.all(...args) }; } catch { return { results: [] }; } }
      const r = s.run(...args); return { meta: { changes: r.changes, last_row_id: Number(r.lastInsertRowid) } };
    };
    return {
      bind(...args) { return { async first() { return exec(args, 'first'); }, async all() { return exec(args, 'all'); }, async run() { return exec(args, 'run'); } }; },
      async first() { return exec([], 'first'); }, async all() { return exec([], 'all'); }, async run() { return exec([], 'run'); },
    };
  } };
}
function mkDb() {
  const db = new DatabaseSync(':memory:'); db.exec(ML); db.exec(AUD); db.exec('CREATE TABLE student_guardians (id INTEGER PRIMARY KEY, guardian_id INTEGER, student_id INTEGER, is_primary INTEGER DEFAULT 0, relationship TEXT)');
  return db;
}
function ins(db, { guardian = 1, conv = 1, text = 'hello', role = 'Administrator', dir = 'out', sender = 99, chat = null, student = null } = {}) {
  const r = db.prepare(`INSERT INTO message_log (guardian_id, original_message, processed_message, status, direction, sender_user_id, sender_role, chat_id, student_id, message_type)
    VALUES (?,?,?, 'sent', ?, ?, ?, ?, ?, 'text')`).run(guardian, text, text, dir, sender, role, chat, student);
  return Number(r.lastInsertRowid);
}

test('Admin unsends one message; original hidden; unsent notice; other messages/conversations unchanged; audit; idempotent; status CHECK intact', async () => {
  const db = mkDb();
  const id1 = ins(db, { guardian: 1, text: 'secret one', sender: 7 });
  const id2 = ins(db, { guardian: 1, text: 'keep me', sender: 7 });
  const id3 = ins(db, { guardian: 2, text: 'other conversation', sender: 7 });
  const env = { DB: dbAdapter(db), APP_KV: null };
  const session = { role: 'Administrator', uid: 7 };

  const res = await messageUnsend(env, session, { body: { message_id: id1, conversation_id: 1 } });
  assert.equal(res.status, 200, JSON.stringify(res));
  const data = (await res.json()).data;
  assert.equal(data.message_id, id1); assert.equal(data.unsend_action, 'unsend_for_everyone'); assert.equal(data.text, UNSENT_MESSAGE_TEXT); assert.equal(data.already_unsent, false);

  const row = db.prepare('SELECT original_message, processed_message, unsent_at, unsent_by, unsend_action, status FROM message_log WHERE id=?').get(id1);
  assert.ok(row.unsent_at, 'unsent_at set'); assert.equal(row.unsent_by, 7); assert.equal(row.unsend_action, 'unsend_for_everyone');
  assert.equal(row.original_message, 'secret one', 'original retained server-side for audit');
  assert.equal(row.status, 'sent', 'message_log.status CHECK unaffected (no unsent status inserted)');

  // other message + other conversation untouched
  assert.equal(db.prepare('SELECT original_message FROM message_log WHERE id=?').get(id2).original_message, 'keep me');
  assert.equal(db.prepare('SELECT unsent_at FROM message_log WHERE id=?').get(id2).unsent_at, null);
  assert.equal(db.prepare('SELECT original_message FROM message_log WHERE id=?').get(id3).original_message, 'other conversation');
  assert.equal(db.prepare('SELECT unsent_at FROM message_log WHERE id=?').get(id3).unsent_at, null);

  // audit record
  const aud = db.prepare('SELECT * FROM message_unsend_audit').all();
  assert.equal(aud.length, 1); assert.equal(aud[0].message_id, id1); assert.equal(aud[0].conversation_id, '1'); assert.equal(aud[0].admin_id, 7); assert.equal(aud[0].action, 'unsend_for_everyone');

  // messagesThread (both participants see same): original hidden, unsent, notice, no original text exposed
  const thread = await messagesThread(env, session, { url: new URL('http://x/?guardian_id=1'), params: {} });
  const msgs = (await thread.json()).data.messages;
  const u = msgs.find(m => m.id === id1); const k = msgs.find(m => m.id === id2);
  assert.ok(u.unsent); assert.equal(u.body, UNSENT_MESSAGE_TEXT); assert.equal(u.text, UNSENT_MESSAGE_TEXT); assert.equal(u.message, UNSENT_MESSAGE_TEXT);
  assert.equal(u.original_message, null); assert.equal(u.processed_message, null); assert.equal(u.attachment_url, null);
  assert.ok(!JSON.stringify(u).includes('secret one'), 'original text not exposed after unsend');
  assert.ok(!k.unsent); assert.equal(k.body, 'keep me');
  // conversation 2 unaffected in its own thread
  const t2 = await messagesThread(env, session, { url: new URL('http://x/?guardian_id=2'), params: {} });
  assert.ok(!(await t2.json()).data.messages[0].unsent);

  // repeated unsend safe
  const again = await messageUnsend(env, session, { body: { message_id: id1 } });
  assert.equal(again.status, 200); assert.equal((await again.json()).data.already_unsent, true);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM message_unsend_audit').get().c, 1, 'no duplicate audit on idempotent repeat');
});

test('unauthorized roles cannot unsend Admin messages', async () => {
  const db = mkDb(); const id = ins(db, { role: 'Administrator' });
  const env = { DB: dbAdapter(db), APP_KV: null };
  for (const role of ['Teacher', 'Guard', 'Administrator ']) {
    const r = await messageUnsend(env, { role, uid: 3 }, { body: { message_id: id } });
    assert.equal(r.status, 403, role); assert.equal((await r.json()).code, 'ADMIN_REQUIRED');
  }
  const anon = await messageUnsend(env, null, { body: { message_id: id } });
  assert.equal(anon.status, 403);
  assert.equal(db.prepare('SELECT unsent_at FROM message_log WHERE id=?').get(id).unsent_at, null, 'not unsent');
});

test('only Admin-sent outgoing messages can be unsent; inbound/teacher-sent rejected', async () => {
  const db = mkDb();
  const guardianMsg = ins(db, { role: 'Guard', dir: 'in', text: 'from guardian' });
  const teacherMsg = ins(db, { role: 'Teacher', dir: 'out', text: 'teacher said' });
  const env = { DB: dbAdapter(db), APP_KV: null };
  let r = await messageUnsend(env, { role: 'Administrator', uid: 1 }, { body: { message_id: guardianMsg } });
  assert.equal(r.status, 403); assert.equal((await r.json()).code, 'NOT_ADMIN_SENT');
  r = await messageUnsend(env, { role: 'Administrator', uid: 1 }, { body: { message_id: teacherMsg } });
  assert.equal(r.status, 403); assert.equal((await r.json()).code, 'NOT_ADMIN_SENT');
  assert.equal(db.prepare('SELECT unsent_at FROM message_log WHERE id=?').get(guardianMsg).unsent_at, null);
});

test('cross-conversation deletion is rejected', async () => {
  const db = mkDb(); const id = ins(db, { guardian: 1, role: 'Administrator', text: 'x' });
  const env = { DB: dbAdapter(db), APP_KV: null };
  const r = await messageUnsend(env, { role: 'Administrator', uid: 1 }, { body: { message_id: id, conversation_id: 999 } });
  assert.equal(r.status, 403); assert.equal((await r.json()).code, 'CROSS_CONVERSATION_REJECTED');
  assert.equal(db.prepare('SELECT unsent_at FROM message_log WHERE id=?').get(id).unsent_at, null);
  // matching conversation passes
  const ok = await messageUnsend(env, { role: 'Administrator', uid: 1 }, { body: { message_id: id, conversation_id: '1' } });
  assert.equal(ok.status, 200);
});

test('invalid IDs rejected; unknown message 404', async () => {
  const db = mkDb(); const env = { DB: dbAdapter(db), APP_KV: null }; const s = { role: 'Administrator', uid: 1 };
  for (const bad of [{}, { message_id: 0 }, { message_id: -1 }, { message_id: 'abc' }, { message_id: '1; DROP TABLE message_log' }, { id: null }]) {
    const r = await messageUnsend(env, s, { body: bad }); assert.equal(r.status, 400, JSON.stringify(bad)); assert.equal((await r.json()).code, 'INVALID_MESSAGE_ID');
  }
  const nf = await messageUnsend(env, s, { body: { message_id: 424242 } }); assert.equal(nf.status, 404); assert.equal((await nf.json()).code, 'MESSAGE_NOT_FOUND');
  // table not dropped
  assert.equal(db.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE type='table' AND name='message_log'").get().c, 1);
});
