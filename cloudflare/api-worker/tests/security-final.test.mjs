/**
 * Final security verification (gap closure 2026-12-15, section 5).
 * Exercises the REAL router + legacy dispatcher + Worker entrypoint with an
 * in-memory mock DB (no network): Guard allowlists, legacy GET-mutation
 * refusal, cross-class teacher scope, unauthenticated rejection, and the
 * hardened response headers (CSP/HSTS/Permissions-Policy).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/core.js';
import { handleApi } from '../src/router.js';
import { handleLegacy } from '../src/legacy.js';
import worker from '../index.js';

const SECRET = 'unit-test-secret-key-2026';

function fakeDb(firstValue = null) {
  const bound = {
    async first() { return firstValue; },
    async all() { return { results: [] }; },
    async run() { return { success: true, meta: { last_row_id: 1 } }; },
  };
  return {
    prepare() {
      return {
        bind() { return bound; },
        ...bound,
      };
    },
  };
}
async function envWith(user) {
  const env = { SESSION_SECRET: SECRET, ENVIRONMENT: 'staging', DB: fakeDb() };
  if (!user) return { env, cookie: '' };
  const { cookie } = await createSession(env, user);
  return { env, cookie: `as_session=${cookie}`, csrf: null };
}
async function sessionFor(user) {
  const env = { SESSION_SECRET: SECRET, ENVIRONMENT: 'staging', DB: fakeDb() };
  const { cookie, payload } = await createSession(env, user);
  return { env, cookie: `as_session=${cookie}`, csrf: payload.csrf };
}
const ADMIN = { id: 1, role: 'Administrator' };
const TEACHER = { id: 2, role: 'Teacher', grade: '7', section: 'A' };
const GUARD = { id: 3, role: 'Guard' };

test('Guard is refused reports/exports/students at the router allowlist (403)', async () => {
  const { env, cookie } = await sessionFor(GUARD);
  for (const path of ['/api/reports/sf2?grade=7&section=A', '/api/reports/students', '/api/students', '/api/users', '/api/settings', '/api/risk/students', '/api/attendance/matrix?month=11&year=2026']) {
    const res = await handleApi(new Request(`https://x${path}`, { headers: { Cookie: cookie } }), env);
    assert.equal(res.status, 403, `${path} must 403 for Guard, got ${res.status}`);
  }
});

test('Guard scan path reaches the handler (unknown QR -> 404, not allowlist 403)', async () => {
  const { env, cookie, csrf } = await sessionFor(GUARD);
  const res = await handleApi(new Request('https://x/api/attendance/scan', {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
    body: JSON.stringify({ qr_code: 'STU-2099-UNKNOWN' }),
  }), env);
  assert.equal(res.status, 404);
  assert.match(await res.text(), /Student not found/);
});

test('Teacher cross-class scope is refused server-side (403)', async () => {
  const { env, cookie } = await sessionFor(TEACHER);
  const res = await handleApi(new Request('https://x/api/students?grade=9&section=B', { headers: { Cookie: cookie } }), env);
  assert.equal(res.status, 403);
});

test('legacy destructive actions refuse GET with 405 (admin session)', async () => {
  const { env, cookie } = await sessionFor(ADMIN);
  for (const path of [
    '/backend/student_api.php?action=delete&id=1',
    '/backend/user_api.php?action=delete&id=2',
    '/backend/user_api.php?action=reset_password&id=2',
    '/backend/approval_api.php?action=approve',
    '/backend/settings_api.php?action=backup',
    '/backend/settings_api.php?action=clear_student_data',
    '/backend/recent_imports.php?action=clear',
  ]) {
    const res = await handleLegacy(new Request(`https://x${path}`, { headers: { Cookie: cookie } }), env);
    assert.equal(res.status, 405, `${path} must 405 on GET, got ${res.status}`);
  }
});

test('Guard legacy surfaces beyond scan/log/notifications are 403', async () => {
  const { env, cookie } = await sessionFor(GUARD);
  for (const path of [
    '/backend/students.php?limit=5',
    '/backend/export_students.php',
    '/backend/sf2_excel_export.php?grade=7&section=A',
    '/backend/risk_api.php?action=get_students_risk',
    '/backend/settings_api.php?action=get',
    '/backend/user_api.php?action=list',
  ]) {
    const res = await handleLegacy(new Request(`https://x${path}`, { headers: { Cookie: cookie } }), env);
    assert.equal(res.status, 403, `${path} must 403 for Guard, got ${res.status}`);
  }
});

test('unauthenticated modern + legacy requests are 401', async () => {
  const { env } = await envWith(null);
  const a = await handleApi(new Request('https://x/api/students'), env);
  assert.equal(a.status, 401);
  const l = await handleLegacy(new Request('https://x/backend/students.php?limit=5'), env);
  assert.equal(l.status, 401);
});

test('mutating request without CSRF token is refused (403) on modern API', async () => {
  const { env, cookie } = await sessionFor(ADMIN);
  const res = await handleApi(new Request('https://x/api/settings', {
    method: 'PUT', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: '{}',
  }), env);
  assert.equal(res.status, 403);
});

test('Worker entrypoint sets CSP / HSTS / Permissions-Policy / nosniff on HTTPS', async () => {
  const env = { SESSION_SECRET: SECRET, DB: fakeDb({ x: 1 }), ASSETS: null };
  const res = await worker.fetch(new Request('https://attendsync.example/api/health'), env);
  assert.equal(res.status, 200);
  const csp = res.headers.get('content-security-policy') || '';
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /frame-ancestors 'self'/);
  assert.match(res.headers.get('strict-transport-security') || '', /max-age=31536000/);
  assert.match(res.headers.get('permissions-policy') || '', /camera=\(self\)/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN');
});
