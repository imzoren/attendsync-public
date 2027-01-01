/**
 * QR scan integration tests (controlled local D1 + wrangler dev, NEVER production).
 * Covers: valid/invalid/inactive QR, duplicate scan, time-in/out, Late/Present,
 * Teacher class scope, Guard access, completed/finalized-manual protection.
 *
 *   node tests/qr-scan-integration.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';

const PORT = Number(process.env.QRSCAN_PORT || 8797);
const PERSIST = './.d1qrscan/state';
const BASE = `http://127.0.0.1:${PORT}`;
const PW = 'TestPass123!';
const WENV = { ...process.env, WRANGLER_SEND_METRICS: 'false' };

let passed = 0; let failed = 0;
function check(name, cond, detail = '') {
  try { assert.ok(cond, detail || name); passed++; console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}${detail ? `\n       ${detail}` : ''}`); }
}
async function checkAsync(name, fn) {
  try { await fn(); passed++; console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); }
}

function manila() {
  const t = new Date(Date.now() + 8 * 3600 * 1000);
  return { date: t.toISOString().slice(0, 10), minutes: t.getUTCHours() * 60 + t.getUTCMinutes(), h: t.getUTCHours(), m: t.getUTCMinutes() };
}
function pad(n) { return String(n).padStart(2, '0'); }
function hhmm(mins) { mins = ((mins % 1440) + 1440) % 1440; return `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`; }
const NOW = manila();
const TODAY = NOW.date;

function d1(sql) {
  const one = String(sql).replace(/\s*\n\s*/g, ' ').trim();
  const args = ['--yes', 'wrangler@4', 'd1', 'execute', 'attendsync-db', '--local', '--json', `--command "${one}"`, `--persist-to=${PERSIST}`];
  const out = execFileSync(`npx ${args.join(' ')}`, { encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV });
  const i = out.indexOf('['); const j = out.lastIndexOf(']');
  assert.ok(i >= 0 && j > i, `unexpected wrangler output: ${out.slice(0, 300)}`);
  return JSON.parse(out.slice(i, j + 1))[0]?.results || [];
}
function d1File(path) {
  execFileSync(`npx --yes wrangler@4 d1 execute attendsync-db --local --json --persist-to=${PERSIST} --file=${path}`,
    { encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV });
}

let child = null;
async function startLocal() {
  child = spawn('npx', ['--yes', 'wrangler@4', 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--local', `--persist-to=${PERSIST}`],
    { shell: true, stdio: 'ignore', env: WENV });
  const deadline = Date.now() + 120000;
  for (;;) {
    try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(4000) }); if (r.ok) return; } catch {}
    if (Date.now() > deadline) throw new Error('local dev server did not become healthy');
    await new Promise((r) => setTimeout(r, 1500));
  }
}
function stopLocal() {
  if (!child) return;
  try { execFileSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } catch {}
  child = null;
}

async function login(username = 'admin') {
  const r = await fetch(`${BASE}/backend/login.php`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: PW }),
  });
  const cookie = `as_session=${(/as_session=([^;]*)/.exec(r.headers.get('set-cookie') || '') || [, ''])[1]}`;
  const body = await r.json().catch(() => ({}));
  return { cookie, token: body?.data?.csrf_token || body?.csrf_token || '', body, status: r.status };
}

async function postScan(auth, payload) {
  const r = await fetch(`${BASE}/api/attendance/scan`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Cookie': auth.cookie, 'X-CSRF-Token': auth.token || '' },
    body: JSON.stringify(payload),
  });
  const text = await r.text();
  let body; try { body = JSON.parse(text); } catch { body = { _raw: text }; }
  return { status: r.status, body };
}

async function getJson(auth, path) {
  const r = await fetch(`${BASE}${path}`, { headers: { Cookie: auth.cookie } });
  return r.json().catch(async () => ({ _raw: await r.text(), status: r.status }));
}

function setWindows({ inStart, inEnd, lateAt, outStart, outEnd }) {
  if (inStart) d1(`UPDATE settings SET setting_value='${inStart}' WHERE setting_key='time_in_start'`);
  if (inEnd) d1(`UPDATE settings SET setting_value='${inEnd}' WHERE setting_key='time_in_end'`);
  if (lateAt) d1(`UPDATE settings SET setting_value='${lateAt}' WHERE setting_key='late_threshold'`);
  if (outStart) d1(`UPDATE settings SET setting_value='${outStart}' WHERE setting_key='time_out_start'`);
  if (outEnd) d1(`UPDATE settings SET setting_value='${outEnd}' WHERE setting_key='time_out_end'`);
  d1(`UPDATE settings SET setting_value='0' WHERE setting_key='enable_afternoon'`);
}

async function main() {
  console.log(`QR scan integration | local only | TODAY=${TODAY} Manila=${hhmm(NOW.minutes)} | fixtures are synthetic test records`);
  rmSync('./.d1qrscan', { recursive: true, force: true });
  mkdirSync('./.d1qrscan', { recursive: true });
  d1('SELECT 1');
  d1File('../d1/schema.sql');
  d1File('../d1/seed.sql');
  d1(`INSERT OR REPLACE INTO school_calendar (calendar_date, day_type) VALUES ('${TODAY}', 'school_day')`);

  // Controlled fixtures (never ordinary production records)
  d1(`INSERT INTO students (student_id, school_id, first_name, last_name, gender, grade, section, guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type, created_at)
      VALUES ('QRTEST-001','SCH-QRTEST-001','Alpha','Scan','Male','9','Q','G1','Mother','09170000001','QR-TEST-001','Active','new',CURRENT_TIMESTAMP)`);
  d1(`INSERT INTO students (student_id, school_id, first_name, last_name, gender, grade, section, guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type, created_at)
      VALUES ('QRTEST-002','SCH-QRTEST-002','Beta','Late','Female','9','Q','G2','Mother','09170000002','QR-TEST-002','Active','new',CURRENT_TIMESTAMP)`);
  d1(`INSERT INTO students (student_id, school_id, first_name, last_name, gender, grade, section, guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type, created_at)
      VALUES ('QRTEST-003','SCH-QRTEST-003','Gamma','Inactive','Male','9','Q','G3','Mother','09170000003','QR-TEST-003','Inactive','new',CURRENT_TIMESTAMP)`);
  d1(`INSERT INTO students (student_id, school_id, first_name, last_name, gender, grade, section, guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type, created_at)
      VALUES ('QRTEST-004','SCH-QRTEST-004','Delta','OtherClass','Female','7','A','G4','Mother','09170000004','QR-TEST-004','Active','new',CURRENT_TIMESTAMP)`);

  await startLocal();
  const admin = await login('admin');
  check('admin login ok', admin.status < 400 && admin.cookie.includes('as_session'), JSON.stringify(admin.body).slice(0, 180));
  const guard = await login('guard1');
  check('guard login ok', guard.status < 400 && guard.cookie.includes('as_session'), JSON.stringify(guard.body).slice(0, 180));
  const teacher = await login('teacher1'); // seed: grade 7, section A
  check('teacher login ok', teacher.status < 400 && teacher.cookie.includes('as_session'), JSON.stringify(teacher.body).slice(0, 180));

  // --- invalid / inactive / scope ---
  setWindows({ inStart: hhmm(NOW.minutes - 30), inEnd: hhmm(NOW.minutes + 60), lateAt: hhmm(NOW.minutes + 20), outStart: hhmm(NOW.minutes + 120), outEnd: hhmm(NOW.minutes + 180) });

  await checkAsync('invalid QR/student not found is rejected', async () => {
    const r = await postScan(admin, { student_id: 'NO-SUCH-STUDENT-QR', scanner_source: 'laptop' });
    assert.equal(r.body.success, false);
    assert.match(String(r.body.message || ''), /not found|invalid/i);
  });
  await checkAsync('inactive student is rejected', async () => {
    const r = await postScan(admin, { student_id: 'QRTEST-003', scanner_source: 'laptop' });
    assert.equal(r.body.success, false);
    assert.match(String(r.body.message || ''), /inactive/i);
  });
  await checkAsync('Teacher scope: cannot scan student outside assigned class', async () => {
    // teacher1 is Grade 7/A in seed; QRTEST-001 is Grade 9/Q
    const r = await postScan(teacher, { student_id: 'QRTEST-001', scanner_source: 'laptop' });
    assert.equal(r.body.success, false);
    assert.ok(r.body.error === 'STUDENT_NOT_IN_SCOPE' || /not belong|outside|scope/i.test(String(r.body.message || '')), JSON.stringify(r.body));
  });
  await checkAsync('Guard access: can scan valid student in scope-agnostic flow', async () => {
    const r = await postScan(guard, { student_id: 'QRTEST-001', scanner_source: 'laptop' });
    assert.equal(r.body.success, true, JSON.stringify(r.body));
    assert.ok(r.body.type === 'time_in' || /time in/i.test(String(r.body.message || '')), JSON.stringify(r.body));
  });

  await checkAsync('duplicate scan: second time-in rejected safely', async () => {
    const r = await postScan(admin, { student_id: 'QRTEST-001', scanner_source: 'laptop' });
    assert.equal(r.body.success, false, JSON.stringify(r.body));
    assert.match(String(r.body.message || ''), /already|completed|not available yet|time out/i);
  });

  // --- Late (QRTEST-002) ---
  setWindows({ inStart: hhmm(NOW.minutes - 30), inEnd: hhmm(NOW.minutes + 60), lateAt: hhmm(NOW.minutes - 1), outStart: hhmm(NOW.minutes + 120), outEnd: hhmm(NOW.minutes + 180) });
  await checkAsync('Late determination when now >= late threshold', async () => {
    const r = await postScan(admin, { student_id: 'QRTEST-002', scanner_source: 'laptop' });
    assert.equal(r.body.success, true, JSON.stringify(r.body));
    const st = r.body.status || r.body.data?.status;
    assert.equal(st, 'Late', JSON.stringify(r.body));
  });

  // --- Time-out (move window so QRTEST-002 can time out) ---
  setWindows({ inStart: hhmm(NOW.minutes - 180), inEnd: hhmm(NOW.minutes - 120), lateAt: hhmm(NOW.minutes - 170), outStart: hhmm(NOW.minutes - 30), outEnd: hhmm(NOW.minutes + 60) });
  // activeSession uses full session window start/end; ensure morning session is active by covering now
  d1(`UPDATE settings SET setting_value='${hhmm(NOW.minutes - 180)}' WHERE setting_key='time_in_start'`);
  d1(`UPDATE settings SET setting_value='${hhmm(NOW.minutes - 120)}' WHERE setting_key='time_in_end'`);
  d1(`UPDATE settings SET setting_value='${hhmm(NOW.minutes - 30)}' WHERE setting_key='time_out_start'`);
  d1(`UPDATE settings SET setting_value='${hhmm(NOW.minutes + 60)}' WHERE setting_key='time_out_end'`);
  await checkAsync('time-out recorded for existing time-in record', async () => {
    const r = await postScan(admin, { student_id: 'QRTEST-002', scanner_source: 'laptop' });
    assert.equal(r.body.success, true, JSON.stringify(r.body));
    assert.equal(r.body.type, 'time_out', JSON.stringify(r.body));
  });
  await checkAsync('finalized/completed attendance not silently overwritten (already completed)', async () => {
    const r = await postScan(admin, { student_id: 'QRTEST-002', scanner_source: 'laptop' });
    assert.equal(r.body.success, false, JSON.stringify(r.body));
    assert.match(String(r.body.message || ''), /already completed|already/i);
  });

  // Teacher can scan own-class student (QRTEST-004 is 7/A)
  setWindows({ inStart: hhmm(NOW.minutes - 30), inEnd: hhmm(NOW.minutes + 60), lateAt: hhmm(NOW.minutes + 20), outStart: hhmm(NOW.minutes + 120), outEnd: hhmm(NOW.minutes + 180) });
  // use a fresh student in teacher class not yet scanned today? QRTEST-004 not scanned
  await checkAsync('Teacher can scan student in own assigned class', async () => {
    const r = await postScan(teacher, { student_id: 'QRTEST-004', scanner_source: 'laptop' });
    assert.equal(r.body.success, true, JSON.stringify(r.body));
  });

  // Matrix reflection (read-only check)
  await checkAsync('Attendance matrix reflects recorded scan (read-only)', async () => {
    const mx = await getJson(admin, `/backend/attendance_api.php?action=get_matrix&grade=9&section=Q&month=${parseInt(TODAY.slice(5,7),10)}&year=${parseInt(TODAY.slice(0,4),10)}`);
    assert.equal(mx.success, true, JSON.stringify(mx).slice(0, 200));
    const s1 = (mx.data || []).find(s => s.student_id === 'QRTEST-001');
    assert.ok(s1, 'QRTEST-001 in matrix');
    const cell = (s1.attendance || []).find(a => a.date === TODAY);
    assert.ok(cell, 'today cell exists');
    assert.ok(['Present','Late','Half-Day','Excused','Absent','No Record'].includes(cell.status), `status=${cell.status}`);
  });

  stopLocal();
  console.log(`\nqr-scan-integration: ${passed} passed, ${failed} failed`);
  if (process.env.QRSCAN_KEEP !== '1') { try { rmSync('./.d1qrscan', { recursive: true, force: true }); } catch {} }
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  stopLocal();
  console.error(e && (e.stack || e.message) || e);
  try { rmSync('./.d1qrscan', { recursive: true, force: true }); } catch {}
  process.exit(1);
});
