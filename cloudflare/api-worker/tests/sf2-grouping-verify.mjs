/**
 * Regression: SF2 Record page organizes students into the correct sex blocks.
 *
 * Drives the REAL shipped renderer (`site/js/attendance/sheet.js`
 * `renderAttendanceSheet`) inside headless Chrome against a private local
 * Worker, feeding it a controlled MIXED class, then inspects the rendered DOM:
 *   - every student appears exactly once (nobody is silently dropped);
 *   - the order is Male* then Female* then Other* (unrecognised/missing gender);
 *   - students are name-sorted within each block;
 *   - the "No." column is continuous 1..N across blocks;
 *   - the Male/Female/Others/Combined total rows are present.
 *
 * No production access. Private D1 + `wrangler dev` only.
 *   node tests/sf2-grouping-verify.mjs
 */
import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const PORT = Number(process.env.GRP_PORT || 8794);
const CDP = Number(process.env.GRP_CDP || 9455);
const PERSIST = './.d1grp/state';
const BASE = `http://127.0.0.1:${PORT}`;
const PW = 'TestPass123!';
const OUT = path.resolve('sf2-grouping-out');
const CHROME = process.env.CHROME_BIN || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const WENV = { ...process.env, WRANGLER_SEND_METRICS: 'false' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0, failed = 0;
const check = (name, fn) => {
  try { fn(); passed++; console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); }
};

function d1(sql) {
  const one = String(sql).replace(/\s*\n\s*/g, ' ').trim();
  execFileSync(`npx --yes wrangler@4 d1 execute attendsync-db --local --json --command "${one}" --persist-to=${PERSIST}`,
    { encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV });
}
function d1File(p) {
  execFileSync(`npx --yes wrangler@4 d1 execute attendsync-db --local --json --persist-to=${PERSIST} --file=${p}`,
    { encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV });
}

let child = null;
async function startLocal() {
  child = spawn('npx', ['--yes', 'wrangler@4', 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--local', `--persist-to=${PERSIST}`],
    { shell: true, stdio: 'ignore', env: WENV });
  const deadline = Date.now() + 120000;
  for (;;) {
    try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(4000) }); if (r.ok) return; } catch { /* not up */ }
    if (Date.now() > deadline) throw new Error('local dev server did not become healthy');
    await sleep(1500);
  }
}
function stopLocal() { if (child) { try { execFileSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } catch { /* gone */ } child = null; } }

// ---------------------------------------------------------------- CDP
function httpJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } }); });
    req.on('error', reject); req.end();
  });
}
let ws; let nextId = 1; const pending = new Map(); let sessionId = null;
function connect(url) {
  return new Promise((resolve, reject) => {
    ws = new WebSocket(url);
    ws.onopen = resolve; ws.onerror = reject;
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) { const { resolve: r, reject: j } = pending.get(msg.id); pending.delete(msg.id); if (msg.error) j(new Error(msg.error.message)); else r(msg.result); }
    };
  });
}
function send(method, params = {}, sid) { const id = nextId++; ws.send(JSON.stringify(sid ? { id, method, params, sessionId: sid } : { id, method, params })); return new Promise((resolve, reject) => pending.set(id, { resolve, reject })); }
const cmd = (m, p = {}) => send(m, p, sessionId);
async function evaluate(expression, awaitPromise = false) {
  const r = await cmd('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
  if (r.exceptionDetails) throw new Error('page exception: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result?.value;
}
async function waitForEval(expr, timeoutMs) {
  const start = Date.now();
  for (;;) {
    const v = await evaluate(expr).catch(() => false);
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error('timeout waiting for: ' + expr.slice(0, 80));
    await sleep(250);
  }
}

// ==================================================================== main
let chrome = null;
try {
  console.log(`sf2-grouping fixture | local worker ${BASE}`);
  fs.rmSync('./.d1grp', { recursive: true, force: true });
  fs.mkdirSync('./.d1grp', { recursive: true });
  fs.mkdirSync(OUT, { recursive: true });
  d1('SELECT 1');
  d1File('../d1/schema.sql');
  d1File('../d1/seed.sql');
  await startLocal();

  chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${CDP}`, `--user-data-dir=${path.join(OUT, 'profile')}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1600,1200', 'about:blank'], { stdio: 'ignore' });
  await waitForEval('1', 1).catch(() => {});
  const version = await (async () => { const s = Date.now(); for (;;) { try { const v = await httpJson(`http://127.0.0.1:${CDP}/json/version`); if (v.Browser) return v; } catch { /* */ } if (Date.now() - s > 30000) throw new Error('chrome CDP not ready'); await sleep(500); } })();
  await connect(version.webSocketDebuggerUrl);
  const { targetId } = await send('Target.createTarget', { url: BASE + '/' });
  const att = await send('Target.attachToTarget', { targetId, flatten: true });
  sessionId = att.sessionId;
  await cmd('Page.enable'); await cmd('Runtime.enable');

  await waitForEval(`document.readyState === 'complete' && !!document.getElementById('username')`, 30000);
  await evaluate(`(() => { document.getElementById('username').value = 'admin'; document.getElementById('password').value = ${JSON.stringify(PW)}; document.getElementById('loginForm').dispatchEvent(new Event('submit', { cancelable: true })); return true; })()`);
  await waitForEval(`!!sessionStorage.getItem('currentUser')`, 20000);
  await evaluate(`window.location.hash = '#/consolidated'`);
  await waitForEval(`typeof renderAttendanceSheet === 'function' && !!document.getElementById('matrixBody')`, 30000);

  const result = await evaluate(`(() => {
    const mk = (id, code, first, mid, last, gender) => ({
      id, student_id: code, full_name: first + ' ' + last, first_name: first, middle_name: mid, last_name: last,
      grade: '7', section: 'A', gender,
      attendance: [{ date: '2026-10-01', status: 'Present' }, { date: '2026-10-02', status: 'Absent' }],
    });
    const students = [
      mk(101, 'S-101', 'Aaron', 'Q', 'Zulu', 'Male'),
      mk(102, 'S-102', 'Ben', '', 'Alpha', 'Male'),
      mk(103, 'S-103', 'Cara', 'R', 'Delta', 'Female'),
      mk(104, 'S-104', 'Dina', '', 'Bravo', 'Female'),
      mk(105, 'S-105', 'Eve', '', 'Echo', 'Other'),
      mk(106, 'S-106', 'Fay', '', 'Foxtrot', undefined),
    ];
    const schoolDays = [
      { date: '2026-10-01', day: 1, weekday: 4 },
      { date: '2026-10-02', day: 2, weekday: 5 },
      { date: '2026-10-05', day: 5, weekday: 1 },
    ];
    window.__err = null;
    try { renderAttendanceSheet(students, 10, 2026, 31, schoolDays); }
    catch (e) { window.__err = String(e && e.stack || e); }
    const rows = [...document.querySelectorAll('#matrixBody tr[data-student-id]')];
    return {
      error: window.__err,
      inputCount: students.length,
      rows: rows.map((r) => ({
        gender: r.dataset.gender,
        no: (r.querySelector('td.col-no') || {}).textContent,
        name: r.dataset.studentName,
        code: r.dataset.studentCode,
      })),
      totals: {
        male: !!document.querySelector('tr.male-totals'),
        female: !!document.querySelector('tr.female-totals'),
        other: !!document.querySelector('tr.other-totals'),
        combined: !!document.querySelector('tr.combined-totals'),
      },
      maleBlockHeader: !!(document.querySelector('tr.male-totals')),
    };
  })()`);

  if (result.error) throw new Error('renderAttendanceSheet threw: ' + result.error);
  const rows = result.rows;
  const genders = rows.map((r) => r.gender);
  const nos = rows.map((r) => Number(r.no));

  console.log('  rendered rows:', JSON.stringify(rows.map((r) => `${r.no}.${r.name}<${r.gender}>`)));

  check('renderer produced rows', () => { if (rows.length !== 6) throw new Error(`rows=${rows.length}`); });
  check('no student silently dropped (all 6 rendered)', () => { if (rows.length !== result.inputCount) throw new Error(`${rows.length} != ${result.inputCount}`); });
  check('order is Male*, Female*, Other*', () => {
    const expect = ['Male', 'Male', 'Female', 'Female', 'Other', 'Other'];
    if (JSON.stringify(genders) !== JSON.stringify(expect)) throw new Error(`got ${JSON.stringify(genders)}`);
  });
  check('students are name-sorted within each block', () => {
    if (rows[0].name !== 'Alpha, Ben' || rows[1].name !== 'Zulu, Aaron Q.') throw new Error(`male order ${rows[0].name} / ${rows[1].name}`);
    if (rows[2].name !== 'Bravo, Dina' || rows[3].name !== 'Delta, Cara R.') throw new Error(`female order ${rows[2].name} / ${rows[3].name}`);
  });
  check('"No." column is continuous 1..N', () => {
    if (JSON.stringify(nos) !== JSON.stringify([1, 2, 3, 4, 5, 6])) throw new Error(`got ${JSON.stringify(nos)}`);
  });
  check('missing/unrecognised gender is kept in the Other block (never dropped)', () => {
    if (genders.filter((g) => g === 'Other').length !== 2) throw new Error('expected 2 Other rows');
  });
  check('Male/Female/Others/Combined total rows present', () => {
    if (!result.totals.male || !result.totals.female || !result.totals.other || !result.totals.combined) throw new Error(JSON.stringify(result.totals));
  });
} finally {
  try { if (chrome) chrome.kill(); } catch { /* */ }
  stopLocal();
  if (process.env.GRP_KEEP !== '1') { try { fs.rmSync('./.d1grp', { recursive: true, force: true }); } catch { /* */ } }
}

console.log(`\nsf2-grouping: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
