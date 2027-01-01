/**
 * Automation (absent marking + half-day) verification with a controllable
 * fixture student.
 *
 * WHY A FIXTURE: canonical absent marking only considers students whose
 * `created_at` precedes the session Time-In cutoff (a student cannot be marked
 * absent before they existed). Seeded students are created "today", so no
 * back-dated tick can ever mark them. This suite inserts ONE clearly-named test
 * fixture with a back-dated created_at, verifies the canonical contract, and
 * removes every row it created.
 *
 * TWO MODES
 *   D1_MODE=local  (default) Fully self-contained: a private persist dir and a
 *                  private `wrangler dev` on port 8791. Writes to the shared
 *                  dev server's D1 are avoided (they reset its connections).
 *   D1_MODE=remote Runs the HTTP half against API_BASE and the SQL half against
 *                  the DEPLOYED D1 (requires an authenticated wrangler).
 *
 *   node tests/automation.fixture.mjs                       (local)
 *   $env:API_BASE="https://..."; $env:D1_MODE="remote"; node tests/automation.fixture.mjs
 *
 * Assertions read D1 directly (scanner_source / notification_type), so the
 * canonical column contract is really verified, not just the HTTP envelope.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';

const MODE = process.env.D1_MODE || 'local';
const DAY = process.env.FIXTURE_DAY || '2026-10-14'; // inside the seeded calendar
const SID = 'STU-1999-000001';
const SCHOOL_ID = 'ASNHS-1999-000001';
const QR = 'QR-FIXTURE-0001';
const SID2 = 'STU-1999-000002';
const SCHOOL_ID2 = 'ASNHS-1999-000002';
const QR2 = 'QR-FIXTURE-0002';
const PW = 'TestPass123!';
const PORT = Number(process.env.FIXTURE_PORT || 8791);
const PERSIST = './.d1tmp/state';
const BASE = MODE === 'remote'
  ? (process.env.API_BASE || 'https://attendsync-api-staging.mondigozoren6.workers.dev')
  : `http://127.0.0.1:${PORT}`;

let passed = 0; let failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); }
}
function checkAsync(name, fn) {
  return fn().then(
    () => { passed++; console.log(`  ok   ${name}`); },
    (e) => { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); },
  );
}

// ---------------------------------------------------------------- D1 access
const WENV = { ...process.env, WRANGLER_SEND_METRICS: 'false' };

/**
 * Run SQL against D1. Uses an inline (quoted) --command because the remote
 * --file path returns only an execution summary, never the SELECT rows.
 */
function d1(sql) {
  const one = String(sql).replace(/\s*\n\s*/g, ' ').trim();
  assert.ok(!/["&|<>^%]/.test(one), `SQL must not contain cmd metacharacters: ${one}`);
  const args = [
    '--yes', 'wrangler@4', 'd1', 'execute', 'attendsync-db',
    MODE === 'remote' ? '--remote' : '--local',
    '--json', `--command "${one}"`,
  ];
  if (MODE !== 'remote') args.push(`--persist-to=${PERSIST}`);
  const out = execFileSync(`npx ${args.join(' ')}`, {
    encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV,
  });
  const i = out.indexOf('['); const j = out.lastIndexOf(']');
  assert.ok(i >= 0 && j > i, `unexpected wrangler output: ${out.slice(0, 300)}`);
  return JSON.parse(out.slice(i, j + 1))[0]?.results || [];
}

/** Apply a .sql file (schema/seed). Results are not used. */
function d1File(path) {
  execFileSync(`npx --yes wrangler@4 d1 execute attendsync-db --local --json --persist-to=${PERSIST} --file=${path}`, {
    encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV,
  });
}

// ------------------------------------------------------- local dev lifecycle
let child = null;
async function startLocal() {
  child = spawn('npx', ['--yes', 'wrangler@4', 'dev', '--port', String(PORT),
    // Local fixture DB is a disposable test-seed DB: force ENVIRONMENT=staging
    // so the production test-seed-password login refusal (auth.js) does not
    // block seed logins. The shipped wrangler.toml sets production. (2026-12-15)
    '--ip', '127.0.0.1', '--local', `--persist-to=${PERSIST}`, '--var', 'ENVIRONMENT:staging'], {
    shell: true, stdio: 'ignore', env: WENV,
  });
  const deadline = Date.now() + 120000;
  for (;;) {
    try {
      const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(4000) });
      if (r.ok) return;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error('local dev server did not become healthy');
    await new Promise((r) => setTimeout(r, 1500));
  }
}
function stopLocal() {
  if (!child) return;
  try { execFileSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); }
  catch { /* already gone */ }
  child = null;
}

// --------------------------------------------------------------- HTTP helper
async function login() {
  const r = await fetch(`${BASE}/backend/login.php`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: PW }),
  });
  const cookie = `as_session=${(/as_session=([^;]*)/.exec(r.headers.get('set-cookie') || '') || [, ''])[1]}`;
  return { cookie, token: (await r.json()).data.csrf_token };
}
async function tick(auth, date) {
  const r = await fetch(`${BASE}/api/automation/tick?date=${date}`, {
    method: 'POST', headers: { Cookie: auth.cookie, 'X-CSRF-Token': auth.token },
  });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* ignore */ }
  return { status: r.status, json, text };
}
/** Clock-driven tick (no explicit date): exercises the absence safety gate. */
async function tickToday(auth) {
  const r = await fetch(`${BASE}/api/automation/tick`, {
    method: 'POST', headers: { Cookie: auth.cookie, 'X-CSRF-Token': auth.token },
  });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* ignore */ }
  return { status: r.status, json, text };
}
async function getJson(auth, path) {
  const r = await fetch(`${BASE}${path}`, { headers: { Cookie: auth.cookie } });
  const text = await r.text();
  try { return JSON.parse(text); } catch { return { raw: text }; }
}
const cleanup = () => d1(`
  DELETE FROM attendance_notification_logs WHERE student_id IN (SELECT id FROM students WHERE student_id IN ('${SID}','${SID2}'));
  DELETE FROM attendance WHERE student_id IN (SELECT id FROM students WHERE student_id IN ('${SID}','${SID2}'));
  DELETE FROM student_guardians WHERE student_id IN (SELECT id FROM students WHERE student_id IN ('${SID}','${SID2}'));
  DELETE FROM students WHERE student_id IN ('${SID}','${SID2}');
  DELETE FROM guardians WHERE id IN (991001, 991002);
`);

// ==================================================================== main
let auth;
const res = {};

try {
  if (MODE !== 'remote') {
    console.log('=== local: fresh private D1 + dev server ===');
    rmSync('./.d1tmp', { recursive: true, force: true });
    mkdirSync('./.d1tmp', { recursive: true });
    d1('SELECT 1'); // create the persist dir layout
    // schema + seed via --file
    d1File('../d1/schema.sql');
    d1File('../d1/seed.sql');
  }

  cleanup();
  d1(`INSERT INTO students
        (student_id, school_id, first_name, middle_name, last_name, gender, grade, section,
         guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type, created_at)
      VALUES
        ('${SID}', '${SCHOOL_ID}', 'Fixture', 'A', 'Automation', 'Male', '7', 'A',
         'Fixture Guardian', 'Mother', '09170000000', '${QR}', 'Active', 'new', '2026-01-01 00:00:00')`);
  // Second fixture in a different class: exercises per-class behavior under the
  // whole-school absence policy (no scan-evidence eligibility anywhere).
  d1(`INSERT INTO students
        (student_id, school_id, first_name, middle_name, last_name, gender, grade, section,
         guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type, created_at)
      VALUES
        ('${SID2}', '${SCHOOL_ID2}', 'Fixture', 'B', 'Otherclass', 'Female', '8', 'B',
         'Fixture Guardian', 'Mother', '09170000001', '${QR2}', 'Active', 'new', '2026-01-01 00:00:00')`);
  // Two linked guardians with chat ids for SID (deterministic notification
  // outcomes under a bot-less local run: Telegram fails => ledger 'failed').
  d1(`INSERT OR IGNORE INTO guardians (id, full_name, phone_number, telegram_chat_id, telegram_status)
      VALUES (991001, 'Fixture Mother', '09179000001', '9900001', 'Linked'),
             (991002, 'Fixture Father', '09179000002', '9900002', 'Linked')`);
  d1(`INSERT OR IGNORE INTO student_guardians (student_id, guardian_id, relationship, is_primary, notifications_enabled)
      SELECT s.id, 991001, 'Mother', 1, 1 FROM students s WHERE s.student_id = '${SID}'`);
  d1(`INSERT OR IGNORE INTO student_guardians (student_id, guardian_id, relationship, is_primary, notifications_enabled)
      SELECT s.id, 991002, 'Father', 0, 1 FROM students s WHERE s.student_id = '${SID}'`);

  if (MODE !== 'remote') await startLocal();
  auth = await login();
  assert.ok(auth.token, 'admin login failed');

  console.log('\n=== absent marking: canonical contract ===');
  res.t1 = await tick(auth, DAY);
  res.t2 = await tick(auth, DAY);

  if (MODE !== 'remote') { stopLocal(); await new Promise((r) => setTimeout(r, 800)); }

  check('tick accepted and reports the ticked date', () => {
    assert.equal(res.t1.status, 200, res.t1.text);
    assert.equal(res.t1.json.data.date, DAY);
  });
  check('absent marking produced at least one mark', () => {
    assert.ok(res.t1.json.data.marked_absent >= 1, JSON.stringify(res.t1.json.data));
  });
  check('auto-marked row is Absent with scanner_source=system', () => {
    const rows = d1(`SELECT a.status, a.scanner_source, a.remarks
                       FROM attendance a JOIN students s ON s.id = a.student_id
                      WHERE s.student_id = '${SID}' AND a.attendance_date = '${DAY}'`);
    assert.equal(rows.length, 1, 'expected exactly one attendance row');
    assert.equal(rows[0].status, 'Absent');
    assert.equal(rows[0].scanner_source, 'system');
    assert.match(String(rows[0].remarks || ''), /Auto-marked as Absent/);
  });
  check('ledger row uses notification_type=absent and records the truth', () => {
    const led = d1(`SELECT l.notification_type, l.status, l.error_message FROM attendance_notification_logs l
                      JOIN students s ON s.id = l.student_id WHERE s.student_id = '${SID}' AND l.attendance_date = '${DAY}'`);
    assert.equal(led.length, 1, JSON.stringify(led));
    assert.equal(led[0].notification_type, 'absent');
    if (!process.env.TELEGRAM_BOT_TOKEN) {
      assert.equal(led[0].status, 'failed'); // no bot token locally => every Telegram attempt fails
      // Multi-guardian delivery detail must be recorded as JSON (both linked guardians accounted for).
      const detail = JSON.parse(led[0].error_message || '{}');
      assert.equal(detail.type, 'absent');
      assert.ok(Array.isArray(detail.results) && detail.results.length >= 2, JSON.stringify(detail));
    } else {
      assert.ok(['sent', 'failed', 'partial'].includes(led[0].status), led[0].status);
    }
  });
  check('legacy column values are never written', () => {
    assert.equal(d1("SELECT COUNT(*) AS n FROM attendance WHERE scanner_source = 'auto_check'")[0].n, 0);
    assert.equal(d1("SELECT COUNT(*) AS n FROM attendance_notification_logs WHERE notification_type = 'absent_notification'")[0].n, 0);
  });
  check('second tick is idempotent (no new marks, no new ledger rows)', () => {
    assert.equal(res.t2.status, 200, res.t2.text);
    assert.equal(res.t2.json.data.marked_absent, 0);
    assert.equal(d1(`SELECT COUNT(*) AS n FROM attendance_notification_logs l JOIN students s ON s.id = l.student_id WHERE s.student_id = '${SID}' AND l.attendance_date = '${DAY}'`)[0].n, 1);
  });

  console.log('\n=== single-session school (enable_afternoon=0): no synthetic Half-Day ===');
  // This is the PRODUCTION configuration. A lone morning check-in must stay
  // Present and must NOT be converted into an afternoon Half-Day row.
  d1(`UPDATE settings SET setting_value = '0' WHERE setting_key = 'enable_afternoon'`);
  d1(`UPDATE attendance SET status='Present', scanner_source='qr', time_in='${DAY} 00:05:00', remarks=NULL
        WHERE attendance_date='${DAY}' AND session='morning'
          AND student_id IN (SELECT id FROM students WHERE student_id='${SID}')`);

  if (MODE !== 'remote') { await startLocal(); auth = await login(); }
  res.t3 = await tick(auth, DAY);
  res.t3rep = await getJson(auth, `/backend/attendance_stats.php?action=get_report&date=${DAY}&students=1`);
  if (MODE !== 'remote') { stopLocal(); await new Promise((r) => setTimeout(r, 800)); }

  check('single-session: no Half-Day conversion is performed', () => {
    assert.equal(res.t3.status, 200, res.t3.text);
    assert.equal(res.t3.json.data.half_day, 0, JSON.stringify(res.t3.json.data));
  });
  check('single-session: no synthetic afternoon row is written', () => {
    const rows = d1(`SELECT session FROM attendance
                      WHERE attendance_date='${DAY}'
                        AND student_id IN (SELECT id FROM students WHERE student_id='${SID}')`);
    assert.equal(rows.filter((x) => x.session === 'afternoon').length, 0, JSON.stringify(rows));
  });
  check('single-session: morning Present is reported as Present (never forced to Half-Day)', () => {
    const stu = (res.t3rep.data?.students || []).find((s) => s.student_id === SID) || res.t3rep.data?.students?.[0];
    assert.ok(stu, JSON.stringify(res.t3rep).slice(0, 300));
    assert.equal(stu.status, 'Present');
  });
  check('single-session: no half_day ledger notification', () => {
    const types = d1(`SELECT notification_type FROM attendance_notification_logs l
                        JOIN students s ON s.id=l.student_id WHERE s.student_id='${SID}' AND l.attendance_date='${DAY}'`)
      .map((x) => x.notification_type);
    assert.ok(!types.includes('half_day'), JSON.stringify(types));
  });

  console.log('\n=== two-session school (enable_afternoon=1): morning-only still Half-Day ===');
  d1(`UPDATE settings SET setting_value = '1' WHERE setting_key = 'enable_afternoon'`);
  if (MODE !== 'remote') { await startLocal(); auth = await login(); }
  res.t4 = await tick(auth, DAY);
  res.t4rep = await getJson(auth, `/backend/attendance_stats.php?action=get_report&date=${DAY}&students=1`);
  if (MODE !== 'remote') { stopLocal(); await new Promise((r) => setTimeout(r, 800)); }
  check('two-session: morning-only finalized day resolves to Half-Day', () => {
    assert.equal(res.t4.status, 200, res.t4.text);
    const stu = (res.t4rep.data?.students || []).find((s) => s.student_id === SID) || res.t4rep.data?.students?.[0];
    assert.ok(stu, JSON.stringify(res.t4rep).slice(0, 300));
    assert.equal(stu.status, 'Half-Day');
  });
  check('two-session: the afternoon session carries a real row', () => {
    const rows = d1(`SELECT session, status FROM attendance
                      WHERE attendance_date='${DAY}'
                        AND student_id IN (SELECT id FROM students WHERE student_id='${SID}')`);
    assert.ok(rows.some((x) => x.session === 'afternoon'), JSON.stringify(rows));
  });
  // Restore the production (single-session) configuration.
  d1(`UPDATE settings SET setting_value = '0' WHERE setting_key = 'enable_afternoon'`);

  console.log('\n=== absence policy (clock-driven, no explicit date) ===');
  const TODAY = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
  // Make the morning Time-In window already closed for the whole day, and keep
  // the Time-Out stages quiet, so a clock-driven tick would mark every eligible
  // active student absent.
  d1(`UPDATE settings SET setting_value = '00:00' WHERE setting_key = 'time_in_start'`);
  d1(`UPDATE settings SET setting_value = '00:01' WHERE setting_key = 'time_in_end'`);
  d1(`UPDATE settings SET setting_value = '23:00' WHERE setting_key = 'time_out_start'`);
  d1(`UPDATE settings SET setting_value = '23:58' WHERE setting_key = 'time_out_end'`);
  d1(`DELETE FROM attendance WHERE attendance_date = '${TODAY}'
        AND student_id IN (SELECT id FROM students WHERE student_id IN ('${SID}','${SID2}'))`);
  // One real scan in 7/A: proves the school is operating and that a valid
  // Time-In scan is never overwritten by the absence sweep.
  d1(`INSERT INTO attendance (student_id, attendance_date, session, status, time_in, scanner_source)
      VALUES ((SELECT id FROM students WHERE student_id = '${SID}'), '${TODAY}', 'morning', 'Present',
              '${TODAY} 07:00:00', 'qr')`);

  if (MODE !== 'remote') { await startLocal(); auth = await login(); }
  res.gate1 = await tickToday(auth);
  if (MODE !== 'remote') { stopLocal(); await new Promise((r) => setTimeout(r, 800)); }
  check('whole-school policy: every eligible student without a record is marked Absent (scan or no scan)', () => {
    if (res.gate1.json?.data?.skipped === 'non_school_day') { console.log('       (non-school day: skipped)'); return; }
    assert.equal(res.gate1.status, 200, res.gate1.text);
    // SID has a valid 'qr' Time-In row and must NOT be overwritten.
    const mine = d1(`SELECT a.status, a.scanner_source FROM attendance a JOIN students s ON s.id = a.student_id
                       WHERE s.student_id = '${SID}' AND a.attendance_date = '${TODAY}'`);
    assert.equal(mine.length, 1, JSON.stringify(mine));
    assert.equal(mine[0].status, 'Present');
    assert.equal(mine[0].scanner_source, 'qr');
    // SID2 (zero scans, different class) MUST now be marked Absent — the zero-scan
    // gate is gone; the calendar + settings decide, not scan counts.
    const other = d1(`SELECT a.status, a.scanner_source FROM attendance a JOIN students s ON s.id = a.student_id
                        WHERE s.student_id = '${SID2}' AND a.attendance_date = '${TODAY}'`);
    assert.equal(other.length, 1, JSON.stringify(other));
    assert.equal(other[0].status, 'Absent');
    assert.equal(other[0].scanner_source, 'system');
    assert.ok(res.gate1.json.data.marked_absent >= 1, JSON.stringify(res.gate1.json.data));
  });

  console.log('\n=== future dates never mark ===');

  console.log('\n=== future dates never mark ===');
  if (MODE !== 'remote') { await startLocal(); auth = await login(); }
  res.t5 = await tick(auth, '2030-01-02');
  if (MODE !== 'remote') { stopLocal(); await new Promise((r) => setTimeout(r, 800)); }
  check('future tick marks nothing', () => assert.equal(res.t5.json.data.marked_absent, 0));
} finally {
  stopLocal();
  try { cleanup(); } catch (e) { console.log(`  (cleanup warning: ${e.message})`); }
  if (MODE !== 'remote') {
    const left = (() => { try { return d1(`SELECT COUNT(*) AS n FROM students WHERE student_id='${SID}'`)[0].n; } catch { return -1; } })();
    if (left === 0) console.log('  ok   fixture teardown left no rows');
    else console.log(`  note teardown state: ${left}`);
    try { rmSync('./.d1tmp', { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

console.log(`\nautomation fixture (${MODE}): ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
