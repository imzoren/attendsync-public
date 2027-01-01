/**
 * Real-browser camera + QR-decode verification (staging only).
 *
 * Feeds headless Chrome a SYNTHETIC camera stream — a Y4M written directly from
 * the QR module matrix (no ffmpeg/PNG needed) — and drives the guard dashboard's
 * REAL "Start Camera" flow, then waits for a genuine html5-qrcode decode and the
 * resulting attendance POST.
 *
 *   $env:API_BASE="https://attendsync-api-staging.mondigozoren6.workers.dev"
 *   node tests/camera-verify.mjs <outdir>
 */
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import QRCode from 'qrcode';

const BASE = (process.env.API_BASE || 'https://attendsync-api-staging.mondigozoren6.workers.dev').replace(/\/+$/, '');
const USER = process.env.AS_USER || 'guard1';
const PASS = process.env.AS_PASS || 'TestPass123!';
const PAYLOAD = process.env.QR_PAYLOAD || 'QR-2026-000001';
const OUT = path.resolve(process.argv[2] || 'camera-verify-out');
const PORT = parseInt(process.env.CDP_PORT || '9455', 10);
const CHROME = process.env.CHROME_BIN || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

fs.mkdirSync(OUT, { recursive: true });
const profile = path.join(OUT, 'profile');
fs.mkdirSync(profile, { recursive: true });

const summary = { base: BASE, payload: PAYLOAD, steps: [], errors: [] };
const log = (step, detail) => { summary.steps.push({ step, ...(detail && typeof detail === 'object' ? detail : { detail }) }); console.log(`[cam] ${step}${detail ? ' ' + JSON.stringify(detail) : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function retryUntil(fn, timeoutMs, intervalMs = 300) {
  const start = Date.now(); let lastErr = null;
  while (Date.now() - start < timeoutMs) { try { const v = await fn(); if (v) return v; } catch (e) { lastErr = e; } await sleep(intervalMs); }
  throw new Error(`timeout after ${timeoutMs}ms${lastErr ? ': ' + lastErr.message : ''}`);
}
function httpJson(url, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } }); });
    req.on('error', reject); req.end();
  });
}

// ---------------- 1. build synthetic camera video (QR -> Y4M, pure Node) ----
function buildY4M(text, { W = 480, H = 480, fps = 10, frames = 180 } = {}) {
  const qr = QRCode.create(text, {});
  const n = qr.modules.size, data = qr.modules.data;
  const quiet = 4, total = n + quiet * 2;
  const scale = Math.max(1, Math.floor(240 / total)); // keep the QR inside the scanner's 300x300 qrbox
  const offX = Math.floor((W - total * scale) / 2), offY = Math.floor((H - total * scale) / 2);
  const Y = Buffer.alloc(W * H, 235); // white luminance
  for (let my = 0; my < n; my++) for (let mx = 0; mx < n; mx++) {
    if (!data[my * n + mx]) continue;
    for (let py = 0; py < scale; py++) for (let px = 0; px < scale; px++) {
      const X = offX + (mx + quiet) * scale + px, Yy = offY + (my + quiet) * scale + py;
      if (X >= 0 && X < W && Yy >= 0 && Yy < H) Y[Yy * W + X] = 16;
    }
  }
  const U = Buffer.alloc((W / 2) * (H / 2), 128), V = Buffer.alloc((W / 2) * (H / 2), 128);
  const header = Buffer.from(`YUV4MPEG2 W${W} H${H} F${fps}:1 Ip A1:1 C420mpeg2\n`);
  const frame = Buffer.concat([Buffer.from('FRAME\n'), Y, U, V]);
  const out = [header];
  for (let i = 0; i < frames; i++) out.push(frame);
  return Buffer.concat(out);
}
const y4m = path.join(OUT, 'qr.y4m');
fs.writeFileSync(y4m, buildY4M(PAYLOAD));
log('synthetic camera video built', { y4m: path.basename(y4m), bytes: fs.statSync(y4m).size });

// ---------------- 2. launch chrome with fake camera ------------------------
const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
  '--window-size=1400,1000', '--force-device-scale-factor=1',
  '--use-fake-ui-for-media-stream',
  '--use-fake-device-for-media-stream',
  `--use-file-for-fake-video-capture=${y4m}`,
  'about:blank',
], { stdio: 'ignore' });
let chromeExited = false; chrome.on('exit', () => { chromeExited = true; });

// ---------------- CDP client -----------------------------------------------
let ws, nextId = 1; const pending = new Map(); const events = []; const netResponses = []; const consoleMsgs = [];
function connect(url) {
  return new Promise((resolve, reject) => {
    ws = new WebSocket(url);
    ws.onopen = resolve; ws.onerror = reject;
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) { const { resolve: r, reject: j } = pending.get(msg.id); pending.delete(msg.id); if (msg.error) j(new Error(`${msg.error.message} (${msg.method})`)); else r(msg.result); }
      else if (msg.method) {
        events.push(msg);
        if (msg.method === 'Network.responseReceived') netResponses.push(msg.params.response);
        if (msg.method === 'Runtime.consoleAPICalled') consoleMsgs.push((msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
      }
    };
  });
}
function send(method, params = {}, sessionId) { const id = nextId++; const payload = { id, method, params }; if (sessionId) payload.sessionId = sessionId; ws.send(JSON.stringify(payload)); return new Promise((resolve, reject) => pending.set(id, { resolve, reject })); }
let sessionId = null;
const cmd = (m, p = {}) => send(m, p, sessionId);
async function evaluate(expression, { awaitPromise = false } = {}) {
  const r = await cmd('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
  if (r.exceptionDetails) throw new Error('page exception: ' + JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result?.value;
}
const waitForEval = (expr, timeoutMs) => retryUntil(async () => { if (chromeExited) throw new Error('chrome exited'); return (await evaluate(expr)) || null; }, timeoutMs);
async function trustedClick(selector) {
  const box = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({block:'center'}); const r = el.getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 }; })()`);
  if (!box) throw new Error('trustedClick: not found: ' + selector);
  await cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
  await cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
}

let exitCode = 1;
try {
  await retryUntil(async () => (await httpJson(`http://127.0.0.1:${PORT}/json/version`)).Browser, 30000);
  const version = await httpJson(`http://127.0.0.1:${PORT}/json/version`);
  log('chrome launched', { browser: version.Browser });
  await connect(version.webSocketDebuggerUrl);
  const { targetId } = await send('Target.createTarget', { url: BASE + '/' });
  const att = await send('Target.attachToTarget', { targetId, flatten: true });
  sessionId = att.sessionId;
  await cmd('Page.enable'); await cmd('Runtime.enable'); await cmd('Network.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });

  // login on the SPA root (same flow browser-verify uses)
  await waitForEval(`document.readyState==='complete' && !!document.getElementById('username')`, 30000);
  await evaluate(`(() => { document.getElementById('username').value = ${JSON.stringify(USER)}; document.getElementById('password').value = ${JSON.stringify(PASS)}; document.getElementById('loginForm').dispatchEvent(new Event('submit', { cancelable: true })); return true; })()`);
  await waitForEval(`!!sessionStorage.getItem('currentUser')`, 25000);
  const who = await evaluate(`JSON.parse(sessionStorage.getItem('currentUser'))`);
  log('login ok', { user: who.username || USER, role: who.role });

  // open the guard dashboard directly (session cookie is origin-wide)
  await cmd('Page.navigate', { url: BASE + '/pages/guard-dashboard.html' });
  // Wait for FULL readiness: vendor library executed, guard.js initialized state.
  await waitForEval(`document.readyState==='complete' && !!document.getElementById('toggleCameraBtn') && typeof Html5Qrcode !== 'undefined' && !!(window.AttendSync && AttendSync.Guard && AttendSync.Guard.scanner && AttendSync.Guard.scanner.state)`, 40000);
  await sleep(1500);
  const libPresent = await evaluate(`typeof Html5Qrcode !== 'undefined'`);
  log('guard dashboard ready', { html5Vendored: libPresent });

  await trustedClick('#toggleCameraBtn').catch(() => {});
  const started = await waitForEval(`(window.AttendSync && AttendSync.Guard.scanner.state.isCameraStarted) ? true : null`, 8000).then(() => true).catch(() => false);
  if (!started) { await evaluate(`document.getElementById('toggleCameraBtn').click()`); }
  log('clicked Start Camera', { startedImmediately: started });

  await sleep(6000);
  const dbg = await evaluate(`(() => { const s = (window.AttendSync&&AttendSync.Guard&&AttendSync.Guard.scanner&&AttendSync.Guard.scanner.state)||{}; const p=document.getElementById('cameraPreview'); const v=document.querySelector('#cameraPreview video'); return { isCameraStarted: s.isCameraStarted, facingMode: s.facingMode, devices: (s.availableDevices||[]).length, statusText: (document.getElementById('cameraStatusText')||{}).textContent, previewHTMLlen: p?p.innerHTML.length:0, previewDisplay: p?p.style.display:null, hasVideo: !!v, videoW: v?v.videoWidth:0, videoH: v?v.videoHeight:0, readyState: v?v.readyState:0, paused: v?v.paused:null, srcObject: v?!!v.srcObject:false }; })()`);
  log('post-click debug', dbg);
  summary.consoleTail = consoleMsgs.slice(-25);
  log('console tail', summary.consoleTail);

  const videoOk = await waitForEval(`(() => { const v = document.querySelector('#cameraPreview video'); return v && v.videoWidth > 0 ? (v.videoWidth + 'x' + v.videoHeight) : null; })()`, 35000).then((v) => v).catch(() => null);
  await sleep(3000);
  const px = await evaluate(`(() => { try { const v=document.querySelector('#cameraPreview video'); if(!v||!v.videoWidth) return null; const c=document.createElement('canvas'); c.width=v.videoWidth; c.height=v.videoHeight; const g=c.getContext('2d'); g.drawImage(v,0,0); const d=g.getImageData(0,0,c.width,c.height).data; let nonblack=0,min=255,max=0,sum=0; for(let i=0;i<d.length;i+=4){const y=(d[i]+d[i+1]+d[i+2])/3; sum+=y; if(y>30)nonblack++; if(y<min)min=y; if(y>max)max=y;} return { w:c.width, h:c.height, nonblack, total:d.length/4, min, max, mean:Math.round(sum/(d.length/4)) }; } catch(e){ return {err:String(e)}; } })()`);
  log('live video pixel sample', px);
  log('camera stream', { video: videoOk });

  const decoded = await waitForEval(`(() => { try { const st = window.AttendSync && AttendSync.Guard && AttendSync.Guard.scanner && AttendSync.Guard.scanner.state; return st && st.lastScannedId ? st.lastScannedId : null; } catch(e){ return null; } })()`, 60000).then((v) => v).catch(() => null);
  log('decode result', { lastScannedId: decoded });

  await sleep(2500);
  const vendor = netResponses.find((r) => r.url.includes('js/vendor/html5-qrcode'));
  log('vendor script response', vendor ? { status: vendor.status, mime: vendor.mimeType } : null);
  const scanReqs = events.filter((e) => e.method === 'Network.requestWillBeSent' && e.params.request.url.includes('attendance_api.php'));
  log('attendance_api.php requests', { count: scanReqs.length });
  const scanBodies = [];
  for (const e of scanReqs) { try { const b = await cmd('Network.getResponseBody', { requestId: e.params.requestId }); scanBodies.push(String(b.body).replace(/\s+/g, ' ').slice(0, 400)); } catch (err) { scanBodies.push('n/a'); } }
  log('attendance_api.php responses', scanBodies);
  summary.decodeConsole = consoleMsgs.filter((m) => /QR Code detected|Processing scan/i.test(m)).slice(-5);

  const exceptions = events.filter((e) => e.method === 'Runtime.exceptionThrown');
  summary.consoleExceptions = exceptions.length;
  if (exceptions.length) summary.errors.push(...exceptions.map((e) => e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text));
  log('console exceptions', { count: exceptions.length });

  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 2));
  if (videoOk && decoded === PAYLOAD) { log('RESULT: camera stream + QR decode VERIFIED'); exitCode = 0; }
  else { log('RESULT: NOT fully verified', { video: videoOk, decoded }); exitCode = 2; }
} catch (err) {
  summary.fatal = String((err && err.stack) || err);
  console.error('[cam] FAILED:', summary.fatal);
  try { fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 2)); } catch {}
  exitCode = 1;
} finally { try { chrome.kill(); } catch {} }
process.exit(exitCode);
