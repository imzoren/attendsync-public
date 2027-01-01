import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveMessageTarget, messagesSend, messagesThread } from '../src/handlers/messages.js';

function mockDb(handlers) {
  return { prepare(sql){ const stmt={_sql:String(sql),_binds:[],bind(...b){this._binds=b;return this;},
    async first(){ for(const h of handlers) if(h.match.test(this._sql)) return typeof h.first==='function'?h.first(this._binds,this._sql):(h.first??null); return null; },
    async all(){ for(const h of handlers) if(h.match.test(this._sql)){ const r=typeof h.all==='function'?h.all(this._binds,this._sql):(h.all??[]); return {results:Array.isArray(r)?r:(r?.results||[])}; } return {results:[]}; },
    async run(){ for(const h of handlers) if(h.match.test(this._sql)) return typeof h.run==='function'?h.run(this._binds,this._sql):(h.run??{success:true,meta:{changes:1,last_row_id:1}}); return {success:true,meta:{changes:1,last_row_id:1}}; }
  }; return stmt; } };
}
function jsonReq(url, body){ return new Request(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}); }

// Drew D. Diaz: sid=307, gid=48, Linked, has chat_id (real structure, sanitized)
test('Drew D. Diaz (sid=307) - resolve by student_id only', async () => {
  const env = { DB: mockDb([
    { match: /FROM students\s+WHERE id\s*=\s*\?/i, first: { student_id: 307, school_student_id: 'STU-2026-000133', first_name: 'Drew', middle_name: 'D.', last_name: 'Diaz', grade: '7', section: 'A' } },
    { match: /FROM student_guardians\s+sg\s+JOIN guardians\s+g[\s\S]*LOWER\(COALESCE\(g\.telegram_status/i, first: { guardian_id: 48, relationship: 'Parent', is_primary: 1, guardian_name: '[redacted]', phone_number: null, telegram_chat_id: '[redacted]', telegram_status: 'Linked' } },
  ])};
  const out = await resolveMessageTarget(env, { role:'Administrator' }, { student_id: 307 });
  assert.equal(out.ok, true);
  assert.equal(out.target.guardian_id, 48);
});

test('Drew D. Diaz - history load by student_db_id query param (legacy shape)', async () => {
  const env = { DB: mockDb([
    { match: /SELECT grade, section FROM students WHERE id/i, first: { grade:'7', section:'A' } },
    { match: /FROM student_guardians\s+sg\s+JOIN guardians\s+g[\s\S]*LOWER\(COALESCE\(g\.telegram_status/i, first: { guardian_id: 48, relationship: 'Parent', is_primary: 1, guardian_name: '[redacted]', phone_number: null, telegram_chat_id: '[redacted]', telegram_status: 'Linked' } },
    { match: /SELECT 1 ok FROM student_guardians sg JOIN students s/i, first: { ok: 1 } },
    { match: /SELECT student_id FROM student_guardians WHERE guardian_id/i, first: { student_id: 307 } },
    { match: /FROM message_log WHERE guardian_id/i, all: [] },
    { match: /UPDATE message_log SET is_read/i, run: () => ({ success:true, meta:{changes:0} }) },
  ])};
  const r = await messagesThread(env, { role:'Administrator' }, { url: new URL('https://attendsync-api.mondigozoren6.workers.dev/backend/messaging_api.php?action=history&guardian_id=0&student_id=307&student_db_id=307'), params:{} });
  const b = await r.json();
  assert.equal(b.success, true);
  assert.equal(b.data.guardian_id, 48);
});

test('Drew D. Diaz - send with student_id=307 (no guardian_id)', async () => {
  const env = { DB: mockDb([
    { match: /FROM students\s+WHERE id\s*=\s*\?/i, first: { student_id: 307, school_student_id: 'STU-2026-000133', first_name: 'Drew', middle_name: 'D.', last_name: 'Diaz', grade: '7', section: 'A' } },
    { match: /FROM student_guardians\s+sg\s+JOIN guardians\s+g[\s\S]*LOWER\(COALESCE\(g\.telegram_status/i, first: { guardian_id: 48, relationship: 'Parent', is_primary: 1, guardian_name: '[redacted]', phone_number: null, telegram_chat_id: '[redacted]', telegram_status: 'Linked' } },
    { match: /FROM message_log[\s\S]*direction='out'/i, first: null },
    { match: /INSERT INTO message_log/i, run: () => ({ success:true, meta:{changes:1,last_row_id:1} }) },
  ])};
  const r = await messagesSend(env, { role:'Administrator', uid:1 }, { request: jsonReq('https://x/api/messages/send', { student_id: 307, message: 'test' }) });
  const b = await r.json();
  assert.equal(r.status, 502); // reaches Telegram step, not missing ID
  assert.notEqual(b.message, 'student_id or guardian_id is required.');
});
