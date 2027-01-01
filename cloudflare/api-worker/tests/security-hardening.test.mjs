/**
 * Security-remediation Phase 2 regressions:
 *  - login rate limiting never fails open (KV error -> 503; write loss -> bounded)
 *  - session revocation lookup fails CLOSED when validity cannot be established
 *  - __Host- cookie adoption on HTTPS with legacy compatibility
 *  - server-side role allowlist
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { handleLogin } from '../src/auth.js';
import { readSession, createSession, sessionCookieHeader, sessionCookieNames } from '../src/core.js';

const SEED_HASH = '$2y$10$mLStDshzdv61Zkhe8KpWaujkjKnSAkp3Qv2HEVCtt1f0n3mSzfttG';
const SEED_PW = 'TestPass123!';

const loginReq = (username = 'teacher1', password = 'wrong-password') => new Request('https://x/backend/login.php', {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.7' },
  body: JSON.stringify({ username, password }),
});

function loginDb(role = 'Teacher') {
  const user = { id: 108, username: 'teacher1', first_name: 'T', last_name: 'U', password: SEED_HASH, role, grade: '7', section: 'A' };
  return {
    prepare(sql) {
      return {
        bind() {
          return {
            async first() { return /FROM users WHERE username/i.test(sql) ? user : null; },
            async run() { return { meta: { changes: 1 } }; },
          };
        },
      };
    },
  };
}

// ------------------------------------------------------------------ rate limit
test('rate limit: KV read failure fails closed with 503 (no unlimited attempts)', async () => {
  const env = {
    SESSION_SECRET: 'k', ENVIRONMENT: 'staging', DB: loginDb(),
    APP_KV: { async get() { throw new Error('kv unavailable'); }, async put() { throw new Error('kv unavailable'); } },
  };
  const res = await handleLogin(env, loginReq('rl-read', SEED_PW));
  assert.equal(res.status, 503);
  assert.equal(res.headers.get('retry-after'), '60');
});

test('rate limit: a lost KV write cannot grant unlimited attempts (bounded local cap)', async () => {
  const env = {
    SESSION_SECRET: 'k', ENVIRONMENT: 'staging', DB: loginDb(),
    // KV keeps reporting 0 and silently loses the increments.
    APP_KV: { async get() { return '0'; }, async put() { /* lost */ } },
  };
  const statuses = [];
  for (let i = 0; i < 4; i++) statuses.push((await handleLogin(env, loginReq('rl-lost'))).status);
  assert.deepEqual(statuses.slice(0, 2), [401, 401]);
  assert.deepEqual(statuses.slice(2), [429, 429], 'local counter blocks once exhausted');
});

test('rate limit: counter expires and the login path recovers', async () => {
  const env = {
    SESSION_SECRET: 'k', ENVIRONMENT: 'staging', DB: loginDb(),
    APP_KV: { async get() { return '0'; }, async put() { /* lost */ } },
  };
  assert.equal((await handleLogin(env, loginReq('rl-expire'))).status, 401);
  assert.equal((await handleLogin(env, loginReq('rl-expire'))).status, 401);
  assert.equal((await handleLogin(env, loginReq('rl-expire'))).status, 429);
  const realNow = Date.now;
  Date.now = () => realNow() + 31 * 60 * 1000; // the bounded window has elapsed
  try {
    assert.equal((await handleLogin(env, loginReq('rl-expire'))).status, 401, 'attempts resume after the window');
  } finally { Date.now = realNow; }
});

// ------------------------------------------------------------ revocation lookup
function revocationDb(rows = {}, { throwOnPrepare = false } = {}) {
  return {
    prepare(sql) {
      if (throwOnPrepare) throw new Error('D1 unavailable');
      return {
        async run() { return { meta: {} }; },
        bind(...args) {
          return {
            async first() { return /FROM session_revocations/i.test(sql) ? (rows[args[0]] ?? null) : null; },
            async run() { return { meta: {} }; },
          };
        },
      };
    },
  };
}
const throwingKv = { async get() { throw new Error('KV unavailable'); }, async put() { throw new Error('KV unavailable'); } };
const silentKv = { async get() { return null; }, async put() { /* noop */ } };

test('revocation: D1 and KV both unavailable -> session rejected (fail closed)', async () => {
  const env = { SESSION_SECRET: 'k', DB: revocationDb({}, { throwOnPrepare: true }), APP_KV: throwingKv };
  const { cookie } = await createSession(env, { id: 42, role: 'Teacher' });
  assert.equal(await readSession(env, new Request('https://x/', { headers: { Cookie: `as_session=${cookie}` } })), null);
});

test('revocation: D1 unavailable and KV has no marker -> rejected (cannot prove validity)', async () => {
  const env = { SESSION_SECRET: 'k', DB: revocationDb({}, { throwOnPrepare: true }), APP_KV: silentKv };
  const { cookie } = await createSession(env, { id: 42, role: 'Teacher' });
  assert.equal(await readSession(env, new Request('https://x/', { headers: { Cookie: `as_session=${cookie}` } })), null);
});

test('revocation: D1 unavailable but KV holds a revocation marker -> rejected', async () => {
  const env = { SESSION_SECRET: 'k', DB: revocationDb({}, { throwOnPrepare: true }) };
  const { cookie, payload } = await createSession(env, { id: 42, role: 'Teacher' });
  env.APP_KV = { async get(k) { return k.includes(payload.jti) ? '1' : null; }, async put() { /* noop */ } };
  assert.equal(await readSession(env, new Request('https://x/', { headers: { Cookie: `as_session=${cookie}` } })), null);
});

test('revocation: healthy D1 with no marker stays valid even if KV fails', async () => {
  const env = { SESSION_SECRET: 'k', DB: revocationDb(), APP_KV: throwingKv };
  const { cookie } = await createSession(env, { id: 42, role: 'Teacher' });
  const s = await readSession(env, new Request('https://x/', { headers: { Cookie: `as_session=${cookie}` } }));
  assert.equal(s.uid, 42);
});

test('revocation: active marker rejects, expired marker does not', async () => {
  const env = { SESSION_SECRET: 'k', DB: revocationDb() };
  const { cookie, payload } = await createSession(env, { id: 42, role: 'Teacher' });
  const key = `sess:revoked:42:${payload.jti}`;
  env.DB = revocationDb({ [key]: { value: '1', expires_at: Date.now() + 60000 } });
  assert.equal(await readSession(env, new Request('https://x/', { headers: { Cookie: `as_session=${cookie}` } })), null);
  env.DB = revocationDb({ [key]: { value: '1', expires_at: Date.now() - 1000 } });
  assert.ok(await readSession(env, new Request('https://x/', { headers: { Cookie: `as_session=${cookie}` } })), 'expired marker ignored');
});

// --------------------------------------------------------------------- cookies
test('cookies: __Host- on HTTPS (Secure, Path=/, no Domain) and legacy on HTTP', () => {
  const https = sessionCookieHeader('v', new URL('https://app.example/'));
  assert.match(https, /^__Host-as_session=v;/);
  assert.match(https, /Secure/);
  assert.match(https, /Path=\//);
  assert.match(https, /HttpOnly/);
  assert.match(https, /SameSite=Lax/);
  assert.ok(!/Domain=/i.test(https));
  const http = sessionCookieHeader('v', new URL('http://127.0.0.1:8799/'));
  assert.match(http, /^as_session=v;/);
  assert.ok(!/Secure/.test(http));
  assert.deepEqual(sessionCookieNames(new URL('https://x/')), ['__Host-as_session', 'as_session']);
  assert.deepEqual(sessionCookieNames(new URL('http://x/')), ['as_session']);
});

test('cookies: clearing carries Max-Age=0 and a past Expires for each name', () => {
  const url = new URL('https://app.example/');
  for (const name of sessionCookieNames(url)) {
    const h = sessionCookieHeader('', url, 0, name);
    assert.match(h, /Max-Age=0/);
    assert.match(h, /Expires=Thu, 01 Jan 1970/);
    assert.match(h, /Secure/);
    assert.match(h, /Path=\//);
    assert.ok(!/Domain=/i.test(h));
  }
});

test('cookies: legacy cookie still authenticates; __Host- is preferred when both exist', async () => {
  const env = { SESSION_SECRET: 'k', DB: revocationDb() };
  const a = await createSession(env, { id: 1, role: 'Teacher' });
  const b = await createSession(env, { id: 2, role: 'Teacher' });
  const legacyOnly = await readSession(env, new Request('https://x/', { headers: { Cookie: `as_session=${b.cookie}` } }));
  assert.equal(legacyOnly.uid, 2);
  const both = await readSession(env, new Request('https://x/', { headers: { Cookie: `as_session=${b.cookie}; __Host-as_session=${a.cookie}` } }));
  assert.equal(both.uid, 1, 'hardened cookie wins');
});

// ------------------------------------------------------------------------ role
test('role allowlist: a signed session with an unknown role is rejected', async () => {
  const { sign } = await import('../src/core.js');
  const env = { SESSION_SECRET: 'k', DB: revocationDb() };
  const payload = { uid: 5, role: 'SuperAdmin', csrf: 'x', exp: Math.floor(Date.now() / 1000) + 60, iat: Date.now(), jti: 'abc' };
  const b64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const cookie = `${b64}.${await sign(b64, 'k')}`;
  assert.equal(await readSession(env, new Request('https://x/', { headers: { Cookie: `as_session=${cookie}` } })), null);
});
