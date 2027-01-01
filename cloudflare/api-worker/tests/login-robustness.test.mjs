/**
 * Regression tests for the login robustness fixes.
 * No network, no real D1 — uses an in-memory mock DB.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { handleLogin } from '../src/auth.js';

function makeDb({ user = null, throwOnSelect = false, throwOnUpdate = false } = {}) {
  return {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (throwOnSelect) throw new Error('D1 row-read quota exceeded (7500)');
              return user;
            },
            async run() {
              if (throwOnUpdate) throw new Error('D1 write failed');
              return { success: true };
            },
            async all() { return { results: [] }; }
          };
        }
      };
    }
  };
}

function makeRequest(body) {
  return new Request('https://example.com/backend/login.php', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const ENV_BASE = { SESSION_SECRET: 'unit-test-secret-key' };

test('login with a null password hash returns 401, not 500', async () => {
  const env = { ...ENV_BASE, DB: makeDb({ user: { id: 1, username: 'u', first_name: 'U', last_name: 'X', password: null, role: 'Administrator', grade: null, section: null } }) };
  const res = await handleLogin(env, makeRequest({ username: 'u', password: 'anything' }));
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.equal(body.success, false);
  assert.equal(body.message, 'Invalid username or password.');
});

test('login with an undefined password hash returns 401, not 500', async () => {
  const env = { ...ENV_BASE, DB: makeDb({ user: { id: 2, username: 'u2', first_name: 'U', last_name: 'X', password: undefined, role: 'Teacher', grade: '7', section: 'A' } }) };
  const res = await handleLogin(env, makeRequest({ username: 'u2', password: 'anything' }));
  assert.equal(res.status, 401);
});

test('login returns a safe 503 when the user lookup throws (D1 quota/connectivity)', async () => {
  const env = { ...ENV_BASE, DB: makeDb({ throwOnSelect: true }) };
  const res = await handleLogin(env, makeRequest({ username: 'u', password: 'anything' }));
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.success, false);
  assert.match(body.message, /try again/i);
  assert.ok(!/quota|7500|D1/i.test(body.message), 'must not leak infra details');
});

test('login succeeds even when last_login UPDATE throws (non-fatal)', async () => {
  const hash = await bcrypt.hash('secret123', 10);
  const env = { ...ENV_BASE, DB: makeDb({ user: { id: 3, username: 'ok', first_name: 'O', last_name: 'K', password: hash, role: 'Administrator', grade: null, section: null }, throwOnUpdate: true }) };
  const res = await handleLogin(env, makeRequest({ username: 'ok', password: 'secret123' }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.success, true);
  assert.ok(body.data.csrf_token);
});

test('login rejects wrong password with uniform 401', async () => {
  const hash = await bcrypt.hash('secret123', 10);
  const env = { ...ENV_BASE, DB: makeDb({ user: { id: 4, username: 'ok2', first_name: 'O', last_name: 'K', password: hash, role: 'Guard', grade: null, section: null } }) };
  const res = await handleLogin(env, makeRequest({ username: 'ok2', password: 'wrong' }));
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.equal(body.message, 'Invalid username or password.');
});

test('login rejects missing credentials with 400', async () => {
  const env = { ...ENV_BASE, DB: makeDb({}) };
  const res = await handleLogin(env, makeRequest({ username: '', password: '' }));
  assert.equal(res.status, 400);
});