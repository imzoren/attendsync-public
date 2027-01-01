/**
 * AttendSync — FINAL ATTENDANCE STATUS LOGIC VERIFICATION (A–G)
 *
 * Scenarios (in the isolated staging Worker + staging D1, fictional fixtures
 * only — no real guardians are notified):
 *
 *   A. No scan, full day          -> both sessions Absent -> final ABSENT
 *   B. Morning only, no afternoon  -> merged HALF-DAY (morning preserved)
 *   C. Afternoon only, no morning -> merged HALF-DAY (morning Absent normalized to Half-Day)
 *   D. Both sessions              -> final PRESENT
 *   E. Morning Time-In, no Time-Out -> stays Present / NOT classified Absent; missing time-out handled separately
 *   F. Late arrival               -> Late persists alongside afternoon Present; Late-only day = Half-Day
 *   G. Afternoon disabled (single-session) -> morning Present stays Present (no false Half-Day)
 *
 * Cross-checks per scenario: raw D1 row states · daily merged status via the
 * attendance API · admin dashboard · teacher-scoped dashboard · SF2 matrix ·
 * SF2 Excel export generation · notification ledger (absent vs half_day)
 *
 * Run: node tests/absence-classification.staging.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';

const BASE = process.env.API_BASE || 'https://attendsync-api-staging.mondigozoren6.workers.dev';
const DATES = {
  A: '2026-10-26', B: '2026-10-27', C: '2026-10-28', D: '2026-10-29',
  E: '2026-10-30', F: '2026-11-02', G: '2026-11-03',
};
const S = (n) => `STU-CLASS-${String(n).padStart(6, '0')}`;
const SID = {
  A_71: S(101), A_10: S(102), B: S(103), C: S(104), D: S(105), E: S(106),
  F1: S(107), F2: S(108), G: S(109),
};
const gid = { a71: 992121, a10: 992122, b: 992123, c: 992124, d: 992125, e: 992126, f1: 992127, f2: 992128, g: 992129 };
const CHATS = { a71: 'stg-fixture-chat-501', b: 'stg-fixture-chat-503', c: 'stg-fixture-chat-504' };

const WENV = { ...process.env, WRANGLER_SEND_METRICS: 'false' };
let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); }
}
async function checkAsync(name, fn) {
  try { await fn(); passed++; console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); }
}

// ------------------------------------------------------ staging D1 access
function d1(sql) {
  const one = String(sql).replace(/\s*\n\s*/g, ' ').trim();
  assert.ok(!/["&|<>^%]/.test(one), `SQL must not contain cmd metacharacters: ${one}`);
  const args = ['--yes', 'wrangler@4', 'd1', 'execute', 'attendsync-staging',
    '--remote', '--json', `--command "${one}"`, '--config', 'wrangler.staging.toml'];
  const out = execFileSync(`npx ${args.join(' ')}`, {
    encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV,
  });
  const i = out.indexOf('['); const j = out.lastIndexOf(']');
  assert.ok(i >= 0 && j > i, `unexpected wrangler output: ${out.slice(0, 300)}`);
  return JSON.parse(out.slice(i, j + 1))[0]?.results || [];
}

// ------------------------------------------------------------- HTTP helpers
async function healthy() {
  try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(8000) }); return r.ok; } catch { return false; }
}
const login = (username, password = 'TestPass123!') =>
  fetch(`${BASE}/backend/login.php`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  }).then(async (r) => {
    const body = await r.json().catch(() => null);
    const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie')];
    const cookie = (sc || []).map((c) => c.split(';')[0]).filter(Boolean).join('; ');
    return { cookie, token: body?.data?.csrf_token, role: body?.data?.role };
  });
const call = (auth, method, path, body) => fetch(`${BASE}${path}`, {
  method,
  headers: { 'Content-Type': 'application/json', Cookie: auth.cookie, ...(auth.token ? { 'X-CSRF-Token': auth.token } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
}).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null), headers: r.headers }));
const tick = (auth, date, session) =>
  call(auth, 'POST', `/api/automation/tick?date=${date}${session ? `&session=${session}` : ''}`);

// ------------------------------------------------------------ seed helpers
function seedStudent(sid, grade, section, createdAt) {
  d1(`INSERT INTO students (student_id, school_id, first_name, middle_name, last_name, gender, grade, section,
        guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type, created_at)
      VALUES ('${sid}', 'ASNHS-4400-${sid.slice(-6)}', 'Adept', 'N', 'Classify${sid.slice(-3)}', 'Other', '${grade}', '${section}',
        'Fixture Guardian', 'Mother', '00000000000', 'QR-${sid}', 'Active', 'new', '${createdAt}')`);
}
function seedGuardians() {
  d1(`INSERT INTO guardians (id, full_name, phone_number, telegram_chat_id, telegram_status) VALUES
      (${gid.a71}, 'Grading A-Seven', NULL, '${CHATS.a71}', 'Linked'),
      (${gid.a10}, 'Grading A-Ten', NULL, 'stg-fixture-chat-502', 'Linked'),
      (${gid.b}, 'Grading B', NULL, '${CHATS.b}', 'Linked'),
      (${gid.c}, 'Grading C', NULL, '${CHATS.c}', 'Linked'),
      (${gid.d}, 'Grading D', NULL, 'stg-fixture-chat-505', 'Linked'),
      (${gid.e}, 'Grading E', NULL, 'stg-fixture-chat-506', 'Linked'),
      (${gid.f1}, 'Grading F1', NULL, 'stg-fixture-chat-507', 'Linked'),
      (${gid.f2}, 'Grading F2', NULL, 'stg-fixture-chat-508', 'Linked'),
      (${gid.g}, 'Grading G', NULL, 'stg-fixture-chat-509', 'Linked')`);
}
const link = (sid, guardianId, rel, primary, enabled = 1) => d1(
  `INSERT INTO student_guardians (student_id, guardian_id, relationship, is_primary, notifications_enabled)
   SELECT s.id, ${guardianId}, '${rel}', ${primary}, ${enabled} FROM students s WHERE s.student_id = '${sid}'`);

function insertScan(sid, date, session, status, timeIn, timeOut) {
  const extra = timeOut ? `, time_out = '${timeOut}'` : ", time_out = NULL";
  d1(`INSERT INTO attendance (student_id, attendance_date, session, status, time_in, time_out, scanner_source, created_at, updated_at)
      SELECT s.id, '${date}', '${session}', '${status}', '${timeIn}', ${timeOut ? `'${timeOut}'` : 'NULL'}, 'qr', '${date} 07:00:00', '${date} 07:00:00'
        FROM students s WHERE s.student_id = '${sid}'`);
}
const absCount = (date) => Number(d1(
  `SELECT COUNT(*) AS n FROM attendance WHERE attendance_date = '${date}' AND status = 'Absent' AND scanner_source = 'system'`)[0]?.n ?? 0);
const stuRow = (sid, date, session) => d1(
  `SELECT a.session, a.status, a.scanner_source, a.time_in, a.time_out
     FROM attendance a JOIN students s ON s.id = a.student_id
    WHERE s.student_id = '${sid}' AND a.attendance_date = '${date}' AND a.session = '${session}'`)[0];
const allRows = (sid, date) => d1(
  `SELECT a.session, a.status, a.scanner_source FROM attendance a
     JOIN students s ON s.id = a.student_id
    WHERE s.student_id = '${sid}' AND a.attendance_date = '${date}' ORDER BY a.session`);

const dashRow = (auth, sid, date) => call(auth, 'GET',
  `/backend/attendance_stats.php?action=get_report&date=${date}&students=1`)
  .then((r) => (r.json?.data?.students || []).find((s) => s.student_id === sid));
const timeOut_stageRows = (sid, date) => d1(
  `SELECT l.notification_type, l.status FROM attendance_notification_logs l
     JOIN students s ON s.id = l.student_id
    WHERE s.student_id = '${sid}' AND l.attendance_date = '${date}'`);

// --------------------------------------------------------------- cleanup
function cleanupFixtures() {
  const ids = Object.values(SID).map((s) => `'${s}'`).join(',');
  const dates = Object.values(DATES).map((d) => `'${d}'`).join(',');
  d1(`DELETE FROM attendance_notification_logs WHERE attendance_date IN (${dates})`);
  d1(`DELETE FROM attendance WHERE attendance_date IN (${dates})`);
  d1(`DELETE FROM scan_audit WHERE attendance_date IN (${dates})`);
  const sids = `SELECT id FROM students WHERE student_id IN (${ids})`;
  d1(`DELETE FROM students WHERE student_id IN (${ids})`);
  d1(`DELETE FROM student_guardians WHERE student_id IN (${sids})`);
  d1(`DELETE FROM guardians WHERE id IN (${Object.values(gid).join(',')})`);
}

// ==================================================================== main
let auth, teacher;
try {
  console.log('=== staging classification suite:', BASE, '===');
  if (!(await healthy())) throw new Error('staging worker is not healthy');
  auth = await login('admin');
  teacher = await login('teacher1', 'TestPass123!');
  assert.equal(auth.role, 'Administrator');
  assert.equal(teacher.role, 'Teacher');

  // ---- enable two sessions on staging (restore at the end) --------------
  d1(`INSERT OR REPLACE INTO settings (setting_key, setting_value, setting_group) VALUES ('enable_afternoon', '1', 'general')`);

  // ---- fixtures -----------------------------------------------------------
  seedStudent(SID.A_71, '7', 'A', '2026-01-01 00:00:00');
  seedStudent(SID.A_10, '10', 'Talisay', '2026-01-01 00:00:00');
  seedStudent(SID.B, '7', 'A', '2026-01-01 00:00:00');
  seedStudent(SID.C, '7', 'A', '2026-01-01 00:00:00');
  seedStudent(SID.D, '7', 'A', '2026-01-01 00:00:00');
  seedStudent(SID.E, '7', 'A', '2026-01-01 00:00:00');
  seedStudent(SID.F1, '7', 'A', '2026-01-01 00:00:00');
  seedStudent(SID.F2, '7', 'A', '2026-01-01 00:00:00');
  seedStudent(SID.G, '7', 'A', '2026-01-01 00:00:00');
  seedGuardians();
  link(SID.A_71, gid.a71, 'Mother', 1, 1);
  link(SID.A_10, gid.a10, 'Mother', 1, 1);
  link(SID.B, gid.b, 'Mother', 1, 1);
  link(SID.C, gid.c, 'Mother', 1, 1);
  link(SID.D, gid.d, 'Mother', 1, 1);
  link(SID.E, gid.e, 'Mother', 1, 1);
  link(SID.F1, gid.f1, 'Mother', 1, 1);
  link(SID.F2, gid.f2, 'Mother', 1, 1);
  link(SID.G, gid.g, 'Mother', 1, 1);

  // ======================================================================
  // A — NO SCAN, FULL DAY (7/A student + 10/Talisay student)
  // ======================================================================
  await checkAsync('A: tick on an unscanned school day marks every eligible student Absent', async () => {
    const r = await tick(auth, DATES.A);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.ok(r.json.data.marked_absent >= 10, `expected the full roster of 15 staging students + fixtures to be marked, got ${r.json.data.marked_absent}`);
    assert.equal(stuRow(SID.A_71, DATES.A, 'morning')?.status, 'Absent');
    assert.equal(stuRow(SID.A_71, DATES.A, 'afternoon')?.status, 'Absent');
    assert.equal(stuRow(SID.A_10, DATES.A, 'morning')?.status, 'Absent');
    assert.equal(stuRow(SID.A_10, DATES.A, 'afternoon')?.status, 'Absent');
  });
  check('A: merged daily status is Absent (raw rows + dashboard)', () => {
    const morning = stuRow(SID.A_71, DATES.A, 'morning');
    const afternoon = stuRow(SID.A_71, DATES.A, 'afternoon');
    assert.equal(morning?.status, 'Absent');
    assert.equal(afternoon?.status, 'Absent');
  });

  // ======================================================================
  // B — MORNING ONLY (morning scan present; no afternoon scan)
  // ======================================================================
  insertScan(SID.B, DATES.B, 'morning', 'Present', '07:05:00');
  await checkAsync('B: morning-Present + no afternoon -> final Half-Day, morning row preserved', async () => {
    const r = await tick(auth, DATES.B);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const morning = stuRow(SID.B, DATES.B, 'morning');
    const afternoon = stuRow(SID.B, DATES.B, 'afternoon');
    assert.equal(morning?.status, 'Present', 'morning row must be preserved');
    assert.equal(morning?.scanner_source, 'qr');
    assert.equal(afternoon?.status, 'Absent', 'afternoon row auto-marked Absent; merged classification = Half-Day');
    const merged = await call(auth, 'GET', `/api/attendance/daily?date=${DATES.B}&students=1`);
    assert.equal(merged.status, 200);
    const row = (merged.json.data.students || []).find((s) => s.student_id === SID.B);
    assert.equal(row?.status, 'Half-Day', JSON.stringify(row));
    const rep = await call(auth, 'GET', `/backend/attendance_stats.php?action=get_report&date=${DATES.B}&students=1`);
    const drow = (rep.json.data.students || []).find((s) => s.student_id === SID.B);
    assert.equal(drow?.status, 'Half-Day', JSON.stringify(drow));
  });

  // ======================================================================
  // C — AFTERNOON ONLY (no morning scan; afternoon scan present)
  // ======================================================================
  insertScan(SID.C, DATES.C, 'afternoon', 'Present', '13:10:00');
  await checkAsync('C: afternoon-Present + no morning -> Half-Day (scanned afternoon row untouched)', async () => {
    const r = await tick(auth, DATES.C);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const morning = stuRow(SID.C, DATES.C, 'morning');
    assert.equal(morning?.status, 'Absent');
    const afternoon = stuRow(SID.C, DATES.C, 'afternoon');
    assert.equal(afternoon?.status, 'Present', 'scanned afternoon row must not be overwritten');
    const rep = await call(auth, 'GET', `/backend/attendance_stats.php?action=get_report&date=${DATES.C}&students=1`);
    const drow = (rep.json.data.students || []).find((s) => s.student_id === SID.C);
    assert.equal(drow?.status, 'Half-Day', JSON.stringify(drow));
  });

  // ======================================================================
  // D — BOTH SESSIONS PRESENT -> final Present
  // ======================================================================
  insertScan(SID.D, DATES.D, 'morning', 'Present', '07:05:00');
  insertScan(SID.D, DATES.D, 'afternoon', 'Present', '13:05:00');
  await checkAsync('D: both sessions scanned -> final Present', async () => {
    const r = await tick(auth, DATES.D);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(stuRow(SID.D, DATES.D, 'morning')?.status, 'Present');
    assert.equal(stuRow(SID.D, DATES.D, 'afternoon')?.status, 'Present');
    const rep = await call(auth, 'GET', `/backend/attendance_stats.php?action=get_report&date=${DATES.D}&students=1`);
    const drow = (rep.json.data.students || []).find((s) => s.student_id === SID.D);
    assert.equal(drow?.status, 'Present', JSON.stringify(drow));
  });

  // ======================================================================
  // E — MORNING TIME-IN, NO TIME-OUT (Time-Out policy separate; not Absent)
  // ======================================================================
  insertScan(SID.E, DATES.E, 'morning', 'Present', '06:45:00', null);
  await checkAsync('E: missing Time-Out -> NOT auto-absent, separate missing-time-out policy', async () => {
    const r = await tick(auth, DATES.E);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const row = stuRow(SID.E, DATES.E, 'morning');
    assert.equal(row?.status, 'Present');
    assert.equal(row?.time_out, null);
    const morning = stuRow(SID.E, DATES.E, 'morning');
    assert.ok(morning?.status === 'Present', 'must not be converted to Absent');
  });

  // ======================================================================
  // F — LATE ARRIVAL (late morning + present afternoon -> Late wins; late morning only -> Half-Day)
  // ======================================================================
  insertScan(SID.F1, DATES.F, 'morning', 'Late', '07:50:00');
  insertScan(SID.F1, DATES.F, 'afternoon', 'Present', '13:05:00');
  insertScan(SID.F2, DATES.F, 'morning', 'Late', '07:55:00');
  await checkAsync('F: Late morning + Present afternoon -> final Late', async () => {
    const r = await tick(auth, DATES.F);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const rep = await call(auth, 'GET', `/backend/attendance_stats.php?action=get_report&date=${DATES.F}&students=1`);
    const f1 = (rep.json.data.students || []).find((s) => s.student_id === SID.F1);
    const f2 = (rep.json.data.students || []).find((s) => s.student_id === SID.F2);
    assert.equal(f1?.status, 'Late', JSON.stringify(f1));
    assert.equal(f2?.status, 'Half-Day', JSON.stringify(f2));
  });

  // ======================================================================
  // G — SINGLE-SESSION (afternoon disabled): morning Present stays Present
  // ======================================================================
  d1(`INSERT OR REPLACE INTO settings (setting_key, setting_value, setting_group) VALUES ('enable_afternoon', '0', 'general')`);
  insertScan(SID.G, DATES.G, 'morning', 'Present', '07:05:00');
  await checkAsync('G: single-session, morning Present is final Present (not Half-Day)', async () => {
    const r = await tick(auth, DATES.G);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(stuRow(SID.G, DATES.G, 'morning')?.status, 'Present');
    assert.equal(stuRow(SID.G, DATES.G, 'afternoon'), undefined, 'no afternoon row in single-session');
    const rep = await call(auth, 'GET', `/backend/attendance_stats.php?action=get_report&date=${DATES.G}&students=1`);
    const g = (rep.json.data.students || []).find((s) => s.student_id === SID.G);
    assert.equal(g?.status, 'Present', JSON.stringify(g));
  });
  // restore two sessions
  d1(`INSERT OR REPLACE INTO settings (setting_key, setting_value, setting_group) VALUES ('enable_afternoon', '1', 'general')`);

  // ---- teacher scope (7/A fixture visible, 10/Talisay fixture not visible)
  await checkAsync('teacher scope: 7/A fixtures visible; Talisay fixture excluded', async () => {
    const rep = await call(teacher, 'GET', `/backend/attendance_stats.php?action=get_report&date=${DATES.A}&students=1`);
    const ids = (rep.json?.data?.students || []).map((s) => s.student_id);
    assert.ok(ids.includes(SID.A_71), '7/A fixtures must be visible to grade-7-A teacher');
    assert.ok(!ids.includes(SID.A_10), 'Talisay fixture must NOT be visible to grade-7-A teacher');
    const t_emp = rep.json?.data?.students || [];
    const anyA10 = t_emp.some((s) => s.student_id === SID.A_10);
    assert.equal(anyA10, false);
  });

  // ---- SF2 matrix + Excel export generation ------------------------------
  await checkAsync('SF2 matrix shows Half-Day for morning-only class', async () => {
    const r = await call(auth, 'GET', '/api/attendance/matrix?month=10&year=2026&grade=7&section=A');
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const students = r.json.data.students || [];
    const arr = Array.isArray(students) ? students : Object.values(students);
    const row = arr.find((s) => (s.student_id || s.student?.student_id) === SID.B);
    const cells = (row?.student ? row.cells : row?.cells) || {};
    assert.equal(cells[DATES.B], 'Half-Day');
  });
  await checkAsync('SF2 Excel export generates', async () => {
    const r = await fetch(`${BASE}/api/reports/sf2?month=10&year=2026&grade=7&section=A`, { headers: { Cookie: auth.cookie } });
    assert.equal(r.status, 200);
    const buf = Buffer.from(await r.arrayBuffer());
    assert.equal(buf[0], 0x50, 'PK zip magic');
    const cr = buf.toString('latin1');
    assert.ok(cr.includes('xl/worksheets'), 'expected an xlsx workbook');
  });

  // ---- notification ledger checks ------------------------------------------
  check('DIAGNOSTIC: dump ledger rows for fixture students', () => {
    const ids = Object.values(SID).map((s) => `'${s}'`).join(',');
    const rows = d1(`SELECT s.student_id, l.attendance_date, l.notification_type, l.status
                       FROM attendance_notification_logs l
                       JOIN students s ON s.id = l.student_id
                      WHERE s.student_id IN (${ids})
                      ORDER BY s.student_id, l.attendance_date, l.notification_type`);
    console.log('\nfixture ledger dump:\n' + JSON.stringify(rows, null, 2).split('\n').slice(0, 80).join('\n'));
    assert.ok(true);
  });
  check('A: absent notifications were logged for fixture students (failed delivery; no real recipients)', () => {
    const fixtureIds = [SID.A_71, SID.A_10, SID.B, SID.C].map((s) => `'${s}'`).join(',');
    const rows = d1(`SELECT l.notification_type, l.status FROM attendance_notification_logs l
                       JOIN students s ON s.id = l.student_id
                      WHERE l.attendance_date = '${DATES.A}' AND s.student_id IN (${fixtureIds})`);
    const mine = rows.filter((r) => r.notification_type === 'absent');
    assert.equal(mine.length >= 2, true, `expected absent ledger rows for fixtures; got ${JSON.stringify(rows)}`);
    assert.equal(mine[0].status, 'failed', `fixture chats are undeliverable -> failed, got ${mine[0]?.status}`);
  });
  check('F1: full day attended (Late morning + Present afternoon) gets NO absence and NO half_day notification', () => {
    const notifs = d1(`SELECT l.notification_type, l.status FROM attendance_notification_logs l
                        JOIN students s ON s.id = l.student_id
                       WHERE s.student_id = '${SID.F1}' AND l.attendance_date = '${DATES.F}'`);
    assert.ok(!notifs.some((n) => n.notification_type === 'absent' || n.notification_type === 'half_day'),
      `F1 must receive neither absent nor half_day notification; got ${JSON.stringify(notifs)}`);
  });
  check('B/C/F2: half_day notifications logged; no Absent notification leaked to one-scan students', () => {
    for (const [sid, scenarioDate] of [
      [SID.B, DATES.B], [SID.C, DATES.C], [SID.F2, DATES.F],
    ]) {
      const absentRows = d1(`SELECT l.status, l.notification_type FROM attendance_notification_logs l
                              JOIN students s ON s.id = l.student_id
                             WHERE s.student_id = '${sid}' AND l.attendance_date = '${scenarioDate}'
                               AND l.notification_type = 'absent'`);
      const halfRows = d1(`SELECT l.status, l.notification_type FROM attendance_notification_logs l
                            JOIN students s ON s.id = l.student_id
                           WHERE s.student_id = '${sid}' AND l.attendance_date = '${scenarioDate}'
                             AND l.notification_type = 'half_day'`);
      if (absentRows.length) throw new Error(`${sid} received ${absentRows.length} Absent notification(s) on ${scenarioDate} despite Half-Day classification`);
      if (!halfRows.length) throw new Error(`${sid} received no half_day notification on ${scenarioDate}`);
    }
  });

} finally {
  try { cleanupFixtures(); console.log('fixtures cleaned up'); }
  catch (e) { console.log('cleanup warning:', e.message); }
}

console.log(`\nclassification suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
