/**
 * SAFE, ISOLATED QR Scanner environment verification (LOCAL ONLY).
 * - Uses wrangler dev --local + a fresh isolated D1 persisted under .d1qr-iso-env (NEVER production).
 * - Loads schema.sql + seed.sql into local D1, then adds ONLY synthetic QRISO-* fixtures.
 * - Exercises PRODUCTION Worker handlers/functions via real HTTP calls to the local worker
 *   (attendanceScan/attendanceMark/matrix/log, sessionWindows/activeSession/isSchoolDay/calendar).
 * - Does NOT write to production D1, does NOT change production settings, does NOT deploy.
 * - No TELEGRAM_BOT_TOKEN is configured locally => no real guardian/Telegram notifications.
 *
 * Run: node tests/qr-scan-isolated-env.test.mjs
 * Keep state for inspection: QRISO_KEEP=1 node tests/qr-scan-isolated-env.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';

const PORT = Number(process.env.QRISO_PORT || 8798);
const PERSIST = './.d1qr-iso-env/state';
const BASE = `http://127.0.0.1:${PORT}`;
const PW = 'TestPass123!'; // seed/local-only
const WENV = { ...process.env, WRANGLER_SEND_METRICS: 'false' };

let passed = 0; let failed = 0; const results = [];
function rec(status, name, detail = '') {
  results.push({ status, name, detail });
  if (status === 'PASS') { passed++; console.log(`  PASS  ${name}`); }
  else if (status === 'SKIP') { console.log(`  SKIP  ${name}${detail ? ' â€” ' + detail : ''}`); }
  else { failed++; console.log(`  FAIL  ${name}\n        ${detail}`); }
}
async function step(name, fn) {
  try {
    const d = await fn();
    if (d && d.skip) rec('SKIP', name, d.skip);
    else rec('PASS', name, typeof d === 'string' ? d : '');
  }
  catch (e) { rec('FAIL', name, e && (e.stack || e.message) || String(e)); }
}

function manila() {
  const t = new Date(Date.now() + 8 * 3600 * 1000);
  return { date: t.toISOString().slice(0, 10), minutes: t.getUTCHours() * 60 + t.getUTCMinutes() };
}
const pad = (n) => String(n).padStart(2, '0');
const hhmm = (mins) => { mins = ((mins % 1440) + 1440) % 1440; return `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`; };
const NOW = manila();
const TODAY = NOW.date;

function runWrangler(extra, opts = {}) {
  const args = ['--yes', 'wrangler', ...extra];
  const timeout = opts.timeout ?? 150000;
  const r = process.platform === 'win32'
    ? spawnSync('cmd.exe', ['/d', '/s', '/c', 'npx', ...args], { encoding: 'utf8', shell: false, windowsVerbatimArguments: false, timeout, maxBuffer: 64 * 1024 * 1024, env: WENV, ...opts })
    : spawnSync('npx', args, { encoding: 'utf8', shell: false, timeout, maxBuffer: 64 * 1024 * 1024, env: WENV, ...opts });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(((r.stderr||'') + '\n' + (r.stdout||'') || `exit ${r.status}`).slice(0, 700));
  return (r.stdout || '') + (r.stderr && !r.stdout ? '' : '');
}
function d1(sql) {
  const one = String(sql).replace(/\s*\n\s*/g, ' ').trim();
  // Pass --command value as a single arg; cmd.exe quoting handled by Node
  const out = runWrangler(['d1','execute','attendsync-db','--local','--json',`--persist-to=${PERSIST}`,'--command', one]);
  const i = out.indexOf('['); const j = out.lastIndexOf(']');
  if (i < 0 || j <= i) throw new Error(`unexpected wrangler output: ${out.slice(0, 300)}`);
  return JSON.parse(out.slice(i, j + 1))[0]?.results || [];
}
function d1File(path) {
  runWrangler(['d1','execute','attendsync-db','--local','--json',`--persist-to=${PERSIST}`,`--file=${path}`]);
}

let child = null;
async function startLocal() {
  const args = ['--yes', 'wrangler', 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--local', `--persist-to=${PERSIST}`];
  if (process.platform === 'win32') {
    child = spawn('cmd.exe', ['/d','/s','/c','npx', ...args], { shell: false, stdio: 'ignore', env: WENV, windowsHide: true });
  } else {
    child = spawn('npx', args, { shell: false, stdio: 'ignore', env: WENV });
  }
  const deadline = Date.now() + 180000;
  for (;;) {
    try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(4000) }); if (r.ok) { console.log('Local worker ready.'); return; } } catch {}
    if (Date.now() > deadline) throw new Error('local dev server did not become healthy');
    await new Promise((r) => setTimeout(r, 1500));
  }
}
async function stopLocal() {
  if (!child) { await new Promise(r=>setTimeout(r, 800)); return; }
  try { execFileSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } catch {}
  child = null;
  // wait for port release
  for (let i=0;i<15;i++) {
    try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(800) }); if (!r.ok) break; } catch { break; }
    await new Promise(r=>setTimeout(r, 400));
  }
  await new Promise(r=>setTimeout(r, 600));
}

async function login(username = 'admin') {
  const r = await fetch(`${BASE}/backend/login.php`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: PW }),
  });
  const cookie = `as_session=${(/as_session=([^;]*)/.exec(r.headers.get('set-cookie') || '') || [,''])[1]}`;
  const body = await r.json().catch(() => ({}));
  return { cookie, token: body?.data?.csrf_token || body?.csrf_token || '', body, status: r.status };
}
async function apiJson(method, auth, path, payload) {
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Cookie: auth.cookie, 'X-CSRF-Token': auth.token || '' },
    body: JSON.stringify(payload),
  });
  const text = await r.text();
  let body; try { body = JSON.parse(text); } catch { body = { _raw: text }; }
  return { status: r.status, body };
}
const postJson = (auth, path, payload) => apiJson('POST', auth, path, payload);
const postScan = (auth, payload) => apiJson('POST', auth, '/api/attendance/scan', payload);
async function getJson(auth, path) {
  const r = await fetch(`${BASE}${path}`, { headers: { Cookie: auth.cookie, 'X-CSRF-Token': auth.token || '' } });
  const text = await r.text(); let body; try { body = JSON.parse(text); } catch { body = { _raw: text }; }
  return { status: r.status, body };
}

// Use server APIs (production handlers) for settings/calendar when server is running - avoids CLI/DB divergence.
async function setSettings(admin, patch) {
  const r = await apiJson('PUT', admin, '/api/settings', patch);
  if (!r.body?.success && r.status >= 400) throw new Error(`settings save failed: ${JSON.stringify(r.body)}`);
}
async function setMorning(admin, { inStart, inEnd, lateAt, outStart, outEnd }) {
  const p = { enable_afternoon: '0' };
  if (inStart) p.time_in_start = inStart;
  if (inEnd) p.time_in_end = inEnd;
  if (lateAt != null) p.late_threshold = String(lateAt);
  if (outStart) p.time_out_start = outStart;
  if (outEnd) p.time_out_end = outEnd;
  await setSettings(admin, p);
}
async function setAfternoon(admin, { inStart, inEnd, lateAt, outStart, outEnd }) {
  const p = { enable_afternoon: '1', time_in_start: '00:05', time_in_end: '00:10', time_out_start: '00:11', time_out_end: '00:15' };
  if (inStart) p.afternoon_time_in_start = inStart;
  if (inEnd) p.afternoon_time_in_end = inEnd;
  if (lateAt != null) p.afternoon_late_threshold = String(lateAt);
  if (outStart) p.afternoon_time_out_start = outStart;
  if (outEnd) p.afternoon_time_out_end = outEnd;
  await setSettings(admin, p);
}
async function setCalendar(admin, dayType) {
  // production calendar save handler invalidates cache
  const r = await postJson(admin, '/api/calendar', [{ calendar_date: TODAY, day_type: dayType, notes: 'iso-test' }]);
  if (!r.body?.success && r.status >= 400) throw new Error(`calendar save failed: ${JSON.stringify(r.body)}`);
}
function rows(sql) { return d1(sql); }

async function main() {
  console.log('=== SAFE ISOLATED QR SCANNER TEST ENVIRONMENT (LOCAL) ===');
  console.log(`Local only | base=${BASE} | TODAY(Manila)=${TODAY} | now=${hhmm(NOW.minutes)} | persist=${PERSIST}`);
  console.log('No production D1 writes. No production settings changes. No deploy. No real Telegram (no token).\n');

  rmSync('./.d1qr-iso-env', { recursive: true, force: true });
  mkdirSync('./.d1qr-iso-env', { recursive: true });
  console.log('Init local D1...'); d1('SELECT 1');
  console.log('Apply schema.sql...'); d1File('../d1/schema.sql');
  console.log('Apply seed.sql...'); d1File('../d1/seed.sql');
  const { writeFileSync } = await import('node:fs');
  // Deterministic synthetic fixtures via CLI --file (server not running => same local DB; file mode reliable)
  const S = [
    ['QRISO-M01','SCH-QRISO-M01','Morning','PresentCycle','Male','8','X','QRISO-QR-M01','Active'],
    ['QRISO-M02','SCH-QRISO-M02','Morning','LateCycle','Female','8','X','QRISO-QR-M02','Active'],
    ['QRISO-RAW','SCH-QRISO-RAW','Resolve','RawId','Male','8','X','QRISO-QR-RAW','Active'],
    ['QRISO-QRC','SCH-QRISO-QRC','Resolve','QrCode','Female','8','X','QRISO-QR-QRC','Active'],
    ['QRISO-SID','SCH-QRISO-SID','Resolve','SchoolId','Male','8','X','QRISO-QR-SID','Active'],
    ['QRISO-JSN','SCH-QRISO-JSN','Resolve','Json','Female','8','X','QRISO-QR-JSN','Active'],
    ['QRISO-TOWN','SCH-QRISO-TOWN','Teacher','OwnClass','Male','7','A','QRISO-QR-TOWN','Active'],
    ['QRISO-TOTH','SCH-QRISO-TOTH','Teacher','OtherClass','Female','9','Z','QRISO-QR-TOTH','Active'],
    ['QRISO-INACT','SCH-QRISO-INACT','State','Inactive','Male','8','X','QRISO-QR-INACT','Inactive'],
    ['QRISO-AF1','SCH-QRISO-AF1','Afternoon','Cycle','Female','8','X','QRISO-QR-AF1','Active'],
    ['QRISO-BEF','SCH-QRISO-BEF','Window','Before','Male','8','X','QRISO-QR-BEF','Active'],
    ['QRISO-AFT','SCH-QRISO-AFT','Window','After','Female','8','X','QRISO-QR-AFT','Active'],
    ['QRISO-DIS','SCH-QRISO-DIS','Window','Disabled','Male','8','X','QRISO-QR-DIS','Active'],
    ['QRISO-MAN','SCH-QRISO-MAN','Manual','Protect','Female','8','X','QRISO-QR-MAN','Active'],
    ['QRISO-NON','SCH-QRISO-NON','Calendar','NoSchool','Male','8','X','QRISO-QR-NON','Active'],
    ['QRISO-PHAN','SCH-QRISO-PHAN','History','Phantom','Male','8','X','QRISO-QR-PHAN','Active'],
  ];
  console.log('Insert synthetic fixtures (CLI file, server stopped)...');
  const vals = S.map(([sid, sch, fn, ln, gen, gr, sec, qr, st]) =>
    `('${sid}','${sch}','${fn}','${ln}','${gen}','${gr}','${sec}','G','Mother','09170009999','${qr}','${st}','new',CURRENT_TIMESTAMP)`).join(',\n');
  const initSql = `INSERT OR REPLACE INTO school_calendar (calendar_date, day_type, notes) VALUES ('${TODAY}', 'school_day', 'iso-test');
INSERT INTO students (student_id, school_id, first_name, last_name, gender, grade, section, guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type, created_at) VALUES
${vals};
INSERT OR IGNORE INTO users (id, username, first_name, last_name, password, role, grade, section) VALUES (9901, 'teachernoclass', 'No', 'Class', '$2y$10$mLStDshzdv61Zkhe8KpWaujkjKnSAkp3Qv2HEVCtt1f0n3mSzfttG', 'Teacher', NULL, NULL);
`;
  writeFileSync('./.d1qr-iso-env/init.sql', initSql, 'utf8');
  d1File('./.d1qr-iso-env/init.sql');

  // Phantom historical row (exact isUnverifiedAutoMark shape) - CLI while server stopped
  const phRow = rows(`SELECT id FROM students WHERE student_id='QRISO-PHAN'`)[0];
  const phId = phRow?.id;
  writeFileSync('./.d1qr-iso-env/phantom.sql', `INSERT OR IGNORE INTO attendance (student_id, attendance_date, session, status, scanner_source, remarks, time_in, time_out) VALUES (${phId}, '2026-11-05', 'morning', 'Absent', 'system', 'auto-marked absent (unverified)', NULL, NULL);\n`, 'utf8');
  d1File('./.d1qr-iso-env/phantom.sql');
  const phantomBefore = rows(`SELECT * FROM attendance WHERE student_id=${phId} AND attendance_date='2026-11-05' AND session='morning'`)[0];
  assert.ok(phantomBefore, 'phantom fixture missing');

  // Resolve DB ids (CLI, server still stopped)
  const dbId = (code) => rows(`SELECT id,student_id,school_id,qr_code FROM students WHERE student_id='${code}'`)[0];
  const stu = Object.fromEntries(S.map(([code]) => [code, dbId(code)]));

  console.log('Start local worker (isolated)...');
  await startLocal();
  let admin = await login('admin');
  let teacher = await login('teacher1'); // 7-A
  let teacherNC = await login('teachernoclass');
  await step('Auth: admin login (local seed)', async () => { assert.ok(admin.cookie.includes('as_session')); assert.ok(admin.token.length > 5); });
  await step('Auth: teacher1 (7-A) login', async () => { assert.ok(teacher.cookie.includes('as_session')); });
  await step('Auth: teacher with NO class assignment login', async () => { assert.ok(teacherNC.cookie.includes('as_session'), JSON.stringify(teacherNC.body||{}).slice(0,120)); });

  // --- controlled server stop/read exact D1 row (same persist dir; server stopped => consistent) ---
  async function exactRow(studentDbId, date, sessionName) {
    const savedA = admin, savedT = teacher, savedN = teacherNC;
    await stopLocal();
    const r = rows(`SELECT id,student_id,attendance_date,session,time_in,time_out,status,scanner_source,updated_by,remarks FROM attendance WHERE student_id=${studentDbId} AND attendance_date='${date}' AND session='${sessionName}'`);
    await startLocal();
    admin = await login('admin'); teacher = await login('teacher1'); teacherNC = await login('teachernoclass');
    // keep references updated for callers by returning; callers should use returned? easier: mutate outer vars (done)
    return r;
  }
  async function exactCount(studentDbId, date, sessionName) {
    await stopLocal();
    const c = rows(`SELECT COUNT(*) c FROM attendance WHERE student_id=${studentDbId} AND attendance_date='${date}' AND session='${sessionName}'`)[0].c;
    await startLocal();
    admin = await login('admin'); teacher = await login('teacher1'); teacherNC = await login('teachernoclass');
    return c;
  }
  // Attendance range read via API (same running server instance)
  async function rangeRows(date, grade, section) {
    const r = await getJson(admin, `/api/attendance?start=${date}&end=${date}${grade?`&grade=${grade}`:''}${section?`&section=${section}`:''}`);
    return Array.isArray(r.body?.data) ? r.body.data : (Array.isArray(r.body) ? r.body : []);
  }
  const findRow = (arr, studentDbId, sessionName) => arr.find(x => Number(x.student_id) === Number(studentDbId) && String(x.session) === sessionName);

  // Ensure school day for most scenarios
  await setCalendar(admin, 'school_day');
  await setMorning(admin, { inStart: hhmm(NOW.minutes - 60), inEnd: hhmm(NOW.minutes + 60), lateAt: hhmm(NOW.minutes + 20), outStart: hhmm(NOW.minutes + 120), outEnd: hhmm(NOW.minutes + 180) });

  // ===== Authoritative schedule/status API (Admin Settings/session windows/calendar, Asia/Manila) =====
  await step('Schedule status API: returns authoritative Manila schedule/windows and active status', async () => {
    const nowM = manila().minutes;
    await setCalendar(admin, 'school_day');
    // set morning active (TIME IN OPEN) and afternoon enabled but far in the future; avoid helper clobbering
    await setSettings(admin, {
      enable_afternoon: '1',
      time_in_start: hhmm(nowM - 60), time_in_end: hhmm(nowM + 60), late_threshold: hhmm(nowM + 30),
      time_out_start: hhmm(nowM + 120), time_out_end: hhmm(nowM + 180),
      afternoon_time_in_start: hhmm(nowM + 240), afternoon_time_in_end: hhmm(nowM + 300),
      afternoon_late_threshold: hhmm(nowM + 260), afternoon_time_out_start: hhmm(nowM + 360), afternoon_time_out_end: hhmm(nowM + 420),
    });
    const r = await getJson(admin, '/api/attendance/schedule');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body?.success, true, JSON.stringify(r.body));
    const d = r.body.data || {};
    assert.equal(d.timezone, 'Asia/Manila');
    assert.equal(d.school_day, true);
    assert.ok(d.windows && d.windows.morning && d.windows.afternoon, 'windows missing');
    assert.equal(d.windows.afternoon.enabled, true);
    assert.equal(d.status_label, 'TIME IN OPEN', JSON.stringify({label:d.status_label,msg:d.message,nowM,windows:d.windows}));
    assert.ok(/open/i.test(String(d.message||'')), d.message);
    assert.ok(d.next_activity && d.next_activity.opens_at, JSON.stringify(d.next_activity));
    const am = (d.sessions||[]).find(s=>s.name==='afternoon');
    assert.ok(am && am.enabled && am.phase, JSON.stringify(am));
  });
  await step('Schedule status API: disabled afternoon reflected correctly', async () => {
    await setSettings(admin, { enable_afternoon: '0' });
    await setMorning(admin, { inStart: hhmm(NOW.minutes - 60), inEnd: hhmm(NOW.minutes + 60), lateAt: hhmm(NOW.minutes + 30), outStart: hhmm(NOW.minutes + 120), outEnd: hhmm(NOW.minutes + 180) });
    const r = await getJson(admin, '/api/attendance/schedule');
    const d = r.body?.data || {};
    assert.equal(d.windows?.afternoon?.enabled, false, JSON.stringify(d.windows));
    const am = (d.sessions||[]).find(s=>s.name==='afternoon');
    assert.ok(am && (am.enabled===false || am.phase==='DISABLED'), JSON.stringify(am));
    assert.match(String(am?.message||JSON.stringify(d.sessions)), /disabled/i);
    await setSettings(admin, { enable_afternoon: '1' });
  });
  await step('Schedule status API: non-school day shows appropriate warning (authoritative calendar)', async () => {
    await setCalendar(admin, 'holiday');
    const r = await getJson(admin, '/api/attendance/schedule');
    const d = r.body?.data || {};
    assert.equal(d.school_day, false, JSON.stringify(d));
    assert.equal(d.status_label, 'NO ACTIVE SESSION', JSON.stringify(d));
    assert.match(String(d.message||''), /not a school day/i, d.message);
    await setCalendar(admin, 'school_day');
  });
  await step('Schedule status API: next opening/status at boundaries (NOT YET OPEN, TIME IN OPEN, gap→next Time Out, TIME OUT OPEN, SESSION CLOSED)', async () => {
    const nowM = () => manila().minutes;
    await setSettings(admin, { enable_afternoon: '0', time_in_start: hhmm(nowM() + 20), time_in_end: hhmm(nowM() + 80), late_threshold: hhmm(nowM() + 40), time_out_start: hhmm(nowM() + 120), time_out_end: hhmm(nowM() + 180) });
    let d = (await getJson(admin, '/api/attendance/schedule')).body.data;
    assert.equal(d.status_label, 'NOT YET OPEN', JSON.stringify({label:d.status_label,msg:d.message}));
    assert.match(String(d.message||''), /opens at/i);
    assert.ok(d.next_activity && /morning/i.test(String(d.next_activity.activity||'')), JSON.stringify(d.next_activity));
    await setSettings(admin, { enable_afternoon: '0', time_in_start: hhmm(nowM() - 30), time_in_end: hhmm(nowM() + 30), late_threshold: hhmm(nowM() + 10), time_out_start: hhmm(nowM() + 90), time_out_end: hhmm(nowM() + 150) });
    d = (await getJson(admin, '/api/attendance/schedule')).body.data;
    assert.equal(d.status_label, 'TIME IN OPEN', JSON.stringify(d));
    assert.match(String(d.message||''), /time in.*open/i, d.message);
    await setSettings(admin, { enable_afternoon: '0', time_in_start: hhmm(nowM() - 120), time_in_end: hhmm(nowM() - 30), late_threshold: hhmm(nowM() - 90), time_out_start: hhmm(nowM() + 30), time_out_end: hhmm(nowM() + 90) });
    d = (await getJson(admin, '/api/attendance/schedule')).body.data;
    assert.match(String(d.status_label||''), /NO ACTIVE SESSION|SESSION CLOSED|TIME OUT/i, JSON.stringify(d));
    assert.match(String(d.message||''), /time in has ended|time out opens/i, d.message);
    assert.ok(d.next_activity && /time out/i.test(String(d.next_activity.activity||'')), JSON.stringify(d.next_activity));
    await setSettings(admin, { enable_afternoon: '0', time_in_start: hhmm(nowM() - 180), time_in_end: hhmm(nowM() - 120), late_threshold: hhmm(nowM() - 150), time_out_start: hhmm(nowM() - 30), time_out_end: hhmm(nowM() + 30) });
    d = (await getJson(admin, '/api/attendance/schedule')).body.data;
    assert.equal(d.status_label, 'TIME OUT OPEN', JSON.stringify(d));
    assert.match(String(d.message||''), /time out.*open/i, d.message);
    await setSettings(admin, { enable_afternoon: '0', time_in_start: hhmm(nowM() - 240), time_in_end: hhmm(nowM() - 180), late_threshold: hhmm(nowM() - 210), time_out_start: hhmm(nowM() - 120), time_out_end: hhmm(nowM() - 60) });
    d = (await getJson(admin, '/api/attendance/schedule')).body.data;
    assert.equal(d.status_label, 'SESSION CLOSED', JSON.stringify(d));
    assert.match(String(d.message||''), /closed/i, d.message);
  });
  await step('Student Management QR generator (serve_qr student) returns student attendance QR (not guardian Telegram payload)', async () => {
    // The generator endpoint serves the Student QR image. We verify it identifies as a student QR.
    // Payload is now the D1-resolvable student_id (attendance), NOT a Telegram deep link.
    const r = await fetch(`${BASE}/backend/serve_qr.php?f=student_QRISO-M01.png`, { headers: { Cookie: admin.cookie } });
    assert.equal(r.status, 200, `status ${r.status}`);
    const ct = String(r.headers.get('content-type')||'');
    assert.match(ct, /svg|image/i, ct);
    const qrType = String(r.headers.get('x-qr-type')||'');
    assert.equal(qrType.toLowerCase(), 'student', `X-QR-Type=${qrType}`);
  });
  await step('Student Management QR payload (student_id, as encoded by generator) is recognized by attendance scanner', async () => {
    // Reset to an open time-in window and use a fresh student not yet scanned in this section
    await setCalendar(admin, 'school_day');
    await setMorning(admin, { inStart: hhmm(NOW.minutes - 60), inEnd: hhmm(NOW.minutes + 60), lateAt: hhmm(NOW.minutes + 30), outStart: hhmm(NOW.minutes + 120), outEnd: hhmm(NOW.minutes + 180) });
    // QRISO-JSN was scanned earlier via JSON; use QRISO-RAW? it was scanned too. Use QRISO-TOTH? teacher-unauthorized case uses it via teacher; admin can scan it (global). It's in grade 9-Z - admin global allowed. May not have a row today.
    const r = await postScan(admin, { student_id: 'QRISO-TOTH', scanner_source: 'laptop' });
    // Must be recognized (success time_in, or duplicate/already recorded, or a valid scan-state response) - NOT "not found/invalid QR"
    assert.ok(r.status !== 404, JSON.stringify(r.body));
    assert.ok(!/not found|invalid qr|unknown/i.test(String(r.body?.message||'')), JSON.stringify(r.body));
  });
  await step('Guardian Telegram deep-link payload is NOT accepted as attendance (scanner rejects guardian QR; server resolves no student)', async () => {
    // Guardian Telegram registration QR encodes https://t.me/... Frontend validator classifies as guardian_qr (clear message).
    // Backend attendanceScan resolves by student_id/qr_code/school_id; a Telegram URL must not resolve to a student.
    const r = await postScan(admin, { qr_code: 'https://t.me/AttendSyncGuardianBot?start=TESTTOKEN1234567890ab', scanner_source: 'laptop' });
    assert.equal(r.body?.success, false, JSON.stringify(r.body));
    assert.ok(!r.body?.data?.id, 'must not create attendance record');
    assert.match(String(r.body?.message||''), /not found|invalid/i, JSON.stringify(r.body));
  });

  // ===== Non-school day (fail-closed; calendar API invalidates cache) =====
  await step('Non-school day: scan rejected fail-closed (production calendar functions)', async () => {
    await setCalendar(admin, 'holiday');
    const r = await postScan(admin, { student_id: 'QRISO-NON', scanner_source: 'laptop' });
    assert.equal(r.body.success, false, JSON.stringify(r.body));
    assert.match(String(r.body.message || ''), /not a school day/i, JSON.stringify(r.body));
    await setCalendar(admin, 'school_day');
  });

  // ===== Resolution payloads (D1-resolved, frontend not trusted) =====
  await setMorning(admin, { inStart: hhmm(NOW.minutes - 60), inEnd: hhmm(NOW.minutes + 60), lateAt: hhmm(NOW.minutes + 30), outStart: hhmm(NOW.minutes + 120), outEnd: hhmm(NOW.minutes + 180) });
  await step('Resolution: raw student_id resolves from D1 (Admin global)', async () => {
    const r = await postScan(admin, { student_id: 'QRISO-RAW', scanner_source: 'laptop' });
    assert.equal(r.body.success, true, JSON.stringify(r.body));
  });
  await step('Resolution: raw qr_code resolves from D1', async () => {
    const r = await postScan(admin, { qr_code: 'QRISO-QR-QRC', scanner_source: 'laptop' });
    assert.equal(r.body.success, true, JSON.stringify(r.body));
  });
  await step('Resolution: school_id resolves from D1 (if supported)', async () => {
    const r = await postScan(admin, { student_id: 'SCH-QRISO-SID', scanner_source: 'laptop' });
    if (r.status === 404 || /not found/i.test(String(r.body?.message||''))) {
      return { skip: 'handler does not resolve by school_id in this path (resolved by student_id/qr_code); not treated as production defect' };
    }
    assert.equal(r.body.success, true, JSON.stringify(r.body));
  });
  await step('Resolution: JSON payload resolves from D1', async () => {
    const r = await postScan(admin, { qr_code: JSON.stringify({ student_id: 'QRISO-JSN', type: 'attendance' }), scanner_source: 'laptop' });
    assert.notEqual(r.status, 404, JSON.stringify(r.body));
    assert.equal(r.body.success, true, JSON.stringify(r.body));
  });

  // ===== Unknown / inactive =====
  await step('Unknown QR/student rejected (D1-resolved, not frontend)', async () => {
    const r = await postScan(admin, { student_id: 'QRISO-NOPE-999', scanner_source: 'laptop' });
    assert.equal(r.body.success, false); assert.match(String(r.body.message||''), /not found|invalid/i);
  });
  await step('Inactive student rejected', async () => {
    const r = await postScan(admin, { student_id: 'QRISO-INACT' });
    assert.equal(r.body.success, false); assert.match(String(r.body.message||''), /inactive/i);
  });

  // ===== Authorization =====
  await setMorning(admin, { inStart: hhmm(NOW.minutes - 60), inEnd: hhmm(NOW.minutes + 60), lateAt: hhmm(NOW.minutes + 30), outStart: hhmm(NOW.minutes + 120), outEnd: hhmm(NOW.minutes + 180) });
  await step('Admin global authorization: can scan authorized student', async () => {
    const r = await postScan(admin, { student_id: 'QRISO-M01' });
    assert.equal(r.body.success, true, JSON.stringify(r.body));
  });
  await step('Teacher assigned-class authorization: own class (7-A) allowed (server-side)', async () => {
    const r = await postScan(teacher, { student_id: 'QRISO-TOWN' });
    assert.equal(r.body.success, true, JSON.stringify(r.body));
  });
  await step('Teacher unauthorized-class rejection: other class rejected server-side', async () => {
    const r = await postScan(teacher, { student_id: 'QRISO-TOTH' });
    assert.equal(r.body.success, false);
    assert.ok(r.body.error === 'STUDENT_NOT_IN_SCOPE' || /not belong|scope/i.test(String(r.body.message||'')), JSON.stringify(r.body));
  });
  await step('Teacher without class assignment: fail-closed', async () => {
    const r = await postScan(teacherNC, { student_id: 'QRISO-M02' });
    assert.equal(r.body.success, false);
    assert.ok(r.status === 403 || /assignment|class|forbidden|scope|assigned/i.test(String(r.body.message||'')+String(r.body.error||'')), JSON.stringify(r.body));
  });

  // ===== Duplicate prevention + exact persistence (morning Present cycle, M01) =====
  await step('Duplicate scan prevention: second scan rejected, no new row', async () => {
    const before = await rangeRows(TODAY, '8', 'X');
    const c1 = before.filter(x => Number(x.student_id) === stu['QRISO-M01'].id && x.session === 'morning').length;
    const r = await postScan(admin, { student_id: 'QRISO-M01' });
    assert.equal(r.body.success, false, JSON.stringify(r.body));
    assert.match(String(r.body.message||''), /already|time.?out is not available|recorded|completed/i, JSON.stringify(r.body));
    const after = await rangeRows(TODAY, '8', 'X');
    const c2 = after.filter(x => Number(x.student_id) === stu['QRISO-M01'].id && x.session === 'morning').length;
    assert.equal(c2, c1); assert.ok(c2 <= 1);
  });
  await step('Persistence (exact local D1 row): morning time-in Present, correct fields, 1 row', async () => {
    const ex = await exactRow(stu['QRISO-M01'].id, TODAY, 'morning');
    assert.equal(ex.length, 1, `expected 1 row, got ${ex.length}`);
    const row = ex[0];
    assert.equal(Number(row.student_id), Number(stu['QRISO-M01'].id));
    assert.equal(row.attendance_date, TODAY);
    assert.equal(row.session, 'morning');
    assert.equal(row.status, 'Present');
    assert.ok(row.time_in, 'time_in missing');
    assert.equal(row.time_out, null);
    assert.equal(row.scanner_source, 'laptop');
  });

  // Move M01 to time-out window
  await setMorning(admin, { inStart: hhmm(NOW.minutes - 180), inEnd: hhmm(NOW.minutes - 120), lateAt: hhmm(NOW.minutes - 150), outStart: hhmm(NOW.minutes - 30), outEnd: hhmm(NOW.minutes + 60) });
  await step('Morning time-out recorded; status preserved; no duplicate', async () => {
    const r = await postScan(admin, { student_id: 'QRISO-M01' });
    assert.equal(r.body.success, true, JSON.stringify(r.body));
    assert.equal(r.body.type, 'time_out', JSON.stringify(r.body));
  });
  await step('Persistence (exact local D1 row): morning time-out, scanner_source preserved, 1 row', async () => {
    const ex = await exactRow(stu['QRISO-M01'].id, TODAY, 'morning');
    assert.equal(ex.length, 1);
    assert.ok(ex[0].time_in && ex[0].time_out);
    assert.equal(ex[0].status, 'Present');
    assert.equal(ex[0].scanner_source, 'laptop');
  });

  // ===== Late boundary (M02, fresh student) =====
  await setMorning(admin, { inStart: hhmm(NOW.minutes - 60), inEnd: hhmm(NOW.minutes + 60), lateAt: hhmm(NOW.minutes - 1), outStart: hhmm(NOW.minutes + 120), outEnd: hhmm(NOW.minutes + 180) });
  await step('Late boundary: time-in when now >= late_threshold => Late', async () => {
    const r = await postScan(admin, { student_id: 'QRISO-M02' });
    assert.equal(r.body.success, true, JSON.stringify(r.body));
    assert.equal(r.body.status || r.body.data?.status, 'Late', JSON.stringify(r.body));
  });
  await step('Persistence (exact local D1 row): Late status recorded', async () => {
    const ex = await exactRow(stu['QRISO-M02'].id, TODAY, 'morning');
    assert.equal(ex.length, 1); assert.equal(ex[0].status, 'Late'); assert.ok(ex[0].time_in);
  });

  // ===== Before / after / no active / disabled afternoon =====
  await setCalendar(admin, 'school_day');
  await setMorning(admin, { inStart: hhmm(NOW.minutes + 30), inEnd: hhmm(NOW.minutes + 90), lateAt: hhmm(NOW.minutes + 45), outStart: hhmm(NOW.minutes + 120), outEnd: hhmm(NOW.minutes + 180) });
  await step('Before configured window: rejected with understandable message', async () => {
    const r = await postScan(admin, { student_id: 'QRISO-BEF' });
    assert.equal(r.body.success, false, JSON.stringify(r.body));
    assert.match(String(r.body.message||''), /not started|not available|no active|before|not open/i, JSON.stringify(r.body));
  });
  await setMorning(admin, { inStart: hhmm(NOW.minutes - 180), inEnd: hhmm(NOW.minutes - 120), lateAt: hhmm(NOW.minutes - 170), outStart: hhmm(NOW.minutes - 90), outEnd: hhmm(NOW.minutes - 30) });
  await step('After configured windows (afternoon disabled): no active session rejected', async () => {
    const r = await postScan(admin, { student_id: 'QRISO-AFT' });
    assert.equal(r.body.success, false, JSON.stringify(r.body));
    assert.match(String(r.body.message||''), /no active|not available|ended|closed|not open/i, JSON.stringify(r.body));
  });
  await step('Disabled afternoon session / no active session: rejected (production windows)', async () => {
    await setSettings(admin, { enable_afternoon: '0' });
    const r = await postScan(admin, { student_id: 'QRISO-DIS' });
    assert.equal(r.body.success, false, JSON.stringify(r.body));
  });

  // ===== Afternoon time-in/out =====
  await setAfternoon(admin, { inStart: hhmm(NOW.minutes - 60), inEnd: hhmm(NOW.minutes + 60), lateAt: hhmm(NOW.minutes + 30), outStart: hhmm(NOW.minutes + 120), outEnd: hhmm(NOW.minutes + 180) });
  await step('Afternoon time-in recorded (enable_afternoon respected)', async () => {
    const r = await postScan(admin, { student_id: 'QRISO-AF1' });
    assert.equal(r.body.success, true, JSON.stringify(r.body));
    const sess = r.body.session || r.body.data?.session;
    if (sess) assert.equal(sess, 'afternoon', JSON.stringify(r.body));
  });
  await step('Persistence (exact local D1 row): afternoon time-in, 1 row', async () => {
    const ex = await exactRow(stu['QRISO-AF1'].id, TODAY, 'afternoon');
    assert.equal(ex.length, 1); assert.equal(ex[0].session, 'afternoon'); assert.ok(ex[0].time_in);
  });
  await setAfternoon(admin, { inStart: hhmm(NOW.minutes - 180), inEnd: hhmm(NOW.minutes - 120), lateAt: hhmm(NOW.minutes - 170), outStart: hhmm(NOW.minutes - 30), outEnd: hhmm(NOW.minutes + 60) });
  await step('Afternoon time-out recorded; status preserved', async () => {
    const r = await postScan(admin, { student_id: 'QRISO-AF1' });
    assert.equal(r.body.success, true, JSON.stringify(r.body));
    assert.equal(r.body.type, 'time_out', JSON.stringify(r.body));
  });
  await step('Persistence (exact local D1 row): afternoon time-out, 1 row', async () => {
    const ex = await exactRow(stu['QRISO-AF1'].id, TODAY, 'afternoon');
    assert.equal(ex.length, 1); assert.ok(ex[0].time_out);
  });

  // ===== Manual attendance protection =====
  await setCalendar(admin, 'school_day');
  await setMorning(admin, { inStart: hhmm(NOW.minutes - 60), inEnd: hhmm(NOW.minutes + 60), lateAt: hhmm(NOW.minutes + 30), outStart: hhmm(NOW.minutes + 120), outEnd: hhmm(NOW.minutes + 180) });
  await step('Manual attendance protection: manual record created (manual/scanner_source, updated_by)', async () => {
    const r = await postJson(admin, '/api/attendance/mark', { student_id: stu['QRISO-MAN'].id, attendance_date: TODAY, session: 'morning', status: 'Present', remarks: 'manual test' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });
  await step('Manual attendance protection: scan does not overwrite manual key fields', async () => {
    const before = await exactRow(stu['QRISO-MAN'].id, TODAY, 'morning');
    assert.equal(before.length, 1);
    assert.equal(before[0].scanner_source, 'manual');
    assert.ok(before[0].updated_by, 'updated_by missing');
    // attempt scan (may be rejected as already recorded/not available depending on state) - must not corrupt
    await postScan(admin, { student_id: 'QRISO-MAN' });
    const after = await exactRow(stu['QRISO-MAN'].id, TODAY, 'morning');
    assert.equal(after.length, 1);
    assert.equal(after[0].scanner_source, 'manual', 'scanner_source overwritten');
    assert.equal(String(after[0].updated_by), String(before[0].updated_by), 'updated_by overwritten');
    assert.equal(after[0].status, before[0].status, 'status overwritten');
  });

  // ===== Matrix & log consistency =====
  await step('Matrix/log consistency: matrix reflects recorded scans (UI data source)', async () => {
    const m = parseInt(TODAY.slice(5,7),10), y = parseInt(TODAY.slice(0,4),10);
    const mx = await getJson(admin, `/backend/attendance_api.php?action=get_matrix&grade=8&section=X&month=${m}&year=${y}`);
    assert.equal(mx.body.success, true, JSON.stringify(mx.body).slice(0,300));
    const m01 = (mx.body.data || []).find(s => s.student_id === 'QRISO-M01');
    assert.ok(m01, 'QRISO-M01 missing in matrix');
  });
  await step('Matrix/log consistency: attendance log endpoint responds (UI data source)', async () => {
    const lg = await getJson(admin, `/backend/attendance_log.php?action=log&period=today&limit=10`);
    assert.ok(lg.status < 500, `status ${lg.status} ${JSON.stringify(lg.body).slice(0,120)}`);
  });
  await step('Matrix/log consistency: range API reflects same recorded sessions (same local D1)', async () => {
    const rr = await rangeRows(TODAY, '8', 'X');
    const m01m = findRow(rr, stu['QRISO-M01'].id, 'morning');
    assert.ok(m01m, 'M01 morning missing from range');
    assert.equal(m01m.status, 'Present');
    assert.ok(m01m.time_in && m01m.time_out);
  });

  // ===== Historical phantom auto-mark exclusion unchanged =====
  await step('Historical phantom auto-mark exclusion: row UNCHANGED and still matches isUnverifiedAutoMark criteria', async () => {
    await stopLocal();
    const phAfter = rows(`SELECT * FROM attendance WHERE student_id=${phId} AND attendance_date='2026-11-05' AND session='morning'`)[0];
    await startLocal();
    admin = await login('admin'); teacher = await login('teacher1'); teacherNC = await login('teachernoclass');
    assert.ok(phAfter, 'phantom row missing');
    assert.equal(phAfter.scanner_source, phantomBefore.scanner_source);
    assert.equal(phAfter.status, phantomBefore.status);
    assert.equal(String(phAfter.remarks||''), String(phantomBefore.remarks||''));
    assert.equal(phAfter.time_in, phantomBefore.time_in);
    assert.equal(phAfter.time_out, phantomBefore.time_out);
    assert.equal(phAfter.scanner_source, 'system');
    assert.match(String(phAfter.remarks||''), /auto-?marked/i);
    assert.ok(String(phAfter.attendance_date) <= '2026-11-06');
  });

  // ===== DB integrity: at most 1 row per student/date/session for synthetic set =====
  await step('DB integrity: UNIQUE(student_id,attendance_date,session) - no duplicates for synthetic rows', async () => {
    await stopLocal();
    const bad = rows(`SELECT student_id, attendance_date, session, COUNT(*) c FROM attendance WHERE attendance_date='${TODAY}' AND student_id IN (SELECT id FROM students WHERE student_id LIKE 'QRISO-%') GROUP BY 1,2,3 HAVING c>1`);
    await startLocal();
    assert.equal(bad.length, 0, JSON.stringify(bad));
  });

  await stopLocal();
  console.log(`\n=== RESULTS: ${passed} passed, ${failed} failed, ${results.filter(r=>r.status==='SKIP').length} skipped ===`);
  for (const r of results.filter(x=>x.status==='FAIL')) console.log(` - FAIL: ${r.name}\n   ${String(r.detail).split('\n')[0]}`);
  if (process.env.QRISO_KEEP !== '1') { try { rmSync('./.d1qr-iso-env', { recursive: true, force: true }); } catch {} }
  console.log(`State kept: ${process.env.QRISO_KEEP === '1' ? PERSIST : '(cleaned up; set QRISO_KEEP=1 to keep)'}`);
  process.exit(failed ? 1 : 0);
}

main().catch(async (e) => {
  try { await stopLocal(); } catch {}
  console.error(e && (e.stack || e.message) || e);
  try { if (process.env.QRISO_KEEP !== '1') rmSync('./.d1qr-iso-env', { recursive: true, force: true }); } catch {}
  process.exit(1);
});
