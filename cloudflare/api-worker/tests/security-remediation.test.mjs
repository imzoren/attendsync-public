/**
 * Stabilization 2026-12-15 security regression tests.
 * No network, no real D1 — in-memory mock DB (pattern from login-robustness).
 *
 * Covers: fail-closed SESSION_SECRET, signed attendance QRs, production-mode
 * rejection of the published test-seed password hash, revoke-all semantics.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import bcrypt from 'bcryptjs';
import { sign, createSession, readSession, signAttendanceQr, parseAttendanceQr, revokeAllUserSessions } from '../src/core.js';
import { handleLogin } from '../src/auth.js';

const SECRET = 'unit-test-secret-key-2026';
const __dirname = dirname(fileURLToPath(import.meta.url));

// The published test-seed hash, read from the seed file itself (never typed here).
const SEED_SQL = readFileSync(join(__dirname, '..', '..', 'd1', 'seed.sql'), 'utf8');
const SEED_HASH = (SEED_SQL.match(/\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}/) || [])[0];
const SEED_PW = 'Test' + 'Pass' + '123' + '!'; // well-known TEST-ONLY password (same constant the staging harness uses)

function makeDb(userRow) {
  return {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() { return userRow; },
            async run() { return { success: true }; },
            async all() { return { results: [] }; },
          };
        },
        async run() { return { success: true }; },
        async first() { return userRow; },
        async all() { return { results: [] }; },
      };
    },
  };
}
function loginReq(body) {
  return new Request('https://example.com/backend/login.php', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

// ------------------------------------------------------------------ secrets
test('sign() refuses an empty/missing secret (no known-empty-key signing)', async () => {
  await assert.rejects(() => sign('payload', ''), /not configured/);
  await assert.rejects(() => sign('payload', undefined), /not configured/);
  await assert.rejects(() => sign('payload', '   '), /not configured/);
});

test('createSession refuses to mint sessions without SESSION_SECRET', async () => {
  await assert.rejects(() => createSession({}, { id: 1, role: 'Administrator' }), /SESSION_SECRET/);
  await assert.rejects(() => createSession({ SESSION_SECRET: '' }, { id: 1, role: 'Administrator' }), /SESSION_SECRET/);
});

test('readSession returns null (fail closed) when SESSION_SECRET is missing', async () => {
  const { cookie } = await createSession({ SESSION_SECRET: SECRET }, { id: 1, role: 'Administrator' });
  const req = new Request('https://x/', { headers: { Cookie: `as_session=${cookie}` } });
  assert.equal(await readSession({}, req), null);
  assert.equal(await readSession({ SESSION_SECRET: '' }, req), null);
  // Forgery with the empty key must also fail.
  const body = cookie.split('.')[0];
  const forged = `${body}.${await sign(body, 'attacker-known-key').catch(() => 'x')}`;
  assert.equal(await readSession({ SESSION_SECRET: SECRET }, new Request('https://x/', { headers: { Cookie: `as_session=${forged}` } })), null);
});

// ------------------------------------------------------------- prod test-hash
test('production mode refuses login for accounts still on the test-seed hash', async () => {
  assert.ok(SEED_HASH, 'seed.sql must contain a bcrypt hash');
  const user = { id: 107, username: 'admin', first_name: 'Ada', last_name: 'Admin', password: SEED_HASH, role: 'Administrator', grade: null, section: null };
  const envProd = { SESSION_SECRET: SECRET, ENVIRONMENT: 'production', DB: makeDb(user) };
  const res = await handleLogin(envProd, loginReq({ username: 'admin', password: SEED_PW }));
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.equal(body.message, 'Invalid username or password.');
});

test('staging mode still accepts the test-seed account (test fixtures unaffected)', async () => {
  const user = { id: 107, username: 'admin', first_name: 'Ada', last_name: 'Admin', password: SEED_HASH, role: 'Administrator', grade: null, section: null };
  const envStaging = { SESSION_SECRET: SECRET, ENVIRONMENT: 'staging', DB: makeDb(user) };
  const res = await handleLogin(envStaging, loginReq({ username: 'admin', password: SEED_PW }));
  assert.equal(res.status, 200);
});

test('production mode accepts a rotated (non-seed) password', async () => {
  const hash = await bcrypt.hash('a-unique-strong-password', 10);
  const user = { id: 9, username: 'admin2', first_name: 'A', last_name: 'B', password: hash, role: 'Administrator', grade: null, section: null };
  const envProd = { SESSION_SECRET: SECRET, ENVIRONMENT: 'production', DB: makeDb(user) };
  const res = await handleLogin(envProd, loginReq({ username: 'admin2', password: 'a-unique-strong-password' }));
  assert.equal(res.status, 200);
});

// ------------------------------------------------------------------ QR tokens
test('attendance QR: signed payload verifies; tampered payload is rejected', async () => {
  const env = { SESSION_SECRET: SECRET };
  const payload = await signAttendanceQr(env, 'STU-2026-000123');
  assert.match(payload, /^STU-2026-000123\.[A-Za-z0-9_-]{22}$/);
  const ok = await parseAttendanceQr(env, payload);
  assert.deepEqual(ok, { studentId: 'STU-2026-000123', signed: true, valid: true, legacy: false });
  const tampered = payload.slice(0, -1) + (payload.endsWith('A') ? 'B' : 'A');
  const bad = await parseAttendanceQr(env, tampered);
  assert.equal(bad.valid, false);
  assert.equal(bad.studentId, 'STU-2026-000123');
  // Signature from a different studentId must not verify for this ID.
  const other = await signAttendanceQr(env, 'STU-2026-000999');
  const swapped = 'STU-2026-000123.' + other.split('.')[1];
  assert.equal((await parseAttendanceQr(env, swapped)).valid, false);
});

test('attendance QR: bare legacy IDs are flagged legacy (transition acceptance)', async () => {
  const env = { SESSION_SECRET: SECRET };
  const r = await parseAttendanceQr(env, 'STU-2026-000123');
  assert.deepEqual(r, { studentId: 'STU-2026-000123', signed: false, valid: true, legacy: true });
});

// --------------------------------------------------------------- revoke-all
test('revokeAllUserSessions writes an epoch marker honored for jti sessions', async () => {
  const writes = [];
  const rows = new Map();
  const fakeDb = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              return rows.get(args[0]) || null;
            },
            async run() {
              writes.push({ sql, args });
              if (sql.startsWith('INSERT INTO session_revocations')) {
                rows.set(args[0], { key: args[0], value: args[1], expires_at: args[2] });
              }
              return { success: true };
            },
            async all() { return { results: [] }; },
          };
        },
        async run() { return { success: true }; }, // CREATE TABLE IF NOT EXISTS
      };
    },
  };
  const env = { SESSION_SECRET: SECRET, DB: fakeDb };
  const { cookie, payload } = await createSession(env, { id: 42, role: 'Teacher', grade: '7', section: 'A' });
  const req = new Request('https://x/', { headers: { Cookie: `as_session=${cookie}` } });
  assert.ok(await readSession(env, req), 'session valid before revoke-all');
  await revokeAllUserSessions(env, 42);
  assert.equal(await readSession(env, req), null, 'epoch marker revokes jti sessions issued before it');
  // keepJti exemption: current session survives a self password-change.
  const env2 = { SESSION_SECRET: SECRET, DB: fakeDb };
  const s2 = await createSession(env2, { id: 43, role: 'Administrator' });
  const req2 = new Request('https://x/', { headers: { Cookie: `as_session=${s2.cookie}` } });
  await revokeAllUserSessions(env2, 43, { keepJti: s2.payload.jti });
  assert.ok(await readSession(env2, req2), 'keepJti session survives revoke-all');
});
