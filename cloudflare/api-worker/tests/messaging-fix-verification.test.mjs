import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveMessageTarget, messagesSend, messagesThread, messagesConversations, persistIncomingTelegramMessage } from '../src/handlers/messages.js';

function mockDb(handlers) {
  return {
    prepare(sql) {
      const stmt = {
        _sql: String(sql), _binds: [],
        bind(...binds) { this._binds = binds; return this; },
        async first() { for (const h of handlers) if (h.match.test(this._sql)) return typeof h.first === 'function' ? h.first(this._binds, this._sql) : (h.first ?? null); return null; },
        async all() { for (const h of handlers) if (h.match.test(this._sql)) { const r = typeof h.all === 'function' ? h.all(this._binds, this._sql) : (h.all ?? []); return { results: Array.isArray(r) ? r : (r?.results || []) }; } return { results: [] }; },
        async run() { for (const h of handlers) if (h.match.test(this._sql)) return typeof h.run === 'function' ? h.run(this._binds, this._sql) : (h.run ?? { success: true, meta: { changes: 1, last_row_id: 1 } }); return { success: true, meta: { changes: 1, last_row_id: 1 } }; },
      }; return stmt;
    },
  };
}
function jsonReq(url, body) { return new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); }

test('synthetic 500-student dataset: conversations filter shapes and guardian resolution', async () => {
  const linked = Array.from({length:200}, (_,i)=>({ student_db_id: i+1, student_id:`LRN${i+1}`, first_name:'S', last_name:`N${i+1}`, grade: String(7+(i%6)), section: ['A','B','C'][i%3], guardian_id: 1000+i, guardian_name:`G${i+1}`, telegram_chat_id:String(900000+i), telegram_status:'Linked', relationship:'Parent' }));
  const env = { DB: mockDb([
    { match: /FROM student_guardians sg/i, all: linked },
    { match: /SELECT original_message/i, first: null },
    { match: /COUNT\(\*\) c FROM message_log/i, first: { c: 0 } },
  ])};
  const r = await messagesConversations(env, { role:'Administrator' }, { url: new URL('https://x/api/messages/conversations') });
  const b = await r.json();
  assert.equal(b.data.conversations.length, 200);
  assert.ok(b.data.conversations.every(c=>c.linked && c.telegram_status==='Linked' && c.guardian_id && c.student_id));
});

test('Drew D. Diaz pattern: linked student resolves by student_id only (send path)', async () => {
  const env = { DB: mockDb([
    { match: /FROM students\s+WHERE id\s*=\s*\?/i, first: { student_id: 314, school_student_id: '109876543210', first_name: 'Drew', middle_name: 'D', last_name: 'Diaz', grade: '10', section: 'Einstein' } },
    { match: /FROM student_guardians\s+sg\s+JOIN guardians\s+g[\s\S]*LOWER\(COALESCE\(g\.telegram_status/i, first: { guardian_id: 88, relationship: 'Mother', is_primary: 1, guardian_name: 'Maria Diaz', phone_number: '0917', telegram_chat_id: '555123', telegram_status: 'Linked' } },
  ])};
  const out = await resolveMessageTarget(env, { role:'Administrator' }, { student_id: 314 });
  assert.equal(out.ok, true);
  assert.equal(out.target.chat_id, '555123');
  assert.equal(out.target.guardian_id, 88);
});

test('history loading by student_db_id resolves linked guardian (conversation selection fix)', async () => {
  const env = { DB: mockDb([
    { match: /SELECT grade, section FROM students WHERE id/i, first: { grade:'10', section:'Einstein' } },
    { match: /FROM student_guardians\s+sg\s+JOIN guardians\s+g[\s\S]*LOWER\(COALESCE\(g\.telegram_status/i, first: { guardian_id: 88, relationship:'Mother', is_primary:1, guardian_name:'Maria Diaz', phone_number:null, telegram_chat_id:'555123', telegram_status:'Linked' } },
    { match: /SELECT 1 ok FROM student_guardians sg JOIN students s/i, first: { ok: 1 } },
    { match: /SELECT student_id FROM student_guardians WHERE guardian_id/i, first: { student_id: 314 } },
    { match: /FROM message_log WHERE guardian_id/i, all: [{ id:1, guardian_id:88, student_id:314, direction:'out', original_message:'Hi', processed_message:'Hi', status:'sent', message_type:'text', created_at:'2026-01-01' }] },
    { match: /UPDATE message_log SET is_read/i, run: () => ({ success:true, meta:{changes:0} }) },
  ])};
  const r = await messagesThread(env, { role:'Administrator' }, { url: new URL('https://x/api/messages/thread?student_db_id=314'), params:{} });
  const b = await r.json();
  assert.equal(b.success, true);
  assert.equal(b.data.guardian_id, 88);
  assert.equal(b.data.messages.length, 1);
});

test('text send reaches Telegram step (not missing-ID) with mocked resolution', async () => {
  const env = { DB: mockDb([
    { match: /FROM students\s+WHERE id\s*=\s*\?/i, first: { student_id: 314, school_student_id: '109876543210', first_name: 'Drew', middle_name: 'D', last_name: 'Diaz', grade: '10', section: 'Einstein' } },
    { match: /FROM student_guardians\s+sg\s+JOIN guardians\s+g[\s\S]*LOWER\(COALESCE\(g\.telegram_status/i, first: { guardian_id: 88, relationship: 'Mother', is_primary: 1, guardian_name: 'Maria Diaz', phone_number: null, telegram_chat_id: '555123', telegram_status: 'Linked' } },
    { match: /FROM message_log[\s\S]*direction='out'/i, first: null },
    { match: /INSERT INTO message_log/i, run: () => ({ success:true, meta:{changes:1, last_row_id:10} }) },
  ])};
  const r = await messagesSend(env, { role:'Administrator', uid:1 }, { request: jsonReq('https://x/api/messages/send', { student_id: 314, message: 'Test message' }) });
  const b = await r.json();
  assert.equal(r.status, 502);
  assert.equal(b.code, 'TELEGRAM_SEND_FAILED');
  assert.doesNotMatch(String(b.message||''), /student_id or guardian_id is required/);
});

test('duplicate prevention: recent identical sent message returns duplicate', async () => {
  const env = { DB: mockDb([
    { match: /FROM students\s+WHERE id\s*=\s*\?/i, first: { student_id: 314, school_student_id: 'S', first_name: 'D', middle_name: null, last_name: 'D', grade: '10', section: 'E' } },
    { match: /FROM student_guardians\s+sg\s+JOIN guardians\s+g[\s\S]*LOWER\(COALESCE\(g\.telegram_status/i, first: { guardian_id: 88, relationship:'M', is_primary:1, guardian_name:'G', phone_number:null, telegram_chat_id:'555123', telegram_status:'Linked' } },
    { match: /FROM message_log[\s\S]*direction='out'/i, first: { id:5, status:'sent', telegram_message_id:'321', attachment_url:null, message_type:'text' } },
  ])};
  const r = await messagesSend(env, { role:'Administrator', uid:1 }, { request: jsonReq('https://x/api/messages/send', { student_id: 314, message: 'Test message' }) });
  const b = await r.json();
  assert.equal(b.success, true);
  assert.equal(b.data.duplicate, true);
});

test('teacher scope: cannot access student outside class', async () => {
  const env = { DB: mockDb([
    { match: /SELECT grade, section FROM students WHERE id/i, first: { grade:'11', section:'Other' } },
  ])};
  const r = await messagesSend(env, { role:'Teacher', grade:'10', section:'Einstein', uid:2 }, { request: jsonReq('https://x/api/messages/send', { student_id: 314, message: 'x' }) });
  assert.equal(r.status, 403);
});

test('incoming telegram reply persists with direction=in', async () => {
  let inserted=null;
  const env = { DB: mockDb([
    { match: /SELECT id FROM message_log WHERE telegram_update_id/i, first: null },
    { match: /FROM guardians g LEFT JOIN student_guardians/i, first: { guardian_id: 88, student_id: 314 } },
    { match: /INSERT INTO message_log/i, run: (binds)=>{ inserted=binds; return {success:true,meta:{changes:1}}; } },
  ])};
  const out = await persistIncomingTelegramMessage(env, { update_id: 2001, message: { message_id: 55, chat:{id:555123,type:'private'}, text:'Reply from guardian' } });
  assert.equal(out.persisted, true);
  assert.equal(inserted[3], 'in');
});
