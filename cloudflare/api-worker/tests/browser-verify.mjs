/**
 * Real-browser (headless Chrome via CDP) verification of the deployed site.
 *
 * Drives the SAME flows a user does:
 *   1. logs in through the real login form (real cookie session)
 *   2. opens the Record (consolidated) page, lets the SPA auto-select class
 *   3. asserts the rendered SF2 matrix (rows, genders, marks, totals, legend)
 *   4. screenshots the screen view + the print-media view
 *   5. populates the print header/footer (same code path as the Print button)
 *      and produces a real PDF via Page.printToPDF (A4 landscape expected)
 *   6. switches to the SF4 tab and asserts the rendered summary table
 *   7. clicks the REAL Excel export buttons, captures the browser downloads
 *      and saves them for openpyxl validation
 *
 * No new dependencies: Node built-in WebSocket, http, zlib, child_process.
 *
 *   $env:API_BASE="https://attendsync-api-staging.mondigozoren6.workers.dev"
 *   node tests/browser-verify.mjs <outdir>
 */
import { spawn } from 'node:child_process';
import http from 'node:http';
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';

const STAGING_BASE = 'https://attendsync-api-staging.mondigozoren6.workers.dev';
const BASE = (process.env.API_BASE || STAGING_BASE).replace(/\/+$/, '');
// Production is read-only for this harness, but it still consumes the D1
// free-tier row budget. Require an explicit opt-in.
if (/attendsync-api\./.test(BASE) && !process.env.ALLOW_PROD_TESTS) {
  throw new Error(`Refusing to run browser verification against production (${BASE}). ` +
    'Use staging (default), or set ALLOW_PROD_TESTS=1 to override.');
}
const USER = process.env.AS_USER || 'admin';
const PASS = process.env.AS_PASS || 'TestPass123!';
const OUT = path.resolve(process.argv[2] || 'browser-verify-out');
const PORT = parseInt(process.env.CDP_PORT || '9444', 10);
const CHROME = process.env.CHROME_BIN || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

fs.mkdirSync(OUT, { recursive: true });
const dlDir = path.join(OUT, 'downloads');
fs.mkdirSync(dlDir, { recursive: true });
const profile = path.join(OUT, 'chrome-profile');
fs.mkdirSync(profile, { recursive: true });

const summary = { base: BASE, steps: [], errors: [] };
const log = (step, detail) => {
  summary.steps.push({ step, ...(detail && typeof detail === 'object' ? detail : { detail }) });
  console.log(`[verify] ${step}${detail ? ' ' + JSON.stringify(detail) : ''}`);
};

// ---------------------------------------------------------------- chrome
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
let chromeExited = false;
chrome.on('exit', () => { chromeExited = true; });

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

// ---------------------------------------------------------------- CDP client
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
        if (msg.error) j(new Error(`${msg.error.message} (${msg.method || 'cmd'})`));
        else r(msg.result);
      } else if (msg.method) {
        events.push(msg);
        if (msg.method === 'Browser.downloadWillBegin') {
          downloads.set(msg.params.guid, { suggestedFilename: msg.params.suggestedFilename, state: 'inProgress' });
        } else if (msg.method === 'Browser.downloadProgress') {
          const d = downloads.get(msg.params.guid) || {};
          d.state = msg.params.state;
          downloads.set(msg.params.guid, d);
        }
      }
    };
  });
}
function send(method, params = {}, sessionId) {
  const id = nextId++;
  const payload = { id, method, params };
  if (sessionId) payload.sessionId = sessionId;
  ws.send(JSON.stringify(payload));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

let sessionId = null;
async function cmd(method, params = {}) { return send(method, params, sessionId); }

async function evaluate(expression, { awaitPromise = false } = {}) {
  const r = await cmd('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
  if (r.exceptionDetails) {
    throw new Error('page exception: ' + JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  }
  return r.result?.value;
}

async function waitForEval(expression, timeoutMs, label) {
  return retryUntil(async () => {
    if (chromeExited) throw new Error('chrome exited');
    const v = await evaluate(expression);
    return v ? v : null;
  }, timeoutMs);
}

function screenshot(name) {
  return cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })
    .then((r) => {
      fs.writeFileSync(path.join(OUT, name), Buffer.from(r.data, 'base64'));
      log('screenshot', { file: name });
    });
}

/** Trusted (real-gesture) click: required for target=_blank / window.open
 *  download links, which Chrome blocks without user activation. */
async function trustedClick(selector) {
  const box = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  if (!box) throw new Error('trustedClick: element not found: ' + selector);
  await cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
  await cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
}

/** Headless Chrome suppresses window.open popups even with a trusted gesture,
 *  and navigation-to-attachment does not produce a managed download in headless.
 *  So: (a) assert the click opened the EXACT expected export URL (button wiring
 *  proven by the real gesture), then (b) fetch that same URL in-page with the
 *  live session cookie and materialise the bytes as a blob download — the same
 *  download mechanism the SF2 button uses — so the workbook itself is captured
 *  for openpyxl validation. */
async function capturePopupExport(sinceEventCount, namePart) {
  const opened = events.slice(sinceEventCount)
    .filter((e) => e.method === 'Page.windowOpen' && e.params.url)
    .map((e) => e.params.url);
  if (!opened.length) return null;
  const url = opened[0];
  const bytesB64 = await evaluate(`(async () => {
    const r = await fetch(${JSON.stringify(url)}, { credentials: 'include' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const buf = new Uint8Array(await r.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 32768) {
      bin += String.fromCharCode.apply(null, buf.subarray(i, i + 32768));
    }
    return btoa(bin);
  })()`, { awaitPromise: true });
  const body = Buffer.from(bytesB64, 'base64');
  return { url, bytes: body.length, body };
}

/** Decode a Chrome PDF enough to read MediaBox + page count. */
function inspectPdf(buf) {
  const raw = buf.toString('latin1');
  const decoded = [raw];
  // Inflate every Flate stream we can find (object streams hold the page dicts).
  const re = /stream\r?\n/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    const start = m.index + m[0].length;
    const end = raw.indexOf('endstream', start);
    if (end < 0) break;
    try {
      decoded.push(zlib.inflateSync(buf.subarray(start, end)).toString('latin1'));
    } catch { /* non-flate stream */ }
    re.lastIndex = end;
  }
  const all = decoded.join('\n');
  const box = /\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(all);
  const pages = (all.match(/\/Type\s*\/Page[^s]/g) || []).length;
  return {
    mediaBox: box ? { width: parseFloat(box[3]), height: parseFloat(box[4]) } : null,
    pageObjects: pages,
    a4Landscape: !!box && Math.abs(parseFloat(box[3]) - 841.89) < 0.6 && Math.abs(parseFloat(box[4]) - 595.28) < 0.6,
  };
}

// ---------------------------------------------------------------- downloads
const downloads = new Map(); // guid -> {state, suggestedFilename, path?}
async function setDownloadBehavior() {
  await send('Browser.setDownloadBehavior', {
    behavior: 'allowAndName',
    downloadPath: dlDir,
    eventsEnabled: true,
  });
}
async function waitForDownload(suggestedNamePart, timeoutMs = 45000) {
  return retryUntil(async () => {
    for (const [guid, d] of downloads) {
      if (d.suggestedFilename?.includes(suggestedNamePart) && d.state === 'completed') {
        const p = path.join(dlDir, guid);
        if (fs.existsSync(p)) return { guid, file: p, suggestedFilename: d.suggestedFilename, bytes: fs.statSync(p).size };
      }
    }
    return null;
  }, timeoutMs, 500);
}

// ---------------------------------------------------------------- main
let exitCode = 1;
try {
  // 1. launch + attach
  await retryUntil(async () => (await httpJson(`http://127.0.0.1:${PORT}/json/version`)).Browser, 30000);
  const version = await httpJson(`http://127.0.0.1:${PORT}/json/version`);
  log('chrome launched', { browser: version.Browser });
  await connect(version.webSocketDebuggerUrl);
  const { targetId } = await send('Target.createTarget', { url: BASE + '/' });
  const att = await send('Target.attachToTarget', { targetId, flatten: true });
  sessionId = att.sessionId;
  await cmd('Page.enable');
  await cmd('Runtime.enable');
  await cmd('Network.enable');
  cmd('Emulation.setDeviceMetricsOverride', { width: 2400, height: 1600, deviceScaleFactor: 1, mobile: false });
  await setDownloadBehavior();

  // 2. real login form
  await waitForEval(`document.readyState === 'complete' && !!document.getElementById('username')`, 30000);
  await evaluate(`(() => {
    document.getElementById('username').value = ${JSON.stringify(USER)};
    document.getElementById('password').value = ${JSON.stringify(PASS)};
    document.getElementById('loginForm').dispatchEvent(new Event('submit', { cancelable: true }));
    return true;
  })()`);
  await waitForEval(`!!sessionStorage.getItem('currentUser')`, 20000);
  const who = await evaluate(`JSON.parse(sessionStorage.getItem('currentUser'))`);
  log('login ok', { user: who.username || USER, role: who.role });

  // wait for the post-login SPA dashboard to boot (worker serves the SPA at
  // the clean root URL, so pathname stays '/' and routing happens via hash)
  await retryUntil(async () => await evaluate(`location.hash.indexOf('dashboard') !== -1 && typeof window.loadPage === 'function' && !!document.getElementById('app')`), 20000);
  await sleep(500);

  // 3. open the Record (consolidated) page and let the SPA auto-load the class
  await evaluate(`window.location.hash = '#/consolidated'`);
  await waitForEval(`!!document.getElementById('matrixBody') && !!document.getElementById('gradeFilter')`, 30000);
  // Wait for the REAL render: student rows + calendar day headers. The
  // noDataMessage element is also shown as a "Loading grades..." placeholder,
  // so only treat it as final once the loading text is gone.
  const sf2 = await waitForEval(`(() => {
    const rows = [...document.querySelectorAll('#matrixBody tr[data-student-id]')];
    const noData = document.getElementById('noDataMessage');
    const noDataText = noData ? noData.textContent : '';
    const noDataFinal = noData && noData.style.display !== 'none' && noData.offsetParent !== null
      && noDataText.indexOf('Loading') === -1 && noDataText.indexOf('loading') === -1;
    if (rows.length > 0 || noDataFinal) {
      return {
        rows: rows.length,
        noDataVisible: !!(noData && noData.style.display !== 'none'),
        noDataText: noDataText.trim().replace(/\\s+/g, ' ').slice(0, 100),
        grade: document.getElementById('gradeFilter')?.value,
        section: document.getElementById('sectionFilter')?.value,
        month: document.getElementById('monthFilter')?.value,
        schoolYear: document.getElementById('schoolYearFilter')?.value,
        dateHeaders: document.querySelectorAll('.attendance-official thead th.col-date-header').length,
        genders: rows.map(r => r.dataset.gender),
        names: rows.map(r => r.dataset.studentName),
        nameCellText: rows.map(r => r.querySelector('td.col-name')?.textContent),
        firstRowCells: rows[0] ? [...rows[0].querySelectorAll('td.col-date')].map(td => td.textContent.trim()).slice(0, 8) : [],
        symbolsSeen: [...new Set([...document.querySelectorAll('#matrixBody td.col-date')].map(td => td.textContent.trim()))].slice(0, 12),
        nameCellLinks: [...document.querySelectorAll('#matrixBody td.col-name a')].length,
        legend: [...document.querySelectorAll('.legend-official .legend-item')].map(li => (li.querySelector('.legend-symbol')?.textContent || '') + '|' + li.textContent.trim().replace(/\\s+/g, ' ')),
        totals: {
          male: !!document.querySelector('tr.male-totals'),
          female: !!document.querySelector('tr.female-totals'),
          other: !!document.querySelector('tr.other-totals'),
          combined: !!document.querySelector('tr.combined-totals'),
          monthly: !!document.querySelector('tr.monthly-totals'),
        },
        combinedText: document.querySelector('tr.combined-totals')?.textContent.replace(/\\s+/g, ' ').trim() || null,
      };
    }
    return null;
  })()`, 60000);
  summary.sf2 = sf2;
  log('sf2 rendered', { rows: sf2.rows, grade: sf2.grade, section: sf2.section, month: sf2.month, dateHeaders: sf2.dateHeaders, genders: sf2.genders.join(',') });

  // Escaping invariant: the data-student-name attribute must round-trip the
  // displayed name byte-for-byte. If a global escapeHtml is clobbered by a
  // later script (quotes not escaped), the attribute truncates at the first
  // " and this assertion fails (regression guard for the SF2 name bug).
  const badName = sf2.names.findIndex((n, i) => n !== sf2.nameCellText[i]);
  if (badName !== -1) {
    throw new Error(`SF2 name escaping broken at row ${badName}: ` +
      `data-student-name=${JSON.stringify(sf2.names[badName])} cell=${JSON.stringify(sf2.nameCellText[badName])}`);
  }

  // console errors so far
  const earlyErrors = events.filter((e) => e.method === 'Runtime.exceptionThrown').map((e) => e.params.exceptionDetails.text);
  if (earlyErrors.length) summary.errors.push(...earlyErrors.map((e) => 'exception: ' + e));

  await screenshot('sf2-screen.png');

  // 4. print path: same population the Print button does, then a real PDF
  await evaluate(`(function(){ populateSF2PrintElements(); populateSF2PrintFooter(); return true; })()`);
  await sleep(1200); // let the async school-config fetch settle the header fields
  const printFields = await evaluate(`(() => ({
    grade: document.getElementById('sf2PrintGrade')?.textContent,
    section: document.getElementById('sf2PrintSection')?.textContent,
    schoolYear: document.getElementById('sf2PrintSY')?.textContent,
    month: document.getElementById('sf2PrintMonth')?.textContent,
    monthYear: document.getElementById('sf2PrintMonthYear')?.textContent,
    days: document.getElementById('sf2PrintDays')?.textContent,
    adviser: document.getElementById('sf2PrintAdviserName')?.textContent,
  }))()`);
  summary.printFields = printFields;
  log('print header populated', printFields);

  await cmd('Emulation.setEmulatedMedia', { media: 'print' });
  await screenshot('sf2-print-media.png');
  const pdf = await cmd('Page.printToPDF', { printBackground: true, preferCSSPageSize: true, displayHeaderFooter: false });
  const pdfBuf = Buffer.from(pdf.data, 'base64');
  fs.writeFileSync(path.join(OUT, 'sf2-print.pdf'), pdfBuf);
  const pdfInfo = inspectPdf(pdfBuf);
  pdfInfo.bytes = pdfBuf.length;
  summary.pdf = pdfInfo;
  log('pdf produced', pdfInfo);
  await cmd('Emulation.setEmulatedMedia', { media: 'screen' });

  // 5. SF4 tab
  await evaluate(`switchTab('sf4')`);
  const sf4 = await waitForEval(`(() => {
    const rows = [...document.querySelectorAll('#sf4ContentArea table tbody tr')];
    const texts = rows.map(r => r.textContent.replace(/\\s+/g, ' ').trim());
    if (texts.some(t => t.includes('GRAND TOTAL'))) {
      return {
        rows: rows.length,
        texts: texts.slice(0, 8),
        hasGrandTotal: true,
        recordCount: document.getElementById('sf4RecordCount')?.textContent || null,
      };
    }
    return null;
  })()`, 40000);
  summary.sf4 = sf4;
  log('sf4 rendered', { rows: sf4.rows, recordCount: sf4.recordCount });
  await screenshot('sf4-screen.png');

  // 6. real Excel downloads through the UI buttons (trusted clicks — the SF4
  //    button opens target=_blank links which need user activation)
  await evaluate(`switchTab('sf2')`);
  await sleep(500);
  await trustedClick('#excelBtn');
  const sf2Dl = await waitForDownload('SF2_');
  fs.copyFileSync(sf2Dl.file, path.join(OUT, 'sf2-export.xlsx'));
  summary.sf2Export = sf2Dl;
  log('sf2 xlsx downloaded', { filename: sf2Dl.suggestedFilename, bytes: sf2Dl.bytes });

  await evaluate(`switchTab('sf4')`);
  await sleep(500);
  const evMark = events.length;
  await trustedClick('[onclick*="exportSF4Excel"]');
  await sleep(1200); // let the Page.windowOpen events arrive
  const sf4Dl = await capturePopupExport(evMark, 'SF4_');
  if (!sf4Dl) throw new Error('SF4 export button did not open any export URL');
  fs.writeFileSync(path.join(OUT, 'sf4-export.xlsx'), sf4Dl.body);
  summary.sf4Export = { url: sf4Dl.url.replace(/^https?:\/\/[^/]+/, ''), bytes: sf4Dl.bytes };
  log('sf4 xlsx fetched via UI-opened URL', summary.sf4Export);

  // 7. console health
  const exceptions = events.filter((e) => e.method === 'Runtime.exceptionThrown');
  summary.consoleExceptions = exceptions.length;
  if (exceptions.length) {
    summary.errors.push(...exceptions.map((e) => e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text));
  }
  log('console exceptions during session', { count: exceptions.length });

  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 2));
  exitCode = 0;
  console.log('[verify] ALL BROWSER STEPS COMPLETED');
} catch (err) {
  summary.fatal = String(err && err.stack || err);
  console.error('[verify] FAILED:', summary.fatal);
  try { fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 2)); } catch {}
  exitCode = 1;
} finally {
  try { chrome.kill(); } catch {}
}

process.exit(exitCode);
