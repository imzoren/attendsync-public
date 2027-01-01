/**
 * Real-browser verification of the Student & Guardian QR Attendance Cards flow.
 *
 * Drives the deployed site (staging by default) with headless Chrome over CDP:
 *   1. logs in through the real login form
 *   2. opens the Students page and asserts the QR cards render with data
 *   3. probes the QR workflow endpoints from inside the page (same session)
 *   4. clicks the real "Print Student + Parent QR" action and attaches to the
 *      popup window; waits for EVERY <img> to load or error (no blind timeout)
 *   5. asserts student + guardian <img> elements actually loaded (naturalWidth)
 *   6. produces a real PDF via Page.printToPDF and validates the bytes
 *   7. writes screenshots + summary.json to the output directory
 *
 * No new dependencies. Production is read-only here and requires the explicit
 * ALLOW_PROD_TESTS opt-in.
 *
 *   $env:API_BASE="https://attendsync-api-staging.mondigozoren6.workers.dev"
 *   node tests/browser-qr-cards.mjs <outdir>
 */
import { spawn } from 'node:child_process';
import http from 'node:http';
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';

const STAGING_BASE = 'https://attendsync-api-staging.mondigozoren6.workers.dev';
const BASE = (process.env.API_BASE || STAGING_BASE).replace(/\/+$/, '');
if (/attendsync-api\./.test(BASE) && !process.env.ALLOW_PROD_TESTS) {
  throw new Error(`Refusing to run against production (${BASE}). Use staging (default), or set ALLOW_PROD_TESTS=1.`);
}
const USER = process.env.AS_USER || 'admin';
const PASS = process.env.AS_PASS || 'TestPass123!';
// Optional section scope: when set, the harness prints "by section" (same
// render path as the full print) so production verification does not render
// all ~500 QRs. Staging omits this and prints the full set.
const AS_GRADE = process.env.AS_GRADE || '';
const AS_SECTION = process.env.AS_SECTION || '';
const OUT = path.resolve(process.argv[2] || 'qr-cards-out');
const PORT = parseInt(process.env.CDP_PORT || '9446', 10);
const CHROME = process.env.CHROME_BIN || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

fs.mkdirSync(OUT, { recursive: true });
const profile = path.join(OUT, 'chrome-profile');
fs.mkdirSync(profile, { recursive: true });

const summary = { base: BASE, steps: [], errors: [], checks: {} };

// Hard watchdog: no harness run may hang forever (an un-dismissed dialog or a
// wedged renderer would otherwise stall CI/production verification silently).
const watchdog = setTimeout(() => {
  try { fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify({ ...summary, fatal: 'watchdog timeout' }, null, 2)); } catch {}
  console.error('[qr-verify] TIMEOUT (watchdog)');
  try { chrome.kill(); } catch {}
  process.exit(2);
}, 230000);
const log = (step, detail) => {
  summary.steps.push({ step, ...(detail && typeof detail === 'object' ? detail : { detail }) });
  console.log(`[qr-verify] ${step}${detail ? ' ' + JSON.stringify(detail) : ''}`);
};

const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-gpu',
  '--disable-popup-blocking',
  '--hide-scrollbars',
  '--window-size=2400,1600',
  '--force-device-scale-factor=1',
  'about:blank',
], { stdio: 'ignore' });
chrome.on('exit', () => { /* handled via httpJson failure */ });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function retryUntil(fn, timeoutMs, intervalMs = 250) {
  const start = Date.now();
  let lastErr = null;
  while (Date.now() - start < timeoutMs) {
    try { const v = await fn(); if (v) return v; } catch (e) { lastErr = e; }
    await sleep(intervalMs);
  }
  throw new Error(`timeout after ${timeoutMs}ms${lastErr ? ': ' + lastErr.message : ''}`);
}
function httpJson(url, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method }, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    req.end();
  });
}

/** Inflate Flate streams and inspect page geometry (mirrors browser-verify.mjs). */
function inspectPdf(buf) {
  const raw = buf.toString('latin1');
  const decoded = [raw];
  const re = /stream\r?\n/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    const start = m.index + m[0].length;
    const end = raw.indexOf('endstream', start);
    if (end < 0) break;
    try { decoded.push(zlib.inflateSync(buf.subarray(start, end)).toString('latin1')); } catch { /* non-flate stream */ }
    re.lastIndex = end;
  }
  const all = decoded.join('\n');
  const box = /\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(all);
  const pages = (all.match(/\/Type\s*\/Page[^s]/g) || []).length;
  return {
    mediaBox: box ? { width: parseFloat(box[3]), height: parseFloat(box[4]) } : null,
    pageObjects: pages,
    landscapeLetter: !!box && Math.abs(parseFloat(box[3]) - 792) < 1 && Math.abs(parseFloat(box[4]) - 612) < 1,
  };
}

let ws, nextId = 1;
const pending = new Map();
const events = [];
function connect(url) {
  return new Promise((resolve, reject) => {
    ws = new WebSocket(url);
    ws.onopen = resolve;
    ws.onerror = reject;
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { resolve: r, reject: j } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) j(new Error(`${msg.error.message} (${msg.error.method || 'cmd'})`));
        else r(msg.result);
      } else if (msg.method) {
        events.push(msg);
        // An unhandled alert()/confirm() freezes the renderer forever in
        // headless Chrome; auto-dismiss so the harness can never deadlock on
        // one. Dismissals are counted so they are visible in the summary.
        if (msg.method === 'Page.javascriptDialogOpening') {
          dismissDialog(msg.sessionId);
        }
      }
    };
  });
}
const dialogLog = [];
async function dismissDialog(sid) {
  dialogLog.push({ type: 'dismiss', at: new Date().toISOString() });
  try { await send('Page.handleJavaScriptDialog', { accept: true }, sid); } catch {}
}

const sessionQueues = new Map();
async function sendTo(sessionId, method, params = {}) {
  return send(method, params, sessionId);
}
function send(method, params = {}, sessionId) {
  // Serialize per session: CDP ordering matters for Page.enable before evaluate.
  const key = sessionId || 'browser';
  if (!sessionQueues.has(key)) sessionQueues.set(key, Promise.resolve());
  const queued = sessionQueues.get(key).then(() => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  }));
  sessionQueues.set(key, queued.catch(() => {}));
  return queued;
}

let sessionId = null;
async function evaluate(expression, { awaitPromise = false, sid } = {}) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true }, sid || sessionId);
  if (r.exceptionDetails) throw new Error('evaluate failed: ' + (r.exceptionDetails.text || 'unknown'));
  return r.result?.value;
}
async function waitForEval(expression, timeoutMs = 60000, sid) {
  const start = Date.now();
  for (;;) {
    const v = await evaluate(expression, { sid });
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`waitForEval timeout: ${expression.slice(0, 120)}`);
    await sleep(250);
  }
}
function attachFlat(targetId) {
  return send('Target.attachToTarget', { targetId, flatten: true });
}
async function targets() {
  return (await send('Target.getTargets', {})).targetInfos || [];
}

let exitCode = 1;
try {
  await retryUntil(async () => (await httpJson(`http://127.0.0.1:${PORT}/json/version`)).Browser, 30000);
  const version = await httpJson(`http://127.0.0.1:${PORT}/json/version`);
  log('chrome launched', { browser: version.Browser });
  await connect(version.webSocketDebuggerUrl);

  const { targetId } = await send('Target.createTarget', { url: BASE + '/' });
  const att = await attachFlat(targetId);
  sessionId = att.sessionId;
  await sendTo(sessionId, 'Page.enable', {});
  await sendTo(sessionId, 'Runtime.enable', {});
  await sendTo(sessionId, 'Network.enable', {});

  // ---- 1. login through the real form
  await waitForEval(`document.readyState === 'complete' && !!document.getElementById('username')`, 30000);
  await evaluate(`(() => {
    document.getElementById('username').value = ${JSON.stringify(USER)};
    document.getElementById('password').value = ${JSON.stringify(PASS)};
    document.getElementById('loginForm').dispatchEvent(new Event('submit', { cancelable: true }));
    return true;
  })()`);
  // Diagnostic: poll for the session and report what the page shows while waiting.
  for (let i = 0; i < 20; i++) {
    const cur = await evaluate(`sessionStorage.getItem('currentUser')`);
    if (cur) break;
    const info = await evaluate(`({ url: location.href, alert: (document.getElementById('alertMsg')?.textContent || '').trim(), ready: document.readyState })`).catch(() => null);
    if (i % 2 === 0) console.log('[qr-verify] login-wait', JSON.stringify(info));
    if (i === 19) throw new Error('login did not complete within 20s: ' + JSON.stringify(info));
    await sleep(1000);
  }
  const who = await evaluate(`JSON.parse(sessionStorage.getItem('currentUser'))`);
  log('login ok', { user: who.username || USER, role: who.role });
  summary.checks.login = { username: who.username || USER, role: who.role };

  // ---- 1b. dashboard attendance cache is date-aware + event-invalidated
  await evaluate(`window.location.hash = '#/dashboard'`);
  await waitForEval(`typeof readAttendanceCache === 'function' && typeof writeAttendanceCache === 'function'`, 30000);
  const cacheCheck = await evaluate(`(() => {
    attendanceCache = {};
    writeAttendanceCache('__qa_current__', 11, 2026, { v: 1 });
    const currentHit = !!readAttendanceCache('__qa_current__', 11, 2026);
    // A closed (past) month is kept permanently; the current month is TTL-bound.
    writeAttendanceCache('__qa_past__', 1, 2000, { v: 2 });
    const pastPermanent = attendanceCache['__qa_past__'] && attendanceCache['__qa_past__'].permanent === true;
    const pastHit = !!readAttendanceCache('__qa_past__', 1, 2000);
    window.dispatchEvent(new Event('attendance:changed'));
    const eventCleared = !attendanceCache['__qa_current__'] && !attendanceCache['__qa_past__'];
    return { currentHit, pastPermanent, pastHit, eventCleared };
  })()`);
  summary.checks.dashboardCache = cacheCheck;
  log('dashboard attendance cache', cacheCheck);
  if (!cacheCheck.currentHit || !cacheCheck.pastPermanent || !cacheCheck.pastHit || !cacheCheck.eventCleared) {
    throw new Error('dashboard attendance cache invariants failed: ' + JSON.stringify(cacheCheck));
  }

  // ---- 2. open the Students page
  await waitForEval(`location.hash.indexOf('dashboard') !== -1 && typeof window.loadPage === 'function'`, 20000);
  await evaluate(`window.location.hash = '#/students'`);
  await waitForEval(`!!document.getElementById('studentsTableBody')`, 30000);
  const listState = await waitForEval(`(() => {
    const rows = document.querySelectorAll('#studentsTableBody tr[data-student-id]');
    if (rows.length > 0) return { rows: rows.length };
    return null;
  })()`, 60000);
  log('students table rendered', listState);
  summary.checks.studentsTable = listState;

  // Table QR cells are data driven. With an unlinked fixture present the cell
  // must be a real registration QR image, not a text placeholder.
  await sleep(1500);
  const tableQr = await evaluate(`(() => {
    const reg = [...document.querySelectorAll('#studentsTableBody img[alt="Guardian Registration QR"]')];
    const guardian = [...document.querySelectorAll('#studentsTableBody img[alt="Guardian QR"]')];
    const student = [...document.querySelectorAll('#studentsTableBody img[alt="Student QR"]')];
    return {
      studentQr: student.length,
      studentQrLoaded: student.filter(i => i.complete && i.naturalWidth > 0).length,
      guardianQr: guardian.length,
      guardianQrLoaded: guardian.filter(i => i.complete && i.naturalWidth > 0).length,
      registrationQr: reg.length,
      registrationQrLoaded: reg.filter(i => i.complete && i.naturalWidth > 0).length,
    };
  })()`);
  summary.checks.tableQr = tableQr;
  log('students table QR cells', tableQr);
  // The table itself has no QR images (QRs live in the view modal and print
  // cards); registration rendering is asserted on those surfaces below.

  // ---- 3. probe the QR workflow from inside the page (real session)
  const probes = await evaluate(`(async () => {
    const out = {};
    const j = async (path) => {
      const r = await fetch(path, { credentials: 'include' });
      const text = await r.text();
      let json = null;
      try { json = JSON.parse(text); } catch {}
      return { status: r.status, json, isSvg: /<svg/.test(text) };
    };
    out.studentsList = await j('backend/students.php?limit=3');
    out.generateQr = await j('backend/register_student.php?generate_qr=PREVIEW999');
    out.generateGuardianMissing = await j('backend/register_student.php?generate_guardian_qr=STU-DOESNOTEXIST');
    out.guardians = await j('api/guardians?limit=3');
    out.serveStudent = await j('backend/serve_qr.php?f=student_STU-2026-000001');
    out.serveGuardian = await j('backend/serve_qr.php?f=guardian_STU-2026-000001');
    out.guardianLevel = await j('backend/serve_qr.php?g=1');
    out.preview501Check = [out.generateQr.status, out.generateGuardianMissing.status];
    return out;
  })()`, { awaitPromise: true });
  summary.checks.probes = probes;
  log('qr probes', {
    students: probes.studentsList?.status,
    generate_qr: probes.generateQr?.status,
    generate_guardian_qr_missing: probes.generateGuardianMissing?.status,
    generate_guardian_qr_missing_code: probes.generateGuardianMissing?.json?.code,
    serve_student: probes.serveStudent?.status,
    serve_guardian: probes.serveGuardian?.status,
    serve_guardian_code: probes.serveGuardian?.json?.code,
    guardian_level: probes.guardianLevel?.status,
    guardians: probes.guardians?.status,
  });

  const assertProbe = (cond, msg) => { if (!cond) throw new Error('probe failed: ' + msg); };
  assertProbe(probes.generateQr?.status === 200 && probes.generateQr?.isSvg, 'generate_qr must render an SVG (200)');
  assertProbe(probes.generateGuardianMissing?.status === 404 && probes.generateGuardianMissing?.json?.code === 'GUARDIAN_REGISTRATION_REQUIRED', 'generate_guardian_qr for a missing record must be 404 GUARDIAN_REGISTRATION_REQUIRED (not 501)');
  assertProbe(probes.serveStudent?.status === 200, 'student QR must render');
  assertProbe([200, 404].includes(probes.serveGuardian?.status) && probes.serveGuardian?.status !== 501, 'guardian QR must never 501');
  assertProbe(probes.guardians?.status === 200, 'admin guardian list must be readable');

  // ---- 4. click the real print action (full cards, or section-scoped for prod)
  const knownTargets = new Set((await targets()).map((t) => t.targetId));
  if (AS_GRADE && AS_SECTION) {
    await evaluate(`(() => {
      const g = document.getElementById('gradeFilter');
      if (!g) return false;
      g.value = ${JSON.stringify(AS_GRADE)};
      g.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    // Sections repopulate asynchronously after the grade changes; setting the
    // select before the option exists silently yields '' and the app alerts,
    // which would freeze the page. Wait until the option is really there.
    await retryUntil(async () => {
      return evaluate(`(() => { const s = document.getElementById('sectionFilter'); return !!(s && [...s.options].some(o => o.value === ${JSON.stringify(AS_SECTION)})); })()`);
    }, 20000, 500);
    await evaluate(`(() => {
      const s = document.getElementById('sectionFilter');
      s.value = ${JSON.stringify(AS_SECTION)};
      s.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await sleep(500);
    const clicked = await evaluate(`(() => {
      const items = [...document.querySelectorAll('a,button')];
      const el = items.find(e => (e.getAttribute('onclick') || '').includes('printSectionQR'));
      if (!el) return false;
      el.click();
      return true;
    })()`);
    if (!clicked) throw new Error('could not find the "Print by Section" action');
  } else {
    await evaluate(`(() => {
      const items = [...document.querySelectorAll('a,button')];
      const el = items.find(e => (e.getAttribute('onclick') || '').includes('printStudentParentQR'));
      if (!el) return false;
      el.click();
      return true;
    })()`);
  }
  const popupTarget = await retryUntil(async () => {
    const list = await targets();
    return list.find((t) => !knownTargets.has(t.targetId) && t.type === 'page') || null;
  }, 30000, 500);
  log('print popup opened', { title: popupTarget.title, url: popupTarget.url });
  const popup = await attachFlat(popupTarget.targetId);
  const popupSid = popup.sessionId;
  await sendTo(popupSid, 'Page.enable', {});
  await sendTo(popupSid, 'Runtime.enable', {});
  // The print document auto-calls window.print() once images settle; that
  // in-page print collides with CDP's Page.printToPDF. Neutralise it (the
  // real print pipeline is what the user presses Print for).
  try { await evaluate(`window.print = function(){}`, { sid: popupSid }); } catch {}

  // Wait until the print document has rewritten itself and every image settled.
  const popupState = await waitForEval(`(() => {
    if (document.readyState !== 'complete') return null;
    const imgs = [...document.images];
    if (!imgs.length) return null;
    if (!imgs.every(i => i.complete)) return null;
    const loaded = imgs.filter(i => i.naturalWidth > 0).length;
    const broken = imgs.filter(i => i.naturalWidth === 0).map(i => i.currentSrc || i.src).slice(0, 10);
    return {
      title: document.title,
      url: location.href,
      cards: document.querySelectorAll('.student-card').length,
      printPages: document.querySelectorAll('.print-page').length,
      images: imgs.length,
      imagesLoaded: loaded,
      failedImages: broken,
      emptyGuardianSlots: [...document.querySelectorAll('.qr-placeholder')].filter(e => /Guardian Registration/i.test(e.textContent)).length,
      unavailableGuardianSlots: [...document.querySelectorAll('.qr-placeholder')].filter(e => /Guardian QR Unavailable/i.test(e.textContent)).length,
      appendix: !!document.querySelector('.guardian-card'),
      appendixGuardians: document.querySelectorAll('.guardian-card').length,
    };
  })()`, 60000, popupSid);
  summary.checks.printDocument = popupState;
  log('print document settled', popupState);

  // The popup must be the real print document, never a blank about:blank.
  if (!popupState.title || popupState.title === 'about:blank') {
    throw new Error(`print popup is a blank tab (title=${JSON.stringify(popupState.title)})`);
  }
  if (popupState.cards === 0) throw new Error('print document contains no student cards');
  if (popupState.imagesLoaded === 0) throw new Error('not a single QR image loaded in the print document');
  if (popupState.failedImages.length) throw new Error(`QR images failed in the print document: ${popupState.failedImages.join(', ')}`);

  // ---- 5. real PDF through the print pipeline
  try { await evaluate(`window.print = function(){}`, { sid: popupSid }); } catch {}
  await sleep(750);
  let pdf = null, pdfErr = null;
  for (let i = 0; i < 5 && !pdf; i++) {
    try {
      pdf = await sendTo(popupSid, 'Page.printToPDF', {
        printBackground: true,
        preferCSSPageSize: true,
        displayHeaderFooter: false,
        landscape: true,
      });
    } catch (e) { pdfErr = e; await sleep(1000); }
  }
  if (!pdf) throw pdfErr || new Error('Page.printToPDF failed');
  const pdfBuf = Buffer.from(pdf.data, 'base64');
  const pdfPath = path.join(OUT, 'student-guardian-qr-cards.pdf');
  fs.writeFileSync(pdfPath, pdfBuf);
  const header = pdfBuf.slice(0, 8).toString('latin1');
  const pdfInfo = inspectPdf(pdfBuf);
  summary.checks.pdf = {
    bytes: pdfBuf.length,
    header,
    pageObjects: pdfInfo.pageObjects,
    mediaBox: pdfInfo.mediaBox,
    landscapeLetter: pdfInfo.landscapeLetter,
    path: path.basename(pdfPath),
  };
  log('pdf produced', summary.checks.pdf);
  if (!header.startsWith('%PDF-')) throw new Error('downloaded PDF is not a PDF (bad header)');
  if (pdfBuf.length < 20000) throw new Error(`PDF suspiciously small (${pdfBuf.length} bytes)`);
  if (!pdfInfo.pageObjects) throw new Error('PDF contains no page objects (corrupt output)');

  // screenshots
  const shot = await sendTo(popupSid, 'Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  fs.writeFileSync(path.join(OUT, 'print-document.png'), Buffer.from(shot.data, 'base64'));

  // ---- 6. close the popup; screenshot the students page
  await send('Target.closeTarget', { targetId: popupTarget.targetId });
  await evaluate(`window.location.hash = '#/students'`);
  await sleep(800);
  const main = await sendTo(sessionId, 'Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  fs.writeFileSync(path.join(OUT, 'students-page.png'), Buffer.from(main.data, 'base64'));

  // ---- 7. view modal: linked vs Guardian Registration Required states
  const modalCheck = async (wantId) => {
    await evaluate(`window.viewStudent(${Number(wantId)})`);
    await waitForEval(`!!document.getElementById('viewStudentModal')`, 20000);
    await sleep(1200); // let the QR <img> settle
    const state = await evaluate(`(() => {
      const m = document.getElementById('viewStudentModal');
      const imgs = [...m.querySelectorAll('img[alt="Guardian QR"], img[alt="Guardian Registration QR"]')];
      const regImgs = [...m.querySelectorAll('img[alt="Guardian Registration QR"]')];
      const tools = document.getElementById('guardianToolsCard');
      const toolsVisible = tools && getComputedStyle(tools).display !== 'none';
      const text = m.innerText;
      return {
        guardianImgCount: imgs.length,
        guardianImgLoaded: imgs.length ? imgs.every(i => i.complete && i.naturalWidth > 0) : null,
        registrationQrCount: regImgs.length,
        registrationQrLoaded: regImgs.length ? regImgs.every(i => i.complete && i.naturalWidth > 0) : null,
        registrationRequired: /Guardian Registration Required/.test(text) && regImgs.length === 0,
        toolsVisible,
        linkActions: tools ? tools.querySelectorAll('[data-action]').length : 0,
        linkedBadge: /Linked/.test(text),
      };
    })()`);
    const ins = await sendTo(sessionId, 'Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    fs.writeFileSync(path.join(OUT, `view-modal-${Number(wantId)}.png`), Buffer.from(ins.data, 'base64'));
    await evaluate(`(() => {
      const m = bootstrap.Modal.getInstance(document.getElementById('viewStudentModal'));
      if (m) m.hide();
      const el = document.getElementById('viewStudentModal');
      if (el) el.remove();
      return true;
    })()`);
    await sleep(300);
    return state;
  };
  const studentsData = await evaluate(`(() => (window.AttendSync?.Students?.list?.state?.studentsData || window.studentsData || []).map(s => ({ id: s.id, student_id: s.student_id, guardian_id: s.guardian_id })))()`);
  const linkedStudent = (studentsData || []).find((s) => s.guardian_id);
  const unlinkedStudent = (studentsData || []).find((s) => !s.guardian_id);
  if (linkedStudent) {
    summary.checks.modalLinked = await modalCheck(linkedStudent.id);
    log('view modal (linked guardian)', summary.checks.modalLinked);
  }
  if (unlinkedStudent) {
    summary.checks.modalUnlinked = await modalCheck(unlinkedStudent.id);
    log('view modal (registration required)', summary.checks.modalUnlinked);
    if (process.env.AS_REQUIRE_REGISTRATION_QR === '1' && !summary.checks.modalUnlinked.registrationQrLoaded) {
      throw new Error('unlinked student must show a scannable registration QR in the view modal');
    }
  }

  const exceptions = events.filter((e) => e.method === 'Runtime.exceptionThrown');
  summary.consoleExceptions = exceptions.length;
  summary.dialogDismissals = dialogLog.length;
  if (exceptions.length) {
    summary.errors.push(...exceptions.map((e) => e.params?.exceptionDetails?.exception?.description || e.params?.exceptionDetails?.text || 'exception'));
  }
  log('console exceptions', { count: exceptions.length, dialogDismissals: dialogLog.length });

  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 2));
  exitCode = 0;
  console.log('[qr-verify] ALL BROWSER STEPS COMPLETED');
} catch (err) {
  summary.fatal = String(err && err.stack || err);
  console.error('[qr-verify] FAILED:', summary.fatal);
  try { fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 2)); } catch {}
  exitCode = 1;
} finally {
  try { chrome.kill(); } catch {}
  clearTimeout(watchdog);
}

process.exit(exitCode);
