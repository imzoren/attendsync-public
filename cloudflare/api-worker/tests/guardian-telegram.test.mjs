import test from 'node:test';
import assert from 'node:assert/strict';

// Minimal D1 mock: routes by SQL substring to controlled results.
function mockDb(handlers) {
  return {
    prepare(sql) {
      return {
        _sql: sql,
        _binds: [],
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
          for (const h of handlers) if (h.match.test(this._sql)) return typeof h.run === 'function' ? h.run(this._binds, this._sql) : (h.run ?? { success: true, meta: { changes: 1 } });
          return { success: true, meta: { changes: 1 } };
        },
      };
    },
  };
}

const SECRET = 'test-guardian-secret-1234567890abcd';

test('guardian registration token: invalid format rejected (no replay into DB)', async () => {
  const { resolveGuardianRegistrationToken } = await import('../src/guardian.js');
  const env = { GUARDIAN_REGISTRATION_SECRET: SECRET, DB: mockDb([]) };
  for (const bad of ['', 'abc', '1.short', 'x.yyyyyyyyyyyyyyyyyyyyy', '1.abc!defghijklmnopqrst']) {
    const r = await resolveGuardianRegistrationToken(env, bad);
    assert.equal(r.ok, false, bad);
    assert.equal(r.error, 'invalid', bad);
  }
});

test('guardian registration token: bad signature rejected (timing-safe compare path)', async () => {
  const { resolveGuardianRegistrationToken, sign } = await import('../src/guardian.js').then(async (g) => {
    // guardian.js uses sign from core; test signature mismatch via wrong secret
    return g;
  });
  const env = { GUARDIAN_REGISTRATION_SECRET: SECRET, DB: mockDb([]) };
  const r = await resolveGuardianRegistrationToken(env, '42.not-the-correct-hmac-signature-value-at-all');
  assert.equal(r.ok, false);
  assert.equal(r.error, 'invalid');
});

test('guardian registration token lifecycle: expired/revoked/used/replay rejected', async () => {
  const { resolveGuardianRegistrationToken } = await import('../src/guardian.js');
  const { sign } = await import('../src/core.js');
  const make = async (id) => `${id}.${await sign(`guardian-registration:${id}`, SECRET)}`;

  const past = '2000-01-01 00:00:00';
  const future = '2099-01-01 00:00:00';
  const base = { id: 7, student_id: 1, student_code: 'S1', first_name: 'A', middle_name: '', last_name: 'B', grade: '1', section: 'A', student_status: 'Active', expires_at: future, used_at: null, revoked_at: null };

  for (const [name, row, err] of [
    ['expired', { ...base, expires_at: past }, 'expired'],
    ['revoked', { ...base, revoked_at: '2026-01-01 00:00:00' }, 'revoked'],
    ['used (replay)', { ...base, used_at: '2026-01-01 00:00:00' }, 'used'],
    ['inactive student', { ...base, student_status: 'Inactive' }, 'student_inactive'],
  ]) {
    const token = await make(7);
    const env = {
      GUARDIAN_REGISTRATION_SECRET: SECRET,
      DB: mockDb([{ match: /FROM guardian_registration_tokens/i, first: () => row }]),
    };
    const r = await resolveGuardianRegistrationToken(env, token);
    assert.equal(r.ok, false, name);
    assert.equal(r.error, err, name);
  }

  // valid case
  const token = await make(7);
  const envOk = {
    GUARDIAN_REGISTRATION_SECRET: SECRET,
    DB: mockDb([{ match: /FROM guardian_registration_tokens/i, first: () => base }]),
  };
  const ok = await resolveGuardianRegistrationToken(envOk, token);
  assert.equal(ok.ok, true);
  assert.equal(ok.token.id, 7);
});

test('Telegram linkGuardian: idempotent same guardian+chat; chat-in-use blocks cross-guardian takeover', async () => {
  const { linkGuardian } = await import('../src/handlers/integrations.js');
  // same guardian already linked to same chat
  {
    const env = { DB: mockDb([
      { match: /FROM guardians WHERE telegram_token/i, first: () => ({ id: 10, full_name: 'G', telegram_status: 'Linked', telegram_chat_id: '555' }) },
    ]) };
    const r = await linkGuardian(env, 'tok', '555');
    assert.equal(r.linked, true);
    assert.equal(r.already, true);
  }
  // chat owned by another guardian -> blocked
  {
    let updated = false;
    const env = { DB: mockDb([
      { match: /FROM guardians WHERE telegram_token/i, first: () => ({ id: 10, full_name: 'G', telegram_status: 'Pending', telegram_chat_id: null }) },
      { match: /FROM guardians WHERE telegram_chat_id\s*=\s*\?\s+AND id\s*<>/i, first: () => ({ id: 11, full_name: 'Other' }) },
      // The owner is a real, linked guardian - not an orphan - so the chat must
      // never be reassigned.
      { match: /FROM student_guardians WHERE guardian_id/i, first: () => ({ c: 1 }) },
      { match: /UPDATE guardians SET/i, run: () => { updated = true; return { success: true, meta: { changes: 1 } }; } },
    ]) };
    const r = await linkGuardian(env, 'tok', '555');
    assert.equal(r.linked, false);
    assert.equal(r.reason, 'chat_in_use');
    assert.equal(updated, false, 'must not reassign chat owned by another guardian');
  }
});

test('Telegram linkGuardian: token not found rejected', async () => {
  const { linkGuardian } = await import('../src/handlers/integrations.js');
  const env = { DB: mockDb([{ match: /FROM guardians WHERE telegram_token/i, first: () => null }]) };
  const r = await linkGuardian(env, 'missing', '1');
  assert.equal(r.linked, false);
  assert.equal(r.reason, 'token_not_found');
});
