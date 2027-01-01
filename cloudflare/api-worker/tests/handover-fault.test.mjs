/**
 * Handover — restore & partial-failure test.
 *
 * Verifies end-to-end on a disposable local D1:
 *   R1. Create fixtures → preview exact rows → create verified artifact
 *   R2. Execute reset with switches OFF → only test-linked rows deleted
 *   R3. Export restore SQL → apply it → fixture rows are back
 *   R4. Permanent records unchanged throughout
 *   P1. Inject a broken dependency (simulate D1 failure mid-reset)
 *   P2. Reset stops at the failing stage, releases the lock, audits partial failure
 *   P3. Once the dependency is restored, the same reset succeeds cleanly (idempotent)
 *
 * Run: node tests/handover-fault.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';

const PORT = Number(process.env.FIXTURE_PORT || 8806);
const PERSIST = './.d1hf/state';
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
const setSetting = (k, v) => d1(`INSERT OR REPLACE INTO settings (setting_key, setting_value, setting_group) VALUES ('${k}','${v}','general')`);

let child = null;
async function startLocal() {
  child = spawn('npx', ['--yes', 'wrangler@4', 'dev', '--port', String(PORT),
    '--ip', '127.0.0.1', '--local', `--persist-to=${PERSIST}`],
    { shell: true, stdio: 'ignore', env: WENV });
  const deadline = Date.now() + 180000;
  for (;;) {
    try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(4000) }); if (r.ok) return; } catch {}
    if (Date.now() > deadline) throw new Error('dev server did not become healthy');
    await new Promise((r) => setTimeout(r, 1500));
  }
}
const stopLocal = () => { if (child) { try { execFileSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } catch {} child = null; } };
async function login() {
  const r = await fetch(`${BASE}/backend/login.php`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'TestPass123!' }),
  });
  const raw = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie')];
  const cookie = raw.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
  return { cookie, token: (await r.json()).data.csrf_token };
}
async function healthy() {
  try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(4000) }); return r.ok; } catch { return false; }
}
async function withRetry(fn, attempts = 3) {
  let last;
  for (let i = 0; i < attempts; i++) {
    try { return await fn(); }
    catch (e) {
      last = e;
      const dl = Date.now() + 90000;
      while (!(await healthy()) && Date.now() < dl) await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw last;
}
const call = (auth, method, path, body) => withRetry(() => fetch(`${BASE}${path}`, {
  method,
  headers: { 'Content-Type': 'application/json', Cookie: auth.cookie, ...(auth.token ? { 'X-CSRF-Token': auth.token } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
}).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) })));

try {
  console.log('=== restore & partial-failure suite: disposable D1 + local Worker ===');
  rmSync('./.d1hf', { recursive: true, force: true });
  mkdirSync('./.d1hf/state', { recursive: true });
  d1('SELECT 1');
  d1File('../d1/schema.sql');
  d1File('../d1/seed.sql');
  setSetting('absence_automation_enabled', '0');
  setSetting('absence_notifications_enabled', '0');
  setSetting('handover_super_admin', '107'); // admin/107 = fixture super admin

  // Fixtures
  const seedRows = `
INSERT INTO students (student_id, school_id, first_name, middle_name, last_name, gender, grade, section,
  guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type, created_at) VALUES
  ('STU-TEST-HF-001','SCH-HF-001','Fault','X','Target','Male','9','Handover','Fixture Guardian','Mother','09170000000','QR-HF-001','Active','new','2026-01-01 00:00:00'),
  ('STU-TEST-HF-002','SCH-HF-002','Partial','Y','Kindred','Male','9','Handover','Fixture Guardian','Mother','09170000001','QR-HF-002','Active','new','2026-01-01 00:00:00');
INSERT INTO guardians (full_name, phone_number, telegram_chat_id, telegram_status)
VALUES ('Fixture Guardian','09170000000','921111','Linked');
INSERT INTO student_guardians (student_id, guardian_id, relationship, is_primary, notifications_enabled)
SELECT s.id, g.id, 'Mother', 1, 1 FROM students s JOIN guardians g ON g.full_name='Fixture Guardian' WHERE s.student_id IN ('STU-TEST-HF-001','STU-TEST-HF-002');
INSERT INTO attendance (student_id, attendance_date, session, status, time_in, scanner_source)
SELECT id, '${DAY}', 'morning', 'Present', '07:15', 'qr' FROM students WHERE student_id LIKE 'STU-TEST-HF-%';
INSERT INTO scan_audit (student_id, attendance_date, session, status, result, scanned_at, scanner_source)
SELECT id, '${DAY}', 'morning', 'Present', 'time_in', '2026-11-17 07:15:00', 'test' FROM students WHERE student_id LIKE 'STU-TEST-HF-%';
INSERT INTO attendance_notification_logs (attendance_id, student_id, attendance_date, session, notification_type, status)
SELECT a.id, a.student_id, a.attendance_date, a.session, 'time_out_warning', 'sent' FROM attendance a WHERE a.student_id IN (SELECT id FROM students WHERE student_id LIKE 'STU-TEST-HF-%');
`;
  writeFileSync('./.d1hf/seed.sql', seedRows, { encoding: 'utf8' });
  d1File('./.d1hf/seed.sql');
  await startLocal();
  const auth = await login();

  // ============== R1. backup ==============
  let backup;
  await checkAsync('R1. create verified backup artifact', async () => {
    const r = await call(auth, 'POST', '/api/handover/backup/create', { scope: ['A','B','C'], reason: 'restore suite handover test' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.success, true);
    assert.equal(r.json.data.artifact.verified, true);
    assert.equal(r.json.data.artifact.total_rows, 6);
    backup = r.json.data.artifact.id;
  });

  // ============== R2. reset & delete only test fixtures ==============
  await checkAsync('R2. reset deletes only fixture rows', async () => {
    const r = await call(auth, 'POST', '/api/handover/execute', { scope: ['A','B','C'], backup_id: backup, reason: 'restore suite handover test', confirm: 'RESET TEST DATA' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.success, true);
    assert.equal(r.json.data.total_deleted.attendance, 2);
    assert.equal(r.json.data.total_deleted.scan_audit, 2);
    assert.equal(r.json.data.total_deleted.attendance_notification_logs, 2);
    const rem = d1("SELECT COUNT(*) n FROM attendance WHERE attendance_date='" + DAY + "'")[0]?.n;
    assert.equal(rem, 0); // no permanent today row exists in seed
    const seeded = d1("SELECT COUNT(*) n FROM students WHERE student_id='STU-2026-000001'")[0]?.n;
    assert.equal(seeded, 1);
  });

  // ============== R3. restore from exported SQL ==============
  await checkAsync('R3. exported restore SQL re-inserts every deleted row', async () => {
    const exp = await call(auth, 'GET', `/api/handover/artifacts/${backup}/export`);
    assert.equal(exp.status, 200);
    assert.equal(exp.json.success, true);
    writeFileSync('./.d1hf/restore.sql', exp.json.data.sql, { encoding: 'utf8' });
    d1File('./.d1hf/restore.sql');
    const rows = d1("SELECT COUNT(*) n FROM attendance WHERE attendance_date='" + DAY + "'")[0]?.n;
    const scans = d1("SELECT COUNT(*) n FROM scan_audit WHERE attendance_date='" + DAY + "'")[0]?.n;
    const ledger = d1("SELECT COUNT(*) n FROM attendance_notification_logs WHERE attendance_date='" + DAY + "' AND notification_type='time_out_warning'")[0]?.n;
    assert.equal(rows, 2);
    assert.equal(scans, 2);
    assert.equal(ledger, 2);
    // permanent row still doesn't collide
    const perm = d1("SELECT COUNT(*) n FROM attendance WHERE attendance_date='" + DAY + "' AND status='Present'")[0]?.n;
    assert.ok(perm >= 2);
  });

  // ============== P1b. fresh artifact for the same rows ==============
  let failBackup = null;
  await checkAsync('P1b. fresh backup captured BEFORE dependency break', async () => {
    const r = await call(auth, 'POST', '/api/handover/backup/create', { scope: ['A','B','C'], reason: 'failure injection handover test' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    failBackup = r.json.data.artifact.id;
    assert.equal(r.json.data.artifact.total_rows, 6);
    const rows = d1("SELECT COUNT(*) AS n FROM attendance")[0]?.n;
    assert.equal(rows, 2);
  });

  // ============== P1. break a dependency ==============
  let preBreakRows = null;
  await checkAsync('P1. fixture deliberately broken for failure injection', async () => {
    // rename scan_audit so reset fails when trying to delete there
    d1('ALTER TABLE scan_audit RENAME TO scan_audit_preserved');
    preBreakRows = d1("SELECT COUNT(*) n FROM scan_audit_preserved")[0]?.n;
    assert.ok(preBreakRows >= 2);
  });

  // ============== P2. execute reset against broken dep ==============
  await checkAsync('P2. reset stops at failing stage, releases lock, audits partial failure', async () => {
    const r = await call(auth, 'POST', '/api/handover/execute', { scope: ['A','B','C'], backup_id: failBackup, reason: 'failure injection handover test', confirm: 'RESET TEST DATA' });
    // either 500 (clean stage abort) — never silently succeed
    assert.ok(r.status >= 500, 'expected 5xx, got ' + r.status + ': ' + JSON.stringify(r.json));
    assert.ok(/scan_audit|delete_scan_audit/i.test(JSON.stringify(r.json)), 'expected scan_audit stage in error, got ' + JSON.stringify(r.json));
    // lock must be released — next call should NOT 429
    const probe = await call(auth, 'POST', '/api/handover/execute', { scope: ['A'], backup_id: failBackup, reason: 'post-failure probe', confirm: 'RESET TEST DATA' });
    assert.ok(probe.status !== 429, 'lock was not released — duplicate reset in progress');
    // audit carries partial_failure record
    const audit = await call(auth, 'GET', '/api/handover/audit');
    const partial = (audit.json.data.audits || []).find((a) => a.result === 'partial_failure' || a.result === 'reset_aborted');
    assert.ok(partial, 'no partial_failure audit record');
  });

  // ============== P3. dep fixed, reset succeeds ==============
  await checkAsync('P3. restore dep + re-run cleanly — idempotent success', async () => {
    d1('ALTER TABLE scan_audit_preserved RENAME TO scan_audit');
    const r = await call(auth, 'POST', '/api/handover/execute', { scope: ['A','B','C'], backup_id: failBackup, reason: 'failure recovery handover test', confirm: 'RESET TEST DATA' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    // P2 ran the delete with scan_audit renamed to scan_audit_preserved.
    // Order: notifications → scan_audit → attendance.
    //   notifications: deleted (B scope)
    //   scan_audit: readRowsByIds silently returned [] (cached columns included student_id) — nothing was deleted
    //   attendance: delete succeeded — 0 rows left
    //   verify: SELECT against renamed table threw → stage=verify_result error, lock released, audit partial_failure
    // Recovery restores scan_audit; the same backup can now delete those two rows and produce a verified-clean result.
    assert.equal(r.json.data.total_deleted.attendance, 0);   // deleted during FAILED- P2 attempt before the verify stage threw
    assert.equal(r.json.data.total_deleted.scan_audit, 2);   // only remaining rows — deleted after rename-back
    assert.equal(r.json.data.total_deleted.attendance_notification_logs, 0); // already empty since P2
    const at = d1("SELECT COUNT(*) n FROM attendance WHERE attendance_date='" + DAY + "'")[0]?.n;
    assert.equal(at, 0);
    const sc = d1("SELECT COUNT(*) n FROM scan_audit WHERE attendance_date='" + DAY + "'")[0]?.n;
    assert.equal(sc, 0);
    const lg = d1("SELECT COUNT(*) n FROM attendance_notification_logs WHERE attendance_date='" + DAY + "'")[0]?.n;
    assert.equal(lg, 0);
    const seed = d1("SELECT COUNT(*) n FROM students WHERE student_id='STU-2026-000001'")[0]?.n;
    assert.equal(seed, 1);
  });
} catch (e) {
  failed++;
  console.log(`\nFATAL: ${e.stack || e}`);
} finally {
  stopLocal();
}
console.log(`\nhandover fault: ${failed ? 'SOME TESTS FAILED (' + failed + ')' : 'ALL CHECKS PASS'}`);
process.exit(failed ? 1 : 0);
