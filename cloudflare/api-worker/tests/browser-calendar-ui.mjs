/**
 * Real-browser verification of the Admin > School Calendar Verification card.
 * Drives an ISOLATED local Worker + D1 (fresh seed, verification forced to
 * 'unverified' to mirror production's default) with headless Chrome over CDP.
 *
 *   $env:API_BASE="http://127.0.0.1:8799"; node tests/browser-calendar-ui.mjs [outdir]
 *
 * Isolated D1 only: this test WRITES calendar rows and flips verification
 * settings (local disposable database). It refuses to run against a live
 * hostname.
 */
import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const BASE = (process.env.API_BASE || 'http://127.0.0.1:8799').replace(/\/+$/, '');
if (!/^http:\/\/(127\.0\.0\.1|localhost)/i.test(BASE)) {
  throw new Error(`Refusing to run against ${BASE} — isolated local Worker only.`);
}
const PERSIST = './.d1calui/state';
const OUT = path.resolve(process.argv[2] || 'calendar-ui-out');
const PORT = parseInt(process.env.CDP_PORT || '9447', 10);
const CHROME = process.env.CHROME_BIN || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const WENV = { ...process.env, WRANGLER_SEND_METRICS: 'false' };

fs.mkdirSync(OUT, { recursive: true });
const profile = path.join(OUT, 'chrome-profile');
fs.mkdirSync(profile, { recursive: true });

const summary = { base: BASE, steps: [], errors: [], checks: {} };
const log = (step, detail) => {
  summary.steps.push({ step, ...(detail && typeof detail === 'object' ? detail : { detail }) });
  console.log(`[cal-ui] ${step}${detail ? ' ' + JSON.stringify(detail) : ''}`);
};
const fail = (msg) => { summary.errors.push(msg); throw new Error(msg); };
const watchdog = setTimeout(() => {
  try { fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify({ ...summary, fatal: 'watchdog' }, null, 2)); } catch {}
  try { chrome.kill(); } catch {}
  process.exit(2);
}, 240000);

// ---------------------------------------------------------- D1 (same as fixture)
function d1(sql) {
  const one = String(sql).replace(/\s*\n\s*/g, ' ').trim();
  if (/["&|<>^%]/.test(one)) throw new Error(`SQL rejected by guard: ${one.slice(0, 80)}`);
  const out = execFileSync(`npx --yes wrangler@4 d1 execute attendsync-db --local --json --persist-to=${PERSIST} --command "${one}"`,
    { encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV });
  const i = out.indexOf('['); const j = out.lastIndexOf(']');
  return JSON.parse(out.slice(i, j + 1))[0]?.results || [];
}
const d1File = (p) => execFileSync(`npx --yes wrangler@4 d1 execute attendsync-db --local --json --persist-to=${PERSIST} --file=${p}`,
  { encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV });

// ---------------------------------------------------------- local worker
console.log('[cal-ui] resetting disposable D1 (schema + seed) ...');
fs.rmSync('./.d1calui', { recursive: true, force: true });
fs.mkdirSync('./.d1calui/state', { recursive: true });
d1('SELECT 1');
d1File('../d1/schema.sql');
d1File('../d1/seed.sql');
// Mirror PRODUCTION: seeded calendar, but verification UNVERIFIED.
d1(`UPDATE settings SET setting_value='unverified' WHERE setting_key='school_calendar_status'`);

let workerChild = null;
async function startLocal() {
  workerChild = spawn('npx', ['--yes', 'wrangler@4', 'dev', '--port', '8799', '--ip', '127.0.0.1', '--local', `--persist-to=${PERSIST}`],
    { shell: true, stdio: 'ignore', env: WENV });
  const deadline = Date.now() + 90000;
  for (;;) {
    try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(4000) }); if (r.ok) return; }
    catch { /* boot */ }
    if (Date.now() > deadline) throw new Error('local dev server did not become healthy');
    await new Promise((r) => setTimeout(r, 1200));
  }
}
function stopLocal() {
  if (!workerChild) return;
  try { execFileSync('taskkill', ['/F', '/T', '/PID', String(workerChild.pid)], { stdio: 'ignore' }); } catch { /* gone */ }
  workerChild = null;
}

const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-popup-blocking', '--hide-scrollbars',
  'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function retryUntil(fn, timeoutMs, intervalMs = 250) {
  const start = Date.now(); let lastErr = null;
  while (Date.now() - start < timeoutMs) {
    try { const v = await fn(); if (v) return v; } catch (e) { lastErr = e; }
    await sleep(intervalMs);
  }
  throw new Error(`timeout after ${timeoutMs}ms${lastErr ? ': ' + lastErr.message : ''}`);
}
const httpJson = (url) => new Promise((resolve, reject) => {
  http.get(url, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } }); })
    .on('error', reject);
});

let ws, sessionId, nextId = 1;
const pending = new Map(); const events = []; const dialogs = [];
const queues = new Map();
const dialogMode = { mode: 'accept', promptText: '' };
function connect(url) {
  return new Promise((resolve, reject) => {
    ws = new WebSocket(url);
    ws.onopen = resolve; ws.onerror = reject;
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { resolve: r, reject: j } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) j(new Error(`${msg.error.message} (${msg.error.method || 'cmd'})`));
        else r(msg.result);
      } else if (msg.method) {
        events.push(msg);
        if (msg.method === 'Page.javascriptDialogOpening') {
          dialogs.push({ type: msg.params?.type, message: msg.params?.message, at: Date.now(), promptText: msg.params?.defaultPrompt });
          send('Page.handleJavaScriptDialog', { accept: dialogMode.mode === 'accept', promptText: dialogMode.promptText }, msg.sessionId).catch(() => {});
        }
      }
    };
  });
}
function send(method, params = {}, sid) {
  const key = sid || 'browser';
  if (!queues.has(key)) queues.set(key, Promise.resolve());
  const queued = queues.get(key).then(() => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, ...(sid ? { sessionId: sid } : {}) }));
  }));
  queues.set(key, queued.catch(() => {}));
  return queued;
}
const evaluate = async (expression, sid) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sid || sessionId);
  if (r.exceptionDetails) throw new Error('evaluate failed: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'unknown'));
  return r.result?.value;
};
const waitForEval = async (expression, timeoutMs = 60000, sid) => {
  const start = Date.now();
  for (;;) {
    const v = await evaluate(expression, sid);
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`waitForEval timeout: ${expression.slice(0, 140)}`);
    await sleep(250);
  }
};

const toastText = () => evaluate(`(() => { const t = document.querySelector('.toast-notification'); return t ? t.textContent.trim() : null; })()`);
const waitForToast = async (pattern, timeoutMs = 8000) => {
  const start = Date.now();
  for (;;) {
    const t = await toastText();
    if (t && pattern.test(t)) return t;
    if (Date.now() - start > timeoutMs) throw new Error(`waitForToast timeout: wanted ${pattern}, got ${JSON.stringify(t)}`);
    await sleep(150);
  }
};
const calState = () => evaluate(`(() => ({
  badge: (document.getElementById('calVerifyBadge')||{}).textContent || null,
  status: (document.getElementById('calStatusText')||{}).textContent || null,
  authorized: (document.getElementById('calTodayAuthorized')||{}).textContent || null,
  reason: (document.getElementById('calTodayReason')||{}).textContent || null,
  message: (document.getElementById('calStatusMessage')||{}).innerText || null,
}))()`);
const apiStatus = () => evaluate(`fetch('/api/calendar/status', { credentials: 'include' }).then(r => r.status === 200 ? r.json() : { status: r.status }).then(j => ({ http: j.status || 200, body: j }))`);
const apiPost = (path, body) => evaluate(`fetch('${path}', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': sessionStorage.getItem('csrfToken') || '' }, body: JSON.stringify(${JSON.stringify(JSON.stringify(body || {}))}) }).then(r => r.json().then(j => ({ http: r.status, body: j })))`);

let exitCode = 1;
try {
  await startLocal();
  log('local worker ready', { port: 8799 });
  await retryUntil(async () => (await httpJson(`http://127.0.0.1:${PORT}/json/version`)).Browser, 30000);
  const version = await httpJson(`http://127.0.0.1:${PORT}/json/version`);
  log('chrome launched', { browser: version.Browser });
  await connect(version.webSocketDebuggerUrl);
  events.length = 0;

  const { targetId } = await send('Target.createTarget', { url: BASE + '/login.html' });
  const att = await send('Target.attachToTarget', { targetId, flatten: true });
  sessionId = att.sessionId;
  await send('Page.enable', {}, sessionId);
  await send('Runtime.enable', {}, sessionId);

  const login = async (u, p) => {
    // Wait for DOMContentLoaded to fire (scripts bind initLoginForm/initLogin)
    // before dispatching — an early dispatch is a no-op.
    await waitForEval(`document.readyState === 'complete' && !!document.getElementById('username')`, 30000);
    await evaluate(`(() => { document.getElementById('username').value = ${JSON.stringify(u)}; document.getElementById('password').value = ${JSON.stringify(p)}; document.getElementById('loginForm').dispatchEvent(new Event('submit', { cancelable: true })); return true; })()`);
    for (let i = 0; i < 25; i++) {
      const cur = await evaluate(`sessionStorage.getItem('currentUser')`);
      if (cur) {
        // The login page redirects away (admin/teacher -> index.html SPA,
        // guard -> pages/guard-dashboard.html). Wait for that navigation.
        await waitForEval(`!location.pathname.includes('login')`, 30000);
        return;
      }
      if (i % 4 === 0) {
        const info = await evaluate(`({ url: location.href, alert: (document.getElementById('alertMessage')?.textContent || '').trim(), ready: document.readyState })`).catch(() => null);
        console.log('[cal-ui] login-wait', JSON.stringify(info));
      }
      await sleep(800);
    }
    throw new Error('login did not complete');
  };
  const logout = async () => {
    await evaluate(`fetch(APP.BACKEND + 'logout.php', { method: 'POST', credentials: 'include', headers: { 'X-CSRF-Token': sessionStorage.getItem('csrfToken') || '' } }).catch(() => {})`);
    await evaluate(`sessionStorage.clear()`);
    await send('Page.navigate', { url: BASE + '/login.html' }, sessionId);
    await waitForEval(`document.readyState === 'complete' && !!document.getElementById('username')`, 30000);
  };
  const gotoSettings = async (route) => {
    await evaluate(`window.location.hash = '#/${route}'`);
    await waitForEval(`window.currentRoute === '${route}'`, 30000);
  };
  const adminReady = async () => {
    await gotoSettings('admin-settings');
    await waitForEval(`!!document.getElementById('calVerifyBadge')`, 30000);
    await sleep(900); // let loadCalendarStatus() settle
  };

  // ================= ADMIN FLOW =================
  await evaluate(`window.location.hash = ''`);
  await waitForEval(`!!document.getElementById('username')`, 15000);
  await login('admin', 'TestPass123!');
  log('admin login ok');

  await adminReady();
  const unv = await calState();
  summary.checks.unverified_state = unv;
  check('A1: UNVERIFIED badge, disabled message, today authorized', () => {
    if (unv.badge !== 'UNVERIFIED') throw new Error('badge=' + unv.badge);
    if (!/disabled/i.test(unv.message || '')) throw new Error('message missing: ' + unv.message);
    if (unv.authorized !== 'yes') throw new Error('today authorized=' + unv.authorized);
    if (unv.reason !== 'school_day') throw new Error('today reason=' + unv.reason);
  });
  const apiUnv = await apiStatus();
  log('api status while unverified', { http: apiUnv.http, enabled: apiUnv.body?.data?.absence_processing?.enabled, status: apiUnv.body?.data?.status });
  check('A2: backend reports absence_processing disabled while unverified', () => {
    if (apiUnv.http !== 200) throw new Error('http=' + apiUnv.http);
    if (apiUnv.body?.data?.absence_processing?.enabled !== false) throw new Error(JSON.stringify(apiUnv.body?.data));
    if (apiUnv.body?.data?.status !== 'unverified') throw new Error('status=' + apiUnv.body?.data?.status);
  });

  // ---- malformed import attempts (client regex + server validator)
  await evaluate(`(() => { document.getElementById('calImportText').value = 'notadate,school_day,bad'; return true; })()`);
  await evaluate(`document.getElementById('calImportBtn').click()`);
  const badDateToast = await waitForToast(/invalid date|rows\\[0\\]/i);
  summary.checks.toast_invalid_date = badDateToast;

  await evaluate(`(() => { document.getElementById('calImportText').value = '2026-12-01,foo,bad type'; return true; })()`);
  await evaluate(`document.getElementById('calImportBtn').click()`);
  const badTypeToast = await waitForToast(/invalid day_type|invalid day Type/i);
  summary.checks.toast_invalid_daytype = badTypeToast;

  // ---- valid import, two rows -> verification stays OFF (import clears it)
  await evaluate(`(() => { document.getElementById('calImportText').value = '2026-12-01,school_day,Classes resume\\n2026-12-02,suspended,Suspension of classes'; return true; })()`);
  dialogMode.mode = 'accept'; dialogMode.promptText = '';
  await evaluate(`document.getElementById('calImportBtn').click()`);
  const impToast = await waitForToast(/Imported 2/i);
  summary.checks.toast_import = impToast;
  const afterImport = await calState();
  const apiAfterImport = await apiStatus();
  log('after import', { badge: afterImport.badge, enabled: apiAfterImport?.body?.data?.absence_processing?.enabled, counts: apiAfterImport?.body?.data?.counts });
  check('A3: import succeeds and verification is cleared (fail closed)', () => {
    if (afterImport.badge !== 'UNVERIFIED') throw new Error('badge=' + afterImport.badge);
    if (apiAfterImport?.body?.data?.absence_processing?.enabled !== false) throw new Error('processing must be disabled after import');
    const d1rows = d1(`SELECT calendar_date, day_type FROM school_calendar WHERE calendar_date IN ('2026-12-01','2026-12-02') ORDER BY calendar_date`);
    if (d1rows.length !== 2 || d1rows[0].day_type !== 'school_day' || d1rows[1].day_type !== 'suspended') throw new Error('rows=' + JSON.stringify(d1rows));
  });

  // ---- verify WITHOUT note -> rejected, stays unverified
  await evaluate(`(() => { document.getElementById('calVerifyNote').value = ''; return true; })()`);
  await evaluate(`document.getElementById('calVerifyBtn').click()`);
  const noNoteToast = await waitForToast(/required to verify/i);
  summary.checks.toast_verify_requires_note = noNoteToast;
  const afterNoNote = await calState();
  check('A4: verify without an official-source note is rejected', () => {
    if (afterNoNote.badge !== 'UNVERIFIED') throw new Error('badge=' + afterNoNote.badge);
  });

  // ---- verify WITH note -> VERIFIED + absence processing armed (today is a school day)
  dialogMode.mode = 'accept'; dialogMode.promptText = '';
  await evaluate(`(() => { document.getElementById('calVerifyNote').value = 'OFFICIAL: ASNHS FY2026-2027 calendar (QA browser test)'; return true; })()`);
  await evaluate(`document.getElementById('calVerifyBtn').click()`);
  const verToast = await waitForToast(/marked as verified/i);
  summary.checks.toast_verify = verToast;
  await sleep(800);
  const verifiedState = await calState();
  const apiVerified = await apiStatus();
  log('after verify', { badge: verifiedState.badge, enabled: apiVerified?.body?.data?.absence_processing?.enabled });
  check('A5: verification with note displays VERIFIED and arms processing', () => {
    if (verifiedState.badge !== 'VERIFIED') throw new Error('badge=' + verifiedState.badge);
    if (apiVerified?.body?.data?.absence_processing?.enabled !== true) throw new Error('processing must be enabled (today is an authorized school day)');
  });

  // ---- importing AGAIN clears verification even when armed
  await evaluate(`(() => { document.getElementById('calImportText').value = '2026-12-03,holiday,Test holiday import'; return true; })()`);
  dialogMode.mode = 'accept'; dialogMode.promptText = '';
  await evaluate(`document.getElementById('calImportBtn').click()`);
  await waitForToast(/Imported 1/i);
  await sleep(900); // let loadCalendarStatus() settle
  const afterReImport = await calState();
  const apiAfterReImport = await apiStatus();
  check('A6: import while VERIFIED clears it again (fail closed)', () => {
    if (afterReImport.badge !== 'UNVERIFIED') throw new Error('badge=' + afterReImport.badge);
    if (apiAfterReImport?.body?.data?.absence_processing?.enabled !== false) throw new Error('processing must be disabled after re-import');
  });

  // ---- pause/unverify immediately pauses; re-verify re-arms
  await evaluate(`(() => { document.getElementById('calVerifyNote').value = 'QA pause test'; return true; })()`);
  await evaluate(`document.getElementById('calUnverifyBtn').click()`);
  const pauseToast = await waitForToast(/paused/i);
  await sleep(800);
  const pausedState = await calState();
  const apiPaused = await apiStatus();
  summary.checks.toast_pause = pauseToast;
  check('A7: pause immediately disables absence processing', () => {
    if (pausedState.badge !== 'UNVERIFIED') throw new Error('badge=' + pausedState.badge);
    if (apiPaused?.body?.data?.absence_processing?.enabled !== false) throw new Error('processing must be disabled');
  });
  dialogMode.mode = 'accept'; dialogMode.promptText = '';
  await evaluate(`(() => { document.getElementById('calVerifyNote').value = 'OFFICIAL: re-armed after QA pause test'; return true; })()`);
  await evaluate(`document.getElementById('calVerifyBtn').click()`);
  await waitForToast(/marked as verified/i);
  await sleep(800);
  const reVerified = await apiStatus();
  check('A8: re-verify re-arms absence processing', () => {
    if (reVerified?.body?.data?.absence_processing?.enabled !== true) throw new Error('processing must be re-enabled');
  });

  // ---- refresh reflects backend exactly
  await evaluate(`document.getElementById('calRefreshBtn').click()`);
  await sleep(900);
  const afterRefresh = await calState();
  const apiNow = await apiStatus();
  check('A9: Refresh renders the true backend state', () => {
    const want = apiNow?.body?.data?.verified ? 'VERIFIED' : 'UNVERIFIED';
    if (afterRefresh.badge !== want) throw new Error(`badge=${afterRefresh.badge} vs backend=${want}`);
  });

  // ================= TEACHER: no access =================
  await logout();
  await login('teacher1', 'TestPass123!');
  await gotoSettings('teacher-settings');
  summary.checks.currentRoute_teacher = await evaluate(`window.currentRoute`);
  const teacherHasCard = await evaluate(`!!document.getElementById('calVerifyBadge')`);
  const teacherApi = await apiStatus();
  log('teacher settings probe', { hasCard: teacherHasCard, status: teacherApi.http });
  check('T1: teacher lands on teacher settings without the calendar card', () => {
    if (summary.checks.currentRoute_teacher === 'admin-settings') throw new Error('teacher reached admin-settings');
    if (teacherHasCard) throw new Error('teacher can see the calendar verification card');
  });
  check('T2: /api/calendar/status is 403 for teachers', () => {
    if (teacherApi.http !== 403) throw new Error('http=' + teacherApi.http);
  });

  // ================= GUARD: no access =================
  await logout();
  await login('guard1', 'TestPass123!');
  const guardApi = await apiStatus();
  log('guard api probe', { status: guardApi.http });
  check('G1: /api/calendar/status is 403 for guards', () => {
    if (guardApi.http !== 403) throw new Error('http=' + guardApi.http);
  });

  // ================= console exceptions =================
  const exceptions = events.filter(e => e.method === 'Runtime.exceptionThrown');
  summary.checks.consoleExceptions = exceptions.length;
  log('console exceptions', { count: exceptions.length });
  check('C1: zero runtime exceptions during the full flow', () => {
    if (exceptions.length > 0) throw new Error('exceptions=' + JSON.stringify(exceptions.slice(0, 3)));
  });

  log('calendar verification flow complete');
  await send('Page.navigate', { url: BASE + '/' }, sessionId);
  exitCode = 0;
} catch (e) {
  summary.errors.push(e.message);
  console.error('[cal-ui] FAILED:', e.message);
} finally {
  clearTimeout(watchdog);
  const out = path.join(OUT, 'summary.json');
  fs.writeFileSync(out, JSON.stringify(summary, null, 2));
  stopLocal();
  try { fs.rmSync('./.d1calui', { recursive: true, force: true }); } catch { /* ignore */ }
  if (exitCode === 0) console.log('[cal-ui] ALL CHECKS PASSED');
}

function check(name, fn) {
  try { fn(); console.log(`  ok   ${name}`); } catch (e) { console.log(`  FAIL ${name} :: ${e.message}`); throw e; }
}
process.exit(exitCode);
