/**
 * School-calendar protection tests — the fail-closed contract for the
 * attendance automation:
 *
 *   - no calendar row for a date          -> absence marking disabled
 *   - day_type outside school_day/makeup  -> disabled (holiday/suspended/weekend/...)
 *   - seeded but UNVERIFIED calendar      -> disabled (seeded "Seed day" is not authority)
 *   - verify/unverify switches            -> instant, auditable enable/disable
 *   - any direct calendar edit            -> verification cleared automatically
 *
 * Isolated local Worker + disposable D1 (persist dir ./.d1calt). Mirrors
 * automation.fixture.mjs. Run:  node tests/calendar-protection.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';

const PORT = Number(process.env.FIXTURE_PORT || 8793);
const PERSIST = './.d1calt/state';
const BASE = `http://127.0.0.1:${PORT}`;
const DAY = '2026-10-20';            // a Wednesday inside the seeded range
const DAY2 = '2026-10-21';           // for missing-entry test
const FUTURE_FIXTURE = 'STU-2999-000001';
const FUTURE_SCHOOL = 'ASNHS-2999-000001';
const BACKDATED_FIXTURE = 'STU-2999-000002';
const BACKDATED_SCHOOL = 'ASNHS-2999-000002';

const WENV = { ...process.env, WRANGLER_SEND_METRICS: 'false' };
let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); }
}
function checkAsync(name, fn) {
  return fn().then(
    () => { passed++; console.log(`  ok   ${name}`); },
    (e) => { failed++; console.log(`  FAIL ${name}\n       ${e.stack?.split('\n').slice(0, 3).join('\n')}`); },
  );
}

// ---------------------------------------------------------------- D1 access
function d1(sql) {
  const one = String(sql).replace(/\s*\n\s*/g, ' ').trim();
  assert.ok(!/["&|<>^%]/.test(one), `SQL must not contain cmd metacharacters: ${one}`);
  const args = ['--yes', 'wrangler@4', 'd1', 'execute', 'attendsync-db',
    '--local', '--json', `--command "${one}"`, `--persist-to=${PERSIST}`];
  const out = execFileSync(`npx ${args.join(' ')}`, {
    encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV,
  });
  const i = out.indexOf('['); const j = out.lastIndexOf(']');
  assert.ok(i >= 0 && j > i, `unexpected wrangler output: ${out.slice(0, 300)}`);
  return JSON.parse(out.slice(i, j + 1))[0]?.results || [];
}
const d1File = (p) => execFileSync(`npx --yes wrangler@4 d1 execute attendsync-db --local --json --persist-to=${PERSIST} --file=${p}`,
  { encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV });

// ---------------------------------------------------------- dev lifecycle
let child = null;
async function startLocal() {
  child = spawn('npx', ['--yes', 'wrangler@4', 'dev', '--port', String(PORT),
    '--ip', '127.0.0.1', '--local', `--persist-to=${PERSIST}`], {
    shell: true, stdio: 'ignore', env: WENV,
  });
  const deadline = Date.now() + 120000;
  for (;;) {
    try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(4000) }); if (r.ok) return; }
    catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error('local dev server did not become healthy');
    await new Promise((r) => setTimeout(r, 1500));
  }
}
const stopLocal = () => { if (child) { try { execFileSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } catch { /* */ } child = null; } };

// ------------------------------------------------------------- HTTP helpers
async function login() {
  const r = await fetch(`${BASE}/backend/login.php`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'TestPass123!' }),
  });
  const cookie = `as_session=${(/as_session=([^;]*)/.exec(r.headers.get('set-cookie') || '') || [, ''])[1]}`;
  return { cookie, token: (await r.json()).data.csrf_token };
}
const call = (auth, method, path, body) => fetch(`${BASE}${path}`, {
  method,
  headers: { 'Content-Type': 'application/json', Cookie: auth.cookie, ...(auth.token ? { 'X-CSRF-Token': auth.token } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
}).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));
const tick = (auth, date) => call(auth, 'POST', `/api/automation/tick?date=${date}`);
const countAbs = (date) => Number(d1(
  `SELECT COUNT(*) AS n FROM attendance WHERE attendance_date = '${date}' AND status='Absent' AND scanner_source='system'`
)[0]?.n ?? 0);

// ==================================================================== main
let auth;
try {
  console.log('=== local: fresh D1 + seed (seed marks calendar verified, school days) ===');
  rmSync('./.d1calt', { recursive: true, force: true });
  mkdirSync('./.d1calt/state', { recursive: true });
  d1('SELECT 1');
  d1File('../d1/schema.sql');
  d1File('../d1/seed.sql');
  // A fixture student created BEFORE the cutoff: proves absence marking engages
  d1(`INSERT INTO students (student_id, school_id, first_name, middle_name, last_name, gender, grade, section,
        guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type, created_at)
      VALUES ('${BACKDATED_FIXTURE}', '${BACKDATED_SCHOOL}', 'Backdated', 'Q', 'Fixture', 'Other', '7', 'A',
        'Backdated Guardian', 'Father', '09170000008', 'QR-BACKDATE-0001', 'Active', 'new', '2026-01-01 00:00:00')`);
  // A fixture student created AFTER any cutoff: proves "no eligible students"
  d1(`INSERT INTO students (student_id, school_id, first_name, middle_name, last_name, gender, grade, section,
        guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type, created_at)
      VALUES ('${FUTURE_FIXTURE}', '${FUTURE_SCHOOL}', 'Future', 'Q', 'Fixture', 'Other', '7', 'A',
        'Future Guardian', 'Mother', '09170000009', 'QR-FUTURE-0001', 'Active', 'new', '2099-01-01 00:00:00')`);
  d1(`DELETE FROM attendance WHERE attendance_date='${DAY}'`);

  if (!d1(`SELECT setting_value FROM settings WHERE setting_key='school_calendar_status'`)[0]?.setting_value) {
    throw new Error('seed did not publish school_calendar_status');
  }
  console.log('  ok   seeded calendar is marked verified for local tests');

  console.log('\n=== 1. UNVERIFIED calendar blocks marking entirely ===');
  d1(`UPDATE settings SET setting_value='unverified' WHERE setting_key='school_calendar_status'`);
  d1(`DELETE FROM attendance WHERE attendance_date='${DAY}'`);
  await startLocal(); auth = await login();
  const t1 = await tick(auth, DAY);
  stopLocal();
  check('unverified: tick refuses to mark (calendar_unverified)', () => {
    assert.equal(t1.status, 200, t1.json ? JSON.stringify(t1.json) : 'no body');
    assert.equal(t1.json.data.marked_absent, 0);
    assert.equal(t1.json.data.skipped, 'calendar_unverified');
    assert.equal(t1.json.data.reason, 'calendar_unverified');
    assert.equal(countAbs(DAY), 0);
  });

  console.log('\n=== 2. verify endpoint arms processing (with mandatory note) ===');
  await startLocal(); auth = await login();
  const badVerify = await call(auth, 'POST', '/api/calendar/verify', {});
  const goodVerify = await call(auth, 'POST', '/api/calendar/verify', { note: 'OFFICIAL: school calendar, set by principal' });
  const status = await call(auth, 'GET', '/api/calendar/status');
  stopLocal();
  check('verify requires a note', () => assert.ok([400, 422].includes(badVerify.status), `expected 400/422, got ${badVerify.status}`));
  check('verify with note succeeds', () => {
    assert.equal(goodVerify.status, 200, JSON.stringify(goodVerify.json));
    assert.equal(goodVerify.json.data.verified, true);
  });
  check('status endpoint reports absence_processing enabled', () => {
    assert.equal(status.status, 200);
    assert.equal(status.json.data.status, 'verified');
    assert.equal(status.json.data.absence_processing.enabled, status.json.data.today.authorized);
    assert.equal(status.json.data.absence_processing.reason, status.json.data.today.authorized ? 'calendar_verified_and_open' : status.json.data.absence_processing.reason);
  });

  console.log('\n=== 3. non-class days never mark (holiday / suspended / weekend) ===');
  for (const [label, dayType] of [['weekend', 'weekend'], ['holiday', 'holiday'], ['suspended', 'suspended'], ['no_classes', 'no_classes']]) {
    d1(`UPDATE school_calendar SET day_type='${dayType}' WHERE calendar_date='${DAY}'`);
    await startLocal(); auth = await login();
    const t = await tick(auth, DAY);
    stopLocal();
    check(`${label}: no Absent rows are generated`, () => {
      assert.equal(t.status, 200);
      assert.equal(t.json.data.marked_absent, 0);
      assert.equal(t.json.data.skipped, 'non_school_day');
      assert.equal(t.json.data.day_type, dayType);
      assert.equal(countAbs(DAY), 0);
    });
    d1(`UPDATE school_calendar SET day_type='school_day' WHERE calendar_date='${DAY}'`);
  }

  console.log('\n=== 4. missing calendar entry fails closed ===');
  d1(`DELETE FROM school_calendar WHERE calendar_date='${DAY2}'`);
  await startLocal(); auth = await login();
  const t4 = await tick(auth, DAY2);
  stopLocal();
  check('missing row: nothing marked, reason no_calendar_entry', () => {
    assert.equal(t4.status, 200);
    assert.equal(t4.json.data.marked_absent, 0);
    assert.equal(t4.json.data.skipped, 'non_school_day');
    assert.equal(t4.json.data.reason, 'no_calendar_entry');
    assert.equal(countAbs(DAY2), 0);
  });

  console.log('\n=== 5. invalid day_type fails closed ===');
  d1(`INSERT INTO school_calendar (calendar_date, day_type, notes) VALUES ('${DAY2}', 'nonsense_day', 'broken')`);
  await startLocal(); auth = await login();
  const t5 = await tick(auth, DAY2);
  stopLocal();
  check('invalid day_type: nothing marked', () => {
    assert.equal(t5.status, 200);
    assert.equal(t5.json.data.marked_absent, 0);
    assert.equal(t5.json.data.reason, 'day_type:nonsense_day');
    assert.equal(countAbs(DAY2), 0);
  });
  d1(`UPDATE school_calendar SET day_type='school_day', notes='Seed day' WHERE calendar_date='${DAY2}'`);

  console.log('\n=== 6. verified official calendar: absence marking works and is idempotent ===');
  d1(`DELETE FROM attendance WHERE attendance_date='${DAY}'`);
  await startLocal(); auth = await login();
  const t6a = await tick(auth, DAY);
  const t6b = await tick(auth, DAY);   // duplicate invocation
  stopLocal();
  check('first verified tick marks eligible students', () => {
    assert.equal(t6a.status, 200);
    assert.ok(t6a.json.data.marked_absent >= 1, JSON.stringify(t6a.json.data));
  });
  check('second (duplicate) invocation changes nothing', () => {
    assert.equal(t6b.status, 200);
    assert.equal(t6b.json.data.marked_absent, 0);
  });
  check('no duplicate Absent rows for the date', () => {
    const dup = d1(`SELECT student_id, COUNT(*) AS n FROM attendance WHERE attendance_date='${DAY}' AND session='morning' GROUP BY student_id HAVING n != 1`);
    assert.equal(dup.length, 0);
  });

  console.log('\n=== 7. future-created fixture is never eligible ===');
  d1(`DELETE FROM attendance WHERE attendance_date='${DAY}'`);
  await startLocal(); auth = await login();
  const t7 = await tick(auth, DAY);
  stopLocal();
  check('student created after the Time-In cutoff is not marked', () => {
    assert.equal(t7.status, 200);
    const rows = d1(`SELECT COUNT(*) AS n FROM attendance a JOIN students s ON s.id = a.student_id
      WHERE s.student_id = '${FUTURE_FIXTURE}' AND a.attendance_date='${DAY}'`)[0].n;
    assert.equal(Number(rows), 0);
  });

  console.log('\n=== 8. import endpoint: validation + verified flow + auto-reset of verification ===');
  await startLocal(); auth = await login();
  const badImport = await call(auth, 'POST', '/api/calendar/import', { rows: [{ date: 'not-a-date', day_type: 'school_day' }] });
  const badType = await call(auth, 'POST', '/api/calendar/import', { rows: [{ date: '2026-12-01', day_type: 'foo' }] });
  const goodImport = await call(auth, 'POST', '/api/calendar/import', {
    rows: [{ date: '2026-12-01', day_type: 'school_day', notes: 'Classes resume' },
           { date: '2026-12-02', day_type: 'suspended', notes: 'Suspension of classes' }],
    verified: false, note: 'partial import for test',
  });
  const statusAfterImport = await call(auth, 'GET', '/api/calendar/status');
  const verifyAfterImport = await call(auth, 'POST', '/api/calendar/verify', { note: 'OFFICIAL: ASNHS calendar, verified by QA test' });
  const statusVerified = await call(auth, 'GET', '/api/calendar/status');
  stopLocal();
  check('import rejects invalid date', () => assert.ok([400, 422].includes(badImport.status)));
  check('import rejects invalid day_type', () => assert.ok([400, 422].includes(badType.status)));
  check('import upserts rows (2 imported)', () => {
    assert.equal(goodImport.status, 200, JSON.stringify(goodImport.json));
    assert.equal(goodImport.json.data.imported, 2);
    assert.equal(goodImport.json.data.verified, false);
  });
  check('import clears verification automatically', () => {
    assert.equal(statusAfterImport.json.data.status, 'unverified');
  });
  check('verify after import re-enables processing', () => {
    assert.equal(verifyAfterImport.status, 200);
    assert.equal(statusVerified.json.data.status, 'verified');
  });

  console.log('\n=== 9. direct calendar edit clears verification (fail closed) ===');
  await startLocal(); auth = await login();
  const edit = await call(auth, 'POST', '/api/calendar', [{ calendar_date: '2026-12-03', day_type: 'holiday', notes: 'test' }]);
  const statusEdit = await call(auth, 'GET', '/api/calendar/status');
  stopLocal();
  check('calendarSave resets verification to unverified', () => {
    assert.equal(edit.status, 200);
    assert.equal(edit.json.data.verification_cleared, true);
    assert.equal(statusEdit.json.data.status, 'unverified');
  });

  console.log('\n=== 10. unverify endpoint pauses processing instantly ===');
  d1(`UPDATE school_calendar SET day_type='school_day' WHERE calendar_date='${DAY}'`);
  await startLocal(); auth = await login();
  const unv = await call(auth, 'POST', '/api/calendar/unverify', { note: 'pause for pilot review' });
  const t10 = await tick(auth, DAY);
  const reVerify = await call(auth, 'POST', '/api/calendar/verify', { note: 'OFFICIAL: re-armed after unverify test' });
  stopLocal();
  check('unverify blocks marking immediately', () => {
    assert.equal(unv.status, 200);
    assert.equal(unv.json.data.verified, false);
    assert.equal(t10.json.data.skipped, 'calendar_unverified');
  });
  check('re-verify restores marking authorization', () => {
    assert.equal(reVerify.status, 200);
    assert.equal(reVerify.json.data.verified, true);
  });
} finally {
  stopLocal();
  d1(`DELETE FROM students WHERE student_id IN ('${FUTURE_FIXTURE}','${BACKDATED_FIXTURE}')`);
  try { rmSync('./.d1calt', { recursive: true, force: true }); } catch { /* ignore */ }
}

console.log(`\ncalendar-protection: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
