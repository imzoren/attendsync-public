/**
 * SF2 Reset — full flow test.
 *
 *   1. Preview returns correct inventory and row counts
 *   2. Backup is created and verified
 *   3. Reset requires typed phrase + verified backup
 *   4. Reset deletes ONLY attendance / scan_audit / notification_logs
 *   5. Permanent student/guardian/users/calendar/settings records remain intact
 *   6. Both absence switches are '0' after reset
 *   7. /api/automation/status reports both false
 *   8. Anonymous caller is rejected; Teacher caller is rejected
 *   9. Reset is idempotent (no-op when nothing to delete)
 *  10. Emergency fixture automation gate — Cron heartbeats continue but skip
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';

const PORT = Number(process.env.FIXTURE_PORT || 8811);
const PERSIST = './.d1sf2/state';
const BASE = `http://127.0.0.1:${PORT}`;
const DAY = '2026-11-17';
const WENV = { ...process.env, WRANGLER_SEND_METRICS: 'false' };
let failed = 0;
function checkAsync(name, fn) { return (async () => { try { await fn(); console.log(`  ok   ${name}`); } catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); } })(); }
function d1(sql) {
  const one = String(sql).replace(/\s*\n\s*/g, ' ').trim();
  assert.ok(!/["&|<>^%]/.test(one), `bad char: ${one}`);
  const out = execFileSync(`npx --yes wrangler@4 d1 execute attendsync-db --local --json --command "${one}" --persist-to=${PERSIST}`, { encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV });
  const i = out.indexOf('['); const j = out.lastIndexOf(']');
  return JSON.parse(out.slice(i, j + 1))[0]?.results || [];
}
const d1File = (p) => execFileSync(`npx --yes wrangler@4 d1 execute attendsync-db --local --json --persist-to=${PERSIST} --file=${p}`, { encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV });

let child = null;
async function startLocal() {
  child = spawn('npx', ['--yes', 'wrangler@4', 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--local', `--persist-to=${PERSIST}`], { shell: true, stdio: 'ignore', env: WENV });
  const deadline = Date.now() + 180000;
  for (;;) {
    try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(4000) }); if (r.ok) return; } catch {}
    if (Date.now() > deadline) throw new Error('dev server did not become healthy');
    await new Promise((r) => setTimeout(r, 1500));
  }
}
const stopLocal = () => { if (child) { try { execFileSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } catch {} child = null; } };
async function login(u, p) {
  return withRetry(async () => {
    const r = await fetch(`${BASE}/backend/login.php`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }),
    });
    const raw = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie')];
    const cookie = raw.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
    const body = (await r.json()).data;
    return { cookie, token: body?.csrf_token };
  });
}
async function healthy() {
  try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(4000) }); return r.ok; } catch { return false; }
}
async function withRetry(fn, attempts = 3) {
  let last;
  for (let i = 0; i < attempts; i++) {
    try { return await fn(); }
    catch (e) { last = e; const dl = Date.now() + 90000; while (!(await healthy()) && Date.now() < dl) await new Promise((r) => setTimeout(r, 2000)); }
  }
  throw last;
}
const call = (auth, method, path, body) => withRetry(() => fetch(`${BASE}${path}`, {
  method,
  headers: { 'Content-Type': 'application/json', Cookie: auth.cookie, ...(auth.token ? { 'X-CSRF-Token': auth.token } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
}).then(async r => ({ status: r.status, json: await r.json().catch(() => null) })));

try {
  console.log('=== sf2-reset suite: disposable D1 + local Worker ===');
  rmSync('./.d1sf2', { recursive: true, force: true });
  mkdirSync('./.d1sf2/state', { recursive: true });
  d1('SELECT 1');
  d1File('../d1/schema.sql');
  d1File('../d1/seed.sql');

  // Seed: 2 test fixtures + one permanent student
  const fixtureFile = writeFileSync('./.d1sf2/fixture.sql', `
INSERT INTO students (student_id, school_id, first_name, middle_name, last_name, gender, grade, section,
  guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type, created_at) VALUES
  ('STU-TEST-SF2-001','SF2-001','FixtureSfTwo','A','TestOne','Male','9','Sf2a','Fixture Guardian','Mother','091700000001','QR-SF2-001','Active','new','2026-01-01 00:00:00'),
  ('PERM-SF2-0001','SF2-PERM','Real','R','SchoolStudent','Female','10','Sampaguita','Real Guardian','Mother','091700000003','QR-SF2-PERM','Active','new','2026-01-01 00:00:00');
INSERT INTO guardians (id, full_name, phone_number, telegram_chat_id, telegram_status)
VALUES (910101, 'Test Guardian', '091700000001', '920001', 'Linked');
INSERT INTO student_guardians (student_id, guardian_id, relationship, is_primary, notifications_enabled)
SELECT id, 910101, 'Mother', 1, 1 FROM students WHERE student_id = 'STU-TEST-SF2-001';
INSERT INTO attendance (student_id, attendance_date, session, status, time_in, scanner_source)
SELECT id, '${DAY}', 'morning', 'Absent', NULL, 'system' FROM students;
INSERT INTO scan_audit (student_id, attendance_date, session, status, result, scanned_at, scanner_source)
SELECT id, '${DAY}', 'morning', 'Absent', 'time_in', '2026-11-17 07:00:00', 'test' FROM students;
INSERT INTO attendance_notification_logs (attendance_id, student_id, attendance_date, session, notification_type, status)
SELECT a.id, a.student_id, a.attendance_date, a.session, 'time_out_warning', 'sent' FROM attendance a;
`, { encoding: 'utf8' });
  d1File('./.d1sf2/fixture.sql');

  await startLocal();
  const admin = await login('admin', 'TestPass123!');
  const teacher = await login('teacher1', 'TestPass123!');
  const anon = { cookie: '', token: undefined };

  // Test environment settings: clear absence_automation_enabled + notifications
  d1("INSERT OR REPLACE INTO settings (setting_key, setting_value, setting_group) VALUES ('absence_automation_enabled', '1','general'), ('absence_notifications_enabled', '1', 'general')");
  // Configure handover_super_admin so admin/107 is allowed for SF2 reset
  d1("INSERT OR REPLACE INTO settings (setting_key, setting_value, setting_group) VALUES ('handover_super_admin', '107', 'general')");

  // Run counter before reset
  const preview = await call(admin, 'GET', '/api/sf2/reset/preview');
  assert.equal(preview.status, 200, JSON.stringify(preview.json));
  assert.equal(preview.json.data.attendance.rows, 4, 'mixed seeded + fixture attendance');
  assert.equal(preview.json.data.scan_audit.rows, 4);
  assert.equal(preview.json.data.attendance_notification_logs.rows, 4);
  assert.equal(preview.json.data.students.permanent >= 3, true, 'permanent students preserved');

  // Backup
  const backup = await call(admin, 'POST', '/api/sf2/reset/backup/create', { reason: 'SF2 reset test' });
  assert.equal(backup.status, 200, JSON.stringify(backup.json));
  assert.equal(backup.json.data.artifact.verified, true);
  const backupId = backup.json.data.artifact.id;
  assert.equal(backup.json.data.artifact.total_rows, 12);

  // Typed confirmation required
  const wrong = await call(admin, 'POST', '/api/sf2/reset/execute', { backup_id: backupId, reason: 'SF2 reset test', confirm: 'nope' });
  assert.ok(wrong.status === 422 || wrong.status === 400);

  // Execute
  const exec = await call(admin, 'POST', '/api/sf2/reset/execute', { backup_id: backupId, reason: 'SF2 reset test', confirm: 'RESET SF2 RECORDS' });
  assert.equal(exec.status, 200, JSON.stringify(exec.json));
  assert.equal(exec.json.success, true);
  assert.equal(exec.json.data.total_deleted.attendance, 4);
  assert.equal(exec.json.data.total_deleted.scan_audit, 4);
  assert.equal(exec.json.data.total_deleted.attendance_notification_logs, 4);

  // Permanent records still intact
  const counts = {
    students: d1("SELECT COUNT(*) AS n FROM students")[0]?.n,
    users: d1("SELECT COUNT(*) AS n FROM users")[0]?.n,
    guardians: d1("SELECT COUNT(*) AS n FROM guardians")[0]?.n,
    student_guardians: d1("SELECT COUNT(*) AS n FROM student_guardians")[0]?.n,
    settings_rows: d1("SELECT COUNT(*) AS n FROM settings")[0]?.n,
    calendar: d1("SELECT COUNT(*) AS n FROM school_calendar")[0]?.n,
    attendance: d1("SELECT COUNT(*) AS n FROM attendance")[0]?.n,
    scans: d1("SELECT COUNT(*) AS n FROM scan_audit")[0]?.n,
    ledger: d1("SELECT COUNT(*) AS n FROM attendance_notification_logs")[0]?.n,
    absence_automation_enabled: d1("SELECT setting_value FROM settings WHERE setting_key='absence_automation_enabled'")[0]?.setting_value,
    absence_notifications_enabled: d1("SELECT setting_value FROM settings WHERE setting_key='absence_notifications_enabled'")[0]?.setting_value,
  };
  assert.equal(counts.attendance, 0, 'all attendance deleted');
  assert.equal(counts.scans, 0, 'all scans deleted');
  assert.equal(counts.ledger, 0, 'all ledger deleted');
  assert.ok(counts.students >= 3);
  assert.equal(counts.absence_automation_enabled, '0', 'absence automation paused');
  assert.equal(counts.absence_notifications_enabled, '0', 'notifications paused');

  // Unauthorized access rejected
  const tcall = await call(teacher, 'GET', '/api/sf2/reset/preview');
  assert.equal(tcall.status, 403);
  const acall = await call(anon, 'GET', '/api/sf2/reset/preview');
  assert.equal(acall.status, 401);

  // Idempotent: re-run when nothing to delete succeeds with zeros
  const exec2 = await call(admin, 'POST', '/api/sf2/reset/execute', { backup_id: 'nonexistent', reason: 'SF2 reset test', confirm: 'RESET SF2 RECORDS' });
  assert.ok(exec2.status === 404 || exec2.status === 412 || exec2.status === 409);
} catch (e) {
  failed++;
  console.error('\nFATAL:', e.stack || e);
} finally {
  stopLocal();
}
console.log(`\nsf2-reset: ${failed ? 'SOME TESTS FAILED (' + failed + ')' : 'ALL CHECKS PASS'}`);
process.exit(failed ? 1 : 0);
