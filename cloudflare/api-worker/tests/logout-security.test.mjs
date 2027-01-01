/**
 * Logout / session / authorization security regression (real local Worker + D1).
 *
 * Covers the requested matrix:
 *  1-3  logged-out cookies cannot reach Admin, Teacher or Guard surfaces
 *  4    logged-out cookie cannot reach protected APIs (incl. legacy)
 *  6    old session cookie cannot be reused after logout
 *  7    the same cookie is dead for every tab (shared cookie)
 *  8    Teacher cannot perform Admin operations
 *  9    Guard cannot reach student/admin endpoints
 * 10    Teacher cannot read another section's student/risk/learner data
 * 11    CSRF is enforced on mutations
 * 12    tampered/invalid sessions are rejected (expiry is unit-tested)
 * Plus cookie-expiry attributes, no-store headers and the durable revocation marker.
 *
 * Browser Back/BFCache restoration is the client-side half and is verified in the
 * browser (see the security report); this suite proves the server authority.
 *
 * Run: node tests/logout-security.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';

const PORT = Number(process.env.LOGOUT_PORT || 8799);
const PERSIST = process.env.D1_PERSIST || './.d1logout/state';
const BASE = `http://127.0.0.1:${PORT}`;
const WENV = { ...process.env, WRANGLER_SEND_METRICS: 'false' };

let passed = 0; let failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); }
}

function d1(sql) {
  const one = String(sql).replace(/\s*\n\s*/g, ' ').trim();
  assert.ok(!/["&|<>^%]/.test(one), `SQL must not contain cmd metacharacters: ${one}`);
  const out = execFileSync(`npx --yes wrangler@4 d1 execute attendsync-db --local --json --command "${one}" --persist-to=${PERSIST}`,
    { encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV });
  const i = out.indexOf('['); const j = out.lastIndexOf(']');
  return JSON.parse(out.slice(i, j + 1))[0]?.results || [];
}
const d1File = (p) => execFileSync(`npx --yes wrangler@4 d1 execute attendsync-db --local --json --persist-to=${PERSIST} --file=${p}`,
  { encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV });

let child = null;
async function startLocal() {
  child = spawn('npx', ['--yes', 'wrangler@4', 'dev', '--port', String(PORT), '--ip', '127.0.0.1',
    '--local', `--persist-to=${PERSIST}`, '--var', 'ENVIRONMENT:staging'],
  { shell: true, stdio: 'ignore', env: WENV });
  const deadline = Date.now() + 180000;
  for (;;) {
    try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(4000) }); if (r.ok) return; } catch { /* not up */ }
    if (Date.now() > deadline) throw new Error('local dev server did not become healthy');
    await new Promise((r) => setTimeout(r, 1500));
  }
}
const stopLocal = () => { if (child) { try { execFileSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } catch { /* */ } child = null; } };

const setCookies = (res) => (typeof res.headers.getSetCookie === 'function'
  ? res.headers.getSetCookie()
  : [res.headers.get('set-cookie') || '']).filter(Boolean);

async function loginAs(username) {
  const res = await fetch(`${BASE}/backend/login.php`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: 'TestPass123!' }),
  });
  const body = await res.json();
  const raw = setCookies(res).find((c) => c.startsWith('as_session=')) || '';
  const cookie = `as_session=${(/as_session=([^;]*)/.exec(raw) || [, ''])[1]}`;
  return { res, body, raw, cookie, token: body?.data?.csrf_token || '' };
}
const auth = (a, method, path, body, extra = {}) => fetch(`${BASE}${path}`, {
  method,
  headers: { 'Content-Type': 'application/json', Cookie: a.cookie, ...(a.token ? { 'X-CSRF-Token': a.token } : {}), ...extra },
  body: body === undefined ? undefined : JSON.stringify(body),
});

try {
  console.log('=== logout security suite: fresh disposable D1 + local Worker ===');
  rmSync(PERSIST, { recursive: true, force: true });
  mkdirSync(PERSIST, { recursive: true });
  d1('SELECT 1');
  d1File('../d1/schema.sql');
  d1File('../d1/seed.sql');
  // Cross-section fixture (8/B) for the Teacher scope checks.
  d1(`INSERT INTO students (student_id, school_id, first_name, last_name, gender, grade, section,
        guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type)
      VALUES ('STU-SEC-8B', 'ASNHS-SEC-8B', 'Cross', 'Section', 'Female', '8', 'B',
        'Guardian X', 'Mother', '09170000009', 'QR-SEC-8B', 'Active', 'new')`);
  const crossId = d1("SELECT id FROM students WHERE student_id = 'STU-SEC-8B'")[0]?.id;
  await startLocal();

  // ================= Administrator =================
  const admin = await loginAs('admin');
  check('login succeeds and issues an HttpOnly SameSite=Lax session cookie', () => {
    assert.equal(admin.res.status, 200);
    assert.equal(admin.body.success, true);
    assert.ok(admin.token, 'csrf token issued');
    assert.match(admin.raw, /HttpOnly/i);
    assert.match(admin.raw, /SameSite=Lax/i);
    assert.match(admin.raw, /Path=\//i);
  });
  const meBefore = await fetch(`${BASE}/api/session`, { headers: { Cookie: admin.cookie } });
  check('GET /api/session is 200 before logout', () => assert.equal(meBefore.status, 200));
  const usersBefore = await fetch(`${BASE}/api/users`, { headers: { Cookie: admin.cookie } });
  check('protected Admin API is 200 before logout', () => assert.equal(usersBefore.status, 200));
  const noCsrf = await fetch(`${BASE}/api/notifications/read`, { method: 'POST', headers: { Cookie: admin.cookie, 'Content-Type': 'application/json' }, body: '{"id":1}' });
  check('CSRF is enforced on mutations (missing token -> 403)', () => assert.equal(noCsrf.status, 403));

  const logoutRes = await auth(admin, 'POST', '/api/logout', {});
  const logoutCookie = setCookies(logoutRes).find((c) => c.startsWith('as_session=')) || '';
  check('logout expires the cookie with matching attributes', () => {
    assert.equal(logoutRes.status, 200);
    assert.match(logoutCookie, /Max-Age=0/i);
    assert.match(logoutCookie, /Expires=Thu, 01 Jan 1970/i);
    assert.match(logoutCookie, /HttpOnly/i);
    assert.match(logoutCookie, /SameSite=Lax/i);
    assert.match(logoutCookie, /Path=\//i);
  });
  check('logout asks the browser to purge cached responses', () => {
    assert.match(String(logoutRes.headers.get('clear-site-data') || ''), /cache/i);
  });
  const meAfter = await fetch(`${BASE}/api/session`, { headers: { Cookie: admin.cookie } });
  check('old cookie cannot read /api/session after logout', () => assert.equal(meAfter.status, 401));
  const usersAfter = await fetch(`${BASE}/api/users`, { headers: { Cookie: admin.cookie } });
  check('old cookie cannot read a protected Admin API after logout', () => assert.equal(usersAfter.status, 401));
  const mutAfter = await fetch(`${BASE}/api/notifications/read`, {
    method: 'POST', headers: { Cookie: admin.cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': admin.token }, body: '{"id":1}',
  });
  check('old cookie cannot mutate after logout', () => assert.equal(mutAfter.status, 401));
  const legacyAfter = await fetch(`${BASE}/backend/attendance_api.php?action=get_grades`, { headers: { Cookie: admin.cookie } });
  check('old cookie cannot use a legacy protected endpoint after logout', () => assert.equal(legacyAfter.status, 401));
  const tampered = admin.cookie.slice(0, -2) + (admin.cookie.endsWith('AA') ? 'BB' : 'AA');
  const tamperedRes = await fetch(`${BASE}/api/session`, { headers: { Cookie: tampered } });
  check('tampered cookie is rejected', () => assert.equal(tamperedRes.status, 401));
  const noCookie = await fetch(`${BASE}/api/users`);
  check('no cookie is rejected on a protected API', () => assert.equal(noCookie.status, 401));
  const shell = await fetch(`${BASE}/`);
  check('HTML shell is served no-store', () => assert.match(String(shell.headers.get('cache-control') || ''), /no-store/i));
  const api = await fetch(`${BASE}/api/health`);
  check('API response is served no-store', () => assert.match(String(api.headers.get('cache-control') || ''), /no-store/i));
  const logoutAgain = await fetch(`${BASE}/api/logout`, { method: 'POST' });
  check('logout without a session is still 200', () => assert.equal(logoutAgain.status, 200));
  const rev = d1('SELECT COUNT(*) AS n FROM session_revocations');
  check('a durable revocation marker was written', () => assert.ok(Number(rev[0]?.n) >= 1));

  // ================= Teacher =================
  const teacher = await loginAs('teacher1');
  check('teacher login succeeds', () => assert.equal(teacher.body.success, true));
  const tUsers = await auth(teacher, 'GET', '/api/users');
  check('Teacher cannot list users (Admin operation)', () => assert.equal(tUsers.status, 403));
  const tCreate = await auth(teacher, 'POST', '/api/users', { username: 'x1', password: 'abcdefgh', first_name: 'X', last_name: 'Y', role: 'Teacher', grade: '7', section: 'A' });
  check('Teacher cannot create users (Admin operation)', () => assert.equal(tCreate.status, 403));
  const tSettings = await auth(teacher, 'GET', '/api/settings');
  check('Teacher cannot read Admin settings', () => assert.equal(tSettings.status, 403));
  const tOwn = await auth(teacher, 'GET', '/api/students/1');
  check('Teacher can read a student in their own class', () => assert.equal(tOwn.status, 200));
  const tCross = await auth(teacher, 'GET', `/api/students/${crossId}`);
  check('Teacher cannot read another section student (IDOR)', () => assert.equal(tCross.status, 403));
  const tRiskCross = await auth(teacher, 'GET', `/api/risk/student/${crossId}`);
  check('Teacher cannot read another section risk data', () => assert.equal(tRiskCross.status, 403));
  const tLearnCross = await auth(teacher, 'GET', `/api/students/${crossId}/learner-status`);
  check('Teacher cannot read another section learner status', () => assert.equal(tLearnCross.status, 403));
  const tInterv = await auth(teacher, 'POST', '/api/risk/interventions', { student_id: crossId, reason: 'x' });
  check('Teacher cannot create an intervention for another section', () => assert.equal(tInterv.status, 403));
  const tOut = await auth(teacher, 'POST', '/api/logout', {});
  check('teacher logout is 200', () => assert.equal(tOut.status, 200));
  const tDead = await fetch(`${BASE}/api/session`, { headers: { Cookie: teacher.cookie } });
  check('teacher old cookie is dead after logout (multi-tab shared cookie)', () => assert.equal(tDead.status, 401));

  // ================= Guard =================
  const guard = await loginAs('guard1');
  check('guard login succeeds', () => assert.equal(guard.body.success, true));
  const gStudents = await auth(guard, 'GET', '/api/students');
  check('Guard cannot access the student registry', () => assert.equal(gStudents.status, 403));
  const gUsers = await auth(guard, 'GET', '/api/users');
  check('Guard cannot access user administration', () => assert.equal(gUsers.status, 403));
  const gSettings = await auth(guard, 'GET', '/api/settings');
  check('Guard cannot access Admin settings', () => assert.equal(gSettings.status, 403));
  const gLog = await auth(guard, 'GET', '/api/attendance/log?period=today');
  check('Guard can access the permitted gate log', () => assert.equal(gLog.status, 200));
  const gScan = await auth(guard, 'POST', '/api/attendance/scan', {});
  check('Guard scan route is allowed (not 403; invalid body is a 4xx/2xx)', () => assert.notEqual(gScan.status, 403));
  const gOut = await auth(guard, 'POST', '/api/logout', {});
  check('guard logout is 200', () => assert.equal(gOut.status, 200));
  const gDead = await fetch(`${BASE}/api/session`, { headers: { Cookie: guard.cookie } });
  check('guard old cookie is dead after logout', () => assert.equal(gDead.status, 401));
} catch (e) {
  failed++;
  console.log(`\nFATAL: ${e.stack || e}`);
} finally {
  stopLocal();
}
console.log(`\nlogout security suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
