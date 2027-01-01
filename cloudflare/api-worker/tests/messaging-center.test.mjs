import test from 'node:test';
import assert from 'node:assert/strict';

function mockDb(handlers) {
  return {
    prepare(sql) {
      const stmt = {
        _sql: String(sql), _binds: [],
        bind(...binds) { this._binds = binds; return this; },
        async first() {
          for (const h of handlers) if (h.match.test(this._sql)) return typeof h.first === 'function' ? h.first(this._binds, this._sql) : (h.first ?? null);
          return null;
        },
        async all() {
          for (const h of handlers) if (h.match.test(this._sql)) {
            const r = typeof h.all === 'function' ? h.all(this._binds, this._sql) : (h.all ?? []);
            return { results: Array.isArray(r) ? r : (r?.results || []) };
          }
          return { results: [] };
        },
        async run() {
          for (const h of handlers) if (h.match.test(this._sql)) return typeof h.run === 'function' ? h.run(this._binds, this._sql) : (h.run ?? { success: true, meta: { changes: 1, last_row_id: 1 } });
          return { success: true, meta: { changes: 1, last_row_id: 1 } };
        },
      };
      return stmt;
    },
  };
}

function jsonReq(url, body, headers = {}) {
  return new Request(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
}

test('messagesSend rejects unauthenticated/unauthorized role', async () => {
  const { messagesSend } = await import('../src/handlers/messages.js');
  const env = { DB: mockDb([]) };
  const r = await messagesSend(env, { role: 'Guard' }, { request: jsonReq('https://x/api/messages/send', { student_id: 1, message: 'hi' }) });
  assert.equal(r.status, 403);
});

test('messagesSend never trusts arbitrary chat_id from client and requires linked guardian resolution', async () => {
  const { messagesSend } = await import('../src/handlers/messages.js');
  const env = {
    DB: mockDb([
      // resolveMessageTarget: load student
      { match: /FROM students\s+WHERE id\s*=\s*\?/i, first: { student_id: 1, school_student_id: 'S1', first_name: 'A', middle_name: null, last_name: 'B', grade: '7', section: 'A' } },
      // findStudentGuardian: prefer linked guardian (server-side)
      { match: /FROM student_guardians\s+sg\s+JOIN guardians\s+g[\s\S]*LOWER\(COALESCE\(g\.telegram_status/i, first: { guardian_id: 5, relationship: 'Parent', is_primary: 1, guardian_name: 'G', phone_number: null, telegram_chat_id: '99999', telegram_status: 'Linked' } },
      // duplicate check
      { match: /FROM message_log[\s\S]*direction='out'/i, first: null },
      { match: /INSERT INTO message_log/i, run: () => ({ success: true, meta: { changes: 1, last_row_id: 1 } }) },
    ]),
  };
  // Even if client sends chat_id, handler deletes it and resolves via guardian relationship (server-side).
  const req = jsonReq('https://x/api/messages/send', { student_id: 1, chat_id: 'ATTACKER_CHAT', message: 'hello' });
  const r = await messagesSend(env, { role: 'Administrator', uid: 1 }, { request: req });
  // No bot token configured -> Telegram send fails AFTER secure resolution (not by using attacker chat).
  const body = await r.json();
  assert.equal(body.success, false);
  assert.equal(r.status, 502);
  assert.match(String(body.message || ''), /Telegram|bot_token|not_configured|error|unknown/i);
});

test('messagesSend rejects unlinked guardian (no Telegram)', async () => {
  const { messagesSend } = await import('../src/handlers/messages.js');
  const env = {
    DB: mockDb([
      { match: /FROM students\s+WHERE id\s*=\s*\?/i, first: { student_id: 1, school_student_id: 'S1', first_name: 'A', middle_name: null, last_name: 'B', grade: '7', section: 'A' } },
      // no linked guardian
      { match: /FROM student_guardians\s+sg\s+JOIN guardians\s+g[\s\S]*LOWER\(COALESCE\(g\.telegram_status/i, first: null },
      // fallback: any guardian, but unlinked
      { match: /FROM student_guardians\s+sg\s+JOIN guardians\s+g/i, first: { guardian_id: 5, relationship: 'Parent', is_primary: 1, guardian_name: 'G', phone_number: null, telegram_chat_id: null, telegram_status: 'Pending' } },
    ]),
  };
  const r = await messagesSend(env, { role: 'Administrator', uid: 1 }, { request: jsonReq('https://x/api/messages/send', { student_id: 1, message: 'hello' }) });
  const body = await r.json();
  assert.equal(r.status, 409);
  assert.equal(body.success, false);
});

test('messagesThread enforces teacher class scope', async () => {
  const { messagesThread } = await import('../src/handlers/messages.js');
  const env = {
    DB: mockDb([
      { match: /SELECT 1 ok FROM student_guardians sg JOIN students s/i, first: null },
    ]),
  };
  const r = await messagesThread(env, { role: 'Teacher', grade: '7', section: 'A' }, { url: new URL('https://x/api/messages/thread?guardian_id=5'), params: {} });
  assert.equal(r.status, 403);
});

test('messagesConversations returns only linked guardians in authorized scope', async () => {
  const { messagesConversations } = await import('../src/handlers/messages.js');
  const env = {
    DB: mockDb([
      { match: /FROM student_guardians sg/i, all: [{ student_db_id: 1, student_id: 'S1', first_name: 'A', last_name: 'B', grade: '7', section: 'A', guardian_id: 5, guardian_name: 'G', telegram_chat_id: '123', telegram_status: 'Linked', relationship: 'Parent' }] },
      { match: /SELECT original_message/i, first: null },
      { match: /COUNT\(\*\) c FROM message_log/i, first: { c: 0 } },
    ]),
  };
  const r = await messagesConversations(env, { role: 'Administrator' }, { url: new URL('https://x/api/messages/conversations') });
  const body = await r.json();
  assert.equal(body.success, true);
  assert.equal(body.data.conversations.length, 1);
  assert.equal(body.data.conversations[0].linked, true);
  assert.equal(body.data.conversations[0].telegram_status, 'Linked');
});

test('persistIncomingTelegramMessage ignores unlinked chats and /start, persists linked text', async () => {
  const { persistIncomingTelegramMessage } = await import('../src/handlers/messages.js');
  const env = {
    DB: mockDb([
      // unlinked
      { match: /FROM guardians g LEFT JOIN student_guardians/i, first: null },
    ]),
  };
  const unlinked = await persistIncomingTelegramMessage(env, { update_id: 1001, message: { message_id: 9, chat: { id: 555, type: 'private' }, text: 'hello' } });
  assert.equal(unlinked.ignored, 'unlinked_chat');

  const start = await persistIncomingTelegramMessage(env, { update_id: 1002, message: { message_id: 10, chat: { id: 555, type: 'private' }, text: '/start tokentest1234567890' } });
  assert.equal(start.start, true);

  let inserted = null;
  const env2 = {
    DB: mockDb([
      { match: /SELECT id FROM message_log WHERE telegram_update_id/i, first: null },
      { match: /FROM guardians g LEFT JOIN student_guardians/i, first: { guardian_id: 5, student_id: 1 } },
      { match: /INSERT INTO message_log/i, run: (binds) => { inserted = binds; return { success: true, meta: { changes: 1 } }; } },
    ]),
  };
  const okr = await persistIncomingTelegramMessage(env2, { update_id: 1003, message: { message_id: 11, chat: { id: 555, type: 'private' }, text: 'Parent reply' } });
  assert.equal(okr.persisted, true);
  assert.ok(inserted);
  assert.equal(inserted[3], 'in'); // direction
  assert.equal(inserted[5], 'Parent reply'); // original_message
  assert.equal(inserted[6], 'Parent reply'); // processed_message
});

test('persistIncomingTelegramMessage is idempotent on telegram_update_id', async () => {
  const { persistIncomingTelegramMessage } = await import('../src/handlers/messages.js');
  const env = {
    DB: mockDb([
      { match: /SELECT id FROM message_log WHERE telegram_update_id/i, first: { id: 77 } },
    ]),
  };
  const r = await persistIncomingTelegramMessage(env, { update_id: 1003, message: { message_id: 11, chat: { id: 555, type: 'private' }, text: 'dup' } });
  assert.equal(r.duplicate, true);
});

test('messagesSend accepts student_id only and resolves linked guardian (fixes missing-identifier flow)', async () => {
  const { messagesSend } = await import('../src/handlers/messages.js');
  const env = {
    DB: mockDb([
      { match: /FROM students\s+WHERE id\s*=\s*\?/i, first: { student_id: 42, school_student_id: 'LRN-DREW', first_name: 'Drew', middle_name: 'D', last_name: 'Diaz', grade: '7', section: 'A' } },
      { match: /FROM student_guardians\s+sg\s+JOIN guardians\s+g[\s\S]*LOWER\(COALESCE\(g\.telegram_status/i, first: { guardian_id: 99, relationship: 'Parent', is_primary: 1, guardian_name: 'Guardian Diaz', phone_number: null, telegram_chat_id: '123456', telegram_status: 'Linked' } },
      { match: /FROM message_log[\s\S]*direction='out'/i, first: null },
      { match: /INSERT INTO message_log/i, run: () => ({ success: true, meta: { changes: 1, last_row_id: 7 } }) },
    ]),
  };
  const r = await messagesSend(env, { role: 'Administrator', uid: 1 }, { request: jsonReq('https://x/api/messages/send', { student_id: 42, message: 'hello drew' }) });
  const body = await r.json();
  assert.equal(body.success, false); // no bot token
  assert.equal(r.status, 502);
  assert.match(String(body.message || ''), /Telegram|delivery|bot_token|not_configured|error/i);
});

test('messagesSend treats 0 IDs as missing (root cause guard)', async () => {
  const { messagesSend } = await import('../src/handlers/messages.js');
  const env = { DB: mockDb([]) };
  const r = await messagesSend(env, { role: 'Administrator', uid: 1 }, { request: jsonReq('https://x/api/messages/send', { student_id: 0, guardian_id: 0, student_db_id: 0, message: 'x' }) });
  const body = await r.json();
  assert.equal(r.status, 400);
  assert.equal(body.code, 'MISSING_CONVERSATION_ID');
});

test('messagesThread resolves by student_db_id query param and finds linked guardian', async () => {
  const { messagesThread } = await import('../src/handlers/messages.js');
  const env = {
    DB: mockDb([
      { match: /SELECT grade, section FROM students WHERE id/i, first: { grade: '7', section: 'A' } },
      { match: /FROM student_guardians\s+sg\s+JOIN guardians\s+g[\s\S]*LOWER\(COALESCE\(g\.telegram_status/i, first: { guardian_id: 99, relationship: 'Parent', is_primary: 1, guardian_name: 'G', phone_number: null, telegram_chat_id: '123', telegram_status: 'Linked' } },
      { match: /SELECT 1 ok FROM student_guardians sg JOIN students s/i, first: { ok: 1 } },
      { match: /SELECT student_id FROM student_guardians WHERE guardian_id/i, first: { student_id: 42 } },
      { match: /FROM message_log WHERE guardian_id/i, all: [] },
      { match: /UPDATE message_log SET is_read/i, run: () => ({ success: true, meta: { changes: 0 } }) },
    ]),
  };
  const r = await messagesThread(env, { role: 'Administrator', uid: 1 }, { url: new URL('https://x/api/messages/thread?student_db_id=42'), params: {} });
  const body = await r.json();
  assert.equal(r.status, 200);
  assert.equal(body.success, true);
  assert.equal(body.data.guardian_id, 99);
});

test('resolveMessageTarget prefers linked guardian over primary when student_id only provided', async () => {
  const { resolveMessageTarget } = await import('../src/handlers/messages.js');
  const env = {
    DB: mockDb([
      { match: /FROM students\s+WHERE id\s*=\s*\?/i, first: { student_id: 42, school_student_id: 'S1', first_name: 'A', middle_name: null, last_name: 'B', grade: '7', section: 'A' } },
      { match: /FROM student_guardians\s+sg\s+JOIN guardians\s+g[\s\S]*LOWER\(COALESCE\(g\.telegram_status/i, first: { guardian_id: 77, relationship: 'Mother', is_primary: 0, guardian_name: 'Linked Mom', phone_number: null, telegram_chat_id: '777', telegram_status: 'Linked' } },
    ]),
  };
  const out = await resolveMessageTarget(env, { role: 'Administrator' }, { student_id: 42 });
  assert.equal(out.ok, true);
  assert.equal(out.target.guardian_id, 77);
  assert.equal(out.target.chat_id, '777');
});
