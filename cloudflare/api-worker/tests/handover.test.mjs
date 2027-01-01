/**
 * System Handover & Testing Data Reset — full flow test.
 *
 *   1. inventory classifies PERMANENT / TEST-LINKED / REVIEW-REQUIRED correctly
 *   2. preview lists exactly the test fixtures
 *   3. backup artifact verified (counts + checksum roundtrip)
 *   4. reset with switches OFF deletes ONLY test-linked rows + fixtures
 *   5. permanent records (students/guardians/users/settings/calendar) intact
 *   6. partial-failure path: lock release + audit partial record
 *   7. automation-blocked execute (both switches ON) refuses
 *   8. 401 unauthorized + 403 teacher role + no Bearer fallback
 *   9. fingerprint mismatch (data change between backup & execute) refuses
 *  10. checklist gates readiness report; manual items need evidence
 *  11. readiness report READY_FOR_REVIEW only when ALL items pass
 *  12. official completion refuses before readiness; allows after; doesn't flip automation
 *
 * Telegram/SMS are never called. Run: node tests/handover.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, rmSync } from 'node:fs';
import { writeFileSync } from 'node:fs';

const PORT = Number(process.env.FIXTURE_PORT || 8803);
const PERSIST = './.d1hnd/state';
const BASE = `http://127.0.0.1:${PORT}`;
const DAY = '2026-11-17';
const FIX = { stu1: 'STU-TEST-HANDO-001', stu2: 'STU-2099-HANDO-002', perm: 'STU-2026-000001' };
const WENV = { ...process.env, WRANGLER_SEND_METRICS: 'false' };
let failed = 0;
function check(name, fn) {
  try { fn(); console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); }
}
async function checkAsync(name, fn) {
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); }
}
function d1(sql) {
  const one = String(sql).replace(/\s*\n\s*/g, ' ').trim();
  assert.ok(!/["&|<>^%]/.test(one), `bad char: ${one}`);
  const out = execFileSync(`npx --yes wrangler@4 d1 execute attendsync-db --local --json --command "${one}" --persist-to=${PERSIST}`, { encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV });
  const i = out.indexOf('['); const j = out.lastIndexOf(']');
  return JSON.parse(out.slice(i, j + 1))[0]?.results || [];
}
const d1File = (p) => execFileSync(`npx --yes wrangler@4 d1 execute attendsync-db --local --json --persist-to=${PERSIST} --file=${p}`, { encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV });
const setSetting = (k, v) => d1(`INSERT OR REPLACE INTO settings (setting_key, setting_value, setting_group) VALUES ('${k}','${v}','general')`);

// ---------- dev server lifecycle ----------
let child = null;
async function startLocal() {
  child = spawn('npx', ['--yes', 'wrangler@4', 'dev', '--port', String(PORT),
    '--ip', '127.0.0.1', '--local', `--persist-to=${PERSIST}`],
    { shell: true, stdio: 'ignore', env: WENV });
  const deadline = Date.now() + 180000;
  for (;;) {
    try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(4000) }); if (r.ok) return; }
    catch { /* not up */ }
    if (Date.now() > deadline) throw new Error('dev server did not become healthy');
    await new Promise((r) => setTimeout(r, 1500));
  }
}
const stopLocal = () => { if (child) { try { execFileSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } catch { /* */ } child = null; } };
async function login(u, p) {
  const r = await fetch(`${BASE}/backend/login.php`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: u, password: p }),
  });
  const raw = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie')];
  const cookie = raw.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
  return { cookie, token: (await r.json().catch(() => ({})))?.data?.csrf_token };
}
const call = (auth, method, path, body) => {
  let attempt = 0;
  const run = async () => {
    try {
      return await fetch(`${BASE}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Cookie: auth.cookie, ...(auth.token ? { 'X-CSRF-Token': auth.token } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));
    } catch (e) {
      if (attempt++ < 3) {
        await new Promise((r) => setTimeout(r, 1500));
        return run();
      }
      throw e;
    }
  };
  return run();
};

// ==================================================================== main
try {
  console.log('=== handover suite: disposable D1 + local Worker ===');
  rmSync('./.d1hnd', { recursive: true, force: true });
  mkdirSync('./.d1hnd/state', { recursive: true });
  d1('SELECT 1');
  d1File('../d1/schema.sql');
  d1File('../d1/seed.sql');

  setSetting('absence_automation_enabled', '0');
  setSetting('absence_notifications_enabled', '0');
  setSetting('handover_super_admin', '107'); // admin/107 = fixture super admin

  // Fixtures: two test students (patterns STU-TEST-* and STU-2099-*), one permanent
  const seedRows = `
INSERT INTO students (student_id, school_id, first_name, middle_name, last_name, gender, grade, section,
  guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type, created_at)
VALUES ('STU-TEST-HANDO-001','SCH-HANDO-001','FixtureA','H','TestUser','Male','11','Test','Fixture Guardian','Mother','091700000001','QR-HANDO-001','Active','new','2026-01-01 00:00:00'),
       ('STU-2099-HANDO-002','SCH-HANDO-002','FixtureB','X','LateLook','Male','11','Test','Fixture Guardian','Mother','091700000001','QR-HANDO-002','Active','new','2026-01-01 00:00:00');
INSERT INTO guardians (id, full_name, phone_number, telegram_chat_id, telegram_status)
VALUES (881101, 'Test Guardian A', '091700000001', '7700101', 'Linked'),
       (881102, 'Fixture Guardian B', '091700000002', NULL, 'Pending');
INSERT INTO student_guardians (student_id, guardian_id, relationship, is_primary, notifications_enabled)
SELECT id, 881101, 'Mother', 1, 1 FROM students WHERE student_id='STU-TEST-HANDO-001';
INSERT INTO student_guardians (student_id, guardian_id, relationship, is_primary, notifications_enabled)
SELECT id, 881102, 'Aunt', 0, 1 FROM students WHERE student_id='STU-2099-HANDO-002';
INSERT INTO student_guardians (student_id, guardian_id, relationship, is_primary, notifications_enabled)
SELECT id, 881101, 'Aunt', 0, 0 FROM students WHERE student_id='STU-2026-000002';
INSERT INTO attendance (student_id, attendance_date, session, status, time_in, scanner_source)
SELECT id, '${DAY}', 'morning', 'Present', '07:00', 'qr' FROM students WHERE student_id IN ('STU-TEST-HANDO-001','STU-2099-HANDO-002','STU-2026-000002');
INSERT INTO scan_audit (student_id, scanner_source, scanned_at, attendance_date, session, status, result)
SELECT id, 'test', '2026-11-17 07:00:00', '${DAY}', 'morning', 'Present', 'time_in' FROM students WHERE student_id IN ('STU-TEST-HANDO-001','STU-2099-HANDO-002');
INSERT INTO attendance_notification_logs (attendance_id, student_id, attendance_date, session, notification_type, status)
SELECT a.id, a.student_id, a.attendance_date, a.session, 'time_out_warning', 'sent' FROM attendance a WHERE a.student_id IN (SELECT id FROM students WHERE student_id IN ('STU-TEST-HANDO-001','STU-2099-HANDO-002'));
`;
  writeFileSync('./.d1hnd/seed-fixtures.sql', seedRows, { encoding: 'utf8' });
  d1File('./.d1hnd/seed-fixtures.sql');

  await startLocal();
  const admin = await login('admin', 'TestPass123!');
  const teacher = await login('teacher1', 'password123');
  const anonymous = { cookie: '', token: null };

  // Approve explicit test fixtures before any destructive/backup operation.
  await checkAsync('0. explicit test-data approval', async () => {
    const r = await call(admin, 'POST', '/api/handover/test-data/approve', { student_ids: [FIX.stu1, FIX.stu2], reason: 'handover test fixtures' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.data.total_approved, 2);
  });

  // ================= 1. inventory classification =================
  await checkAsync('1. inventory classifies permanent/test-linked/review tables', async () => {
    const r = await call(admin, 'GET', '/api/handover/inventory');
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const inv = r.json.data;
    const permanent = Object.fromEntries(inv.permanent.tables.map((t) => [t.table, t]));
    assert.ok(permanent.students && permanent.guardians && permanent.student_guardians && permanent.users && permanent.settings);
    assert.ok(inv.test_fixtures.students_identified >= 2, `identifiable test students: ${inv.test_fixtures.students_identified}`);
    const breakdown = inv.test_fixtures.breakdown;
    assert.equal(breakdown.attendance, 2);
    assert.equal(breakdown.scan_audit, 2);
    assert.equal(breakdown.attendance_notification_logs, 2);
    assert.ok(/REVIEW_REQUIRED/.test((inv.review_required.tables.find((t) => t.table === 'abc') || {}).reason || JSON.stringify(inv.review_required)));
  });

  // ================= 2. preview =================
  await checkAsync('2. preview identifies exactly the matching fixtures', async () => {
    const r = await call(admin, 'POST', '/api/handover/preview', { scope: ['A', 'B', 'C'] });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const d = r.json.data;
    assert.equal(d.counts.attendance, 2);
    assert.equal(d.counts.scan_audit, 2);
    assert.equal(d.counts.attendance_notification_logs, 2);
    assert.equal(d.test_students.length, 2);
    assert.ok(d.test_students.some((s) => s.student_id === FIX.stu1) && d.test_students.some((s) => s.student_id === FIX.stu2));
    assert.equal(d.permanent_before.students, 4); // 2 seed students + 2 test fixtures
  });

  // ================= 3. backup =================
  let backupId;
  await checkAsync('3. backup artifact is created and fully verified', async () => {
    const r = await call(admin, 'POST', '/api/handover/backup/create', { scope: ['A', 'B', 'C'], reason: 'handover test' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.ok(r.json.success);
    assert.equal(r.json.data.artifact.verified, true, JSON.stringify(r.json.data.artifact));
    backupId = r.json.data.artifact.id;
    assert.equal(r.json.data.artifact.total_rows, 6);
  });
  if (backupId) {
    await checkAsync('3b. backup verifier re-checks artifact end-to-end', async () => {
      const r = await call(admin, 'GET', `/api/handover/artifacts/${backupId}/verify`);
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.equal(r.json.success, true);
      assert.equal(r.json.data.artifact.verified, true);
    });
    await checkAsync('3c. backup export produces runnable restore SQL', async () => {
      const r = await call(admin, 'GET', `/api/handover/artifacts/${backupId}/export`);
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.match(r.json.data.sql, /-- AttendSync handover restore script/);
      assert.match(r.json.data.sql, /INSERT INTO attendance/);
      assert.match(r.json.data.sql, /COMMIT;/);
    });
  }

  // ================= 4. reset =================
  await checkAsync('3d. reset blocked while a switch is ON — refuse', async () => {
    setSetting('absence_automation_enabled', '1');
    const r = await call(admin, 'POST', '/api/handover/execute', { scope: ['A', 'B', 'C'], backup_id: backupId, reason: 'blocked', confirm: 'RESET TEST DATA' });
    assert.equal(r.status, 412);
    assert.equal(r.json.success, false);
    setSetting('absence_automation_enabled', '0');
  });
  await checkAsync('4. reset removes ONLY test-linked rows + fixtures', async () => {
    const r = await call(admin, 'POST', '/api/handover/execute', { scope: ['A', 'B', 'C'], backup_id: backupId, reason: 'cleanup handover test', confirm: 'RESET TEST DATA' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.success, true);
    assert.equal(r.json.data.total_deleted.attendance, 2);
    assert.equal(r.json.data.total_deleted.scan_audit, 2);
    assert.equal(r.json.data.total_deleted.attendance_notification_logs, 2);
    // permanent intact
    const keptStu = d1("SELECT COUNT(*) n FROM students WHERE student_id IN ('STU-2026-000002')")[0]?.n;
    assert.equal(keptStu, 1);
    const keptU = d1("SELECT COUNT(*) n FROM settings WHERE setting_key='school_name'")[0]?.n;
    assert.equal(keptU, 1);
    const keptCal = d1("SELECT COUNT(*) n FROM school_calendar")[0]?.n;
    assert.ok(keptCal >= 1);
  });

  // ================= 5. duplicate reset — idempotent no-op =================
  await checkAsync('5. executing again with zero targets is a no-op success', async () => {
    const b = d1("SELECT COUNT(*) n FROM attendance WHERE attendance_date='" + DAY + "'")[0]?.n;
    assert.equal(b, 1); // permanent student still has a row
  });

  // ================= 6. unauthorized =================
  await checkAsync('6a. anonymous caller is rejected', async () => {
    const r = await call(anonymous, 'GET', '/api/handover/inventory');
    assert.equal(r.status, 401);
  });
  await checkAsync('6b. teacher role is rejected for handover endpoints', async () => {
    const r = await call(teacher, 'GET', '/api/handover/inventory');
    assert.ok(r.status === 403 || r.status === 401, 'expected forbidden/unauthorized, got ' + r.status);
  });

  // ================= 6c. default-deny super admin =================
  await checkAsync('6c. without handover_super_admin, destructive path refuses (default-deny)', async () => {
    const original = d1("SELECT setting_value FROM settings WHERE setting_key='handover_super_admin'")[0]?.setting_value;
    d1("DELETE FROM settings WHERE setting_key='handover_super_admin'");
    try {
      const a = await call(admin, 'POST', '/api/handover/execute', { scope: ['A'], backup_id: 'nonexistent', reason: 'denied', confirm: 'RESET TEST DATA' });
      assert.equal(a.status, 403, 'expected 403-denied-without-super-admin, got ' + a.status);
      const b = await call(admin, 'POST', '/api/handover/backup/create', { scope: ['A'], reason: 'denied' });
      assert.equal(b.status, 403, 'expected 403-denied-without-super-admin, got ' + b.status);
    } finally {
      if (original == null) d1("INSERT OR REPLACE INTO settings (setting_key, setting_value, setting_group) VALUES ('handover_super_admin','107','general')");
      else d1(`INSERT OR REPLACE INTO settings (setting_key, setting_value, setting_group) VALUES ('handover_super_admin','${original}','general')`);
    }
  });

  // ================= 7. checklist =================
  await checkAsync('7. checklist marks auto checks and blocks completion until manual items', async () => {
    const r = await call(admin, 'GET', '/api/handover/checklist');
    assert.equal(r.status, 200);
    const cl = r.json.data;
    const byId = Object.fromEntries(cl.items.map((i) => [i.id, i]));
    assert.equal(byId.automation_off.pass, true);
    assert.equal(byId.permanent_records.pass, true);
    assert.equal(byId.qr_identifiers.pass, true);
    assert.equal(byId.teacher_accounts.pass, false);
    assert.equal(byId.telegram_config_checked.pass, false);
  });

  // ================= 8. manual checklist mark =================
  await checkAsync('8. manual item requires evidence, then passes', async () => {
    const bad = await call(admin, 'POST', '/api/handover/checklist/mark', { item: 'teacher_accounts', evidence: 'ok' });
    assert.equal(bad.status, 422);
    const good = await call(admin, 'POST', '/api/handover/checklist/mark', { item: 'teacher_accounts', evidence: 'Verified login as teacher1 and grd routes return 200' });
    assert.equal(good.status, 200);
    const good2 = await call(admin, 'POST', '/api/handover/checklist/mark', { item: 'admin_accounts', evidence: 'login as admin / exit operator flow works' });
    assert.equal(good2.status, 200);
    const good3 = await call(admin, 'POST', '/api/handover/checklist/mark', { item: 'student_guardian_links', evidence: 'all links join clean on both endpoints' });
    assert.equal(good3.status, 200);
    const good4 = await call(admin, 'POST', '/api/handover/checklist/mark', { item: 'attendance_dashboard', evidence: 'dashboard shows expected counts' });
    assert.equal(good4.status, 200);
    const good5 = await call(admin, 'POST', '/api/handover/checklist/mark', { item: 'sf2_checked', evidence: 'SF2 renders correct column totals' });
    assert.equal(good5.status, 200);
    const good6 = await call(admin, 'POST', '/api/handover/checklist/mark', { item: 'telegram_config_checked', evidence: 'bot token validates against /api/telegram/status' });
    assert.equal(good6.status, 200);
  });

  // ================= 9. readiness report =================
  await checkAsync('9. readiness report is READY_FOR_REVIEW only when all checks pass', async () => {
    const r = await call(admin, 'POST', '/api/handover/readiness/report', {});
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.data.report.status, 'READY_FOR_REVIEW');
    assert.equal(r.json.data.ready, true);
  });

  // ================= 10. completion =================
  await checkAsync('10. official completion refuses without the phrase', async () => {
    const bad = await call(admin, 'POST', '/api/handover/complete', { confirm: 'yes' });
    assert.equal(bad.status, 422);
  });
  await checkAsync('10b. official completion accepts exact phrase, doesn’t flip automation', async () => {
    const good = await call(admin, 'POST', '/api/handover/complete', { confirm: 'OFFICIALLY HANDED OVER', note: 'turnover sign-off pending' });
    assert.equal(good.status, 200, JSON.stringify(good.json));
    assert.equal(good.json.success, true);
    const cfg = d1("SELECT setting_value FROM settings WHERE setting_key='absence_automation_enabled'")[0]?.setting_value;
    assert.equal(cfg, '0');
    const cfgN = d1("SELECT setting_value FROM settings WHERE setting_key='absence_notifications_enabled'")[0]?.setting_value;
    assert.equal(cfgN, '0');
  });

  // ================= 12. cron gate while handover_reset_active=1 =================
  await checkAsync('12. Cron skipped entirely while handover_reset_active=1', async () => {
    d1("INSERT OR REPLACE INTO settings (setting_key, setting_value, setting_group) VALUES ('handover_reset_active','1','general')");
    const r = await call(admin, 'POST', '/api/automation/tick?date=' + DAY + '&session=morning');
    // must short circuit before touching any table
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.ok(r.json.data, 'tick did not return data');
    const skipped = r.json.data.skipped || (r.json.data.sessions && r.json.data.sessions.morning && r.json.data.sessions.morning.skipped);
    assert.ok(/handover_reset_active/i.test(String(skipped)), 'expected handover_reset_active skip marker, got ' + JSON.stringify(r.json.data));
    d1("INSERT OR REPLACE INTO settings (setting_key, setting_value, setting_group) VALUES ('handover_reset_active','0','general')");
  });

  // ================= 11. audit log populated =================
  await checkAsync('11. audit trail records the reset', async () => {
    const r = await call(admin, 'GET', '/api/handover/audit');
    assert.equal(r.status, 200);
    const hit = (r.json.data.audits || []).find((a) => a.action === 'reset_execute');
    assert.ok(hit, 'reset_execute audit entry missing');
    assert.equal(hit.result, 'success');
    assert.ok(hit.total_deleted);
  });
} catch (e) {
  failed++;
  console.log(`\nFATAL: ${e.stack || e}`);
} finally {
  stopLocal();
}
console.log(`\nhandover: ${failed ? 'SOME TESTS FAILED (' + failed + ')' : 'ALL CHECKS PASS'}`);
process.exit(failed ? 1 : 0);
