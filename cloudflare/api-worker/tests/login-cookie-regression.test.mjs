/**
 * Regression: the legacy /backend/login.php wrapper must forward EVERY
 * Set-Cookie header intact. Over HTTPS the Worker issues two:
 *   __Host-as_session=<session>   (hardened cookie)
 *   as_session=; Max-Age=0        (expire the legacy cookie)
 * Joining them into one header (headers.get('set-cookie')) corrupts the
 * response and the browser can end up storing neither cookie -> login
 * "succeeds" and the dashboard immediately bounces back to the login page.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { handleLegacy } from '../src/legacy.js';

const SEED_HASH = '$2y$10$mLStDshzdv61Zkhe8KpWaujkjKnSAkp3Qv2HEVCtt1f0n3mSzfttG';
const SEED_PW = 'TestPass123!';

function mockEnv() {
  const store = new Map();
  const user = { id: 107, username: 'admin', first_name: 'Ada', last_name: 'Admin', password: SEED_HASH, role: 'Administrator', grade: null, section: null };
  return {
    SESSION_SECRET: 'login-cookie-test-secret',
    ENVIRONMENT: 'staging',
    DB: {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              async first() { return /FROM users WHERE username/i.test(sql) ? user : null; },
              async run() { return { meta: { changes: 1 } }; },
              async all() { return { results: [] }; },
            };
          },
          async run() { return { meta: { changes: 1 } }; },
          async first() { return null; },
          async all() { return { results: [] }; },
        };
      },
    },
    APP_KV: {
      async get(k) { return store.has(k) ? store.get(k) : null; },
      async put(k, v) { store.set(k, v); },
      async delete(k) { store.delete(k); },
    },
  };
}

test('legacy login forwards both __Host- session and legacy-cookie expiry headers', async () => {
  const request = new Request('https://attendsync-api.mondigozoren6.workers.dev/backend/login.php', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9' },
    body: JSON.stringify({ username: 'admin', password: SEED_PW }),
  });
  const res = await handleLegacy(request, mockEnv());
  assert.equal(res.status, 200);
  const body = await res.clone().json();
  assert.equal(body.success, true);

  const cookies = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : (typeof res.headers.getAll === 'function' ? res.headers.getAll('Set-Cookie') : [res.headers.get('set-cookie')]);
  assert.equal(cookies.length, 2, `expected 2 Set-Cookie headers, got: ${cookies.length}`);
  assert.match(cookies[0], /^__Host-as_session=/);
  assert.match(cookies[0], /Secure/);
  assert.match(cookies[1], /^as_session=;/);
  assert.match(cookies[1], /Max-Age=0/);
});

test('legacy logout forwards both cookie expiries and the cache purge', async () => {
  const { createSession, sessionCookieHeader } = await import('../src/core.js');
  const env = mockEnv();
  const { cookie, payload } = await createSession(env, { id: 107, role: 'Administrator' });
  const url = new URL('https://attendsync-api.mondigozoren6.workers.dev/backend/logout.php');
  const request = new Request(url, {
    method: 'POST',
    headers: { Cookie: `as_session=${cookie}`, 'X-CSRF-Token': payload.csrf },
  });
  const res = await handleLegacy(request, env);
  assert.equal(res.status, 200);
  const cookies = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : (typeof res.headers.getAll === 'function' ? res.headers.getAll('Set-Cookie') : [res.headers.get('set-cookie')]);
  assert.equal(cookies.length, 2, `expected 2 Set-Cookie headers, got: ${cookies.length}`);
  assert.ok(cookies.some((c) => /^__Host-as_session=;/.test(c) && /Max-Age=0/.test(c)));
  assert.ok(cookies.some((c) => /^as_session=;/.test(c) && /Max-Age=0/.test(c)));
  assert.match(String(res.headers.get('clear-site-data') || ''), /cache/i);
  // Sanity: the helper used for the legacy cookie is the documented one.
  assert.match(sessionCookieHeader(cookie, url), /; Secure/);
});
