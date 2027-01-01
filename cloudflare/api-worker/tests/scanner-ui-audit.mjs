/**
 * AttendSync — QR scanner UI audit (local/staging only).
 * Drives the real SPA in headless Chrome (CDP) for Admin, Teacher and Guard:
 *   - screenshots + layout metrics at phone/tablet/laptop/desktop viewports
 *   - camera start / stop / restart lifecycle using Chrome's fake camera
 * Never runs against production unless ALLOW_PROD_TESTS=1.
 *
 *   API_BASE=http://127.0.0.1:8803 node tests/scanner-ui-audit.mjs <outdir>
 */
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const BASE = (process.env.API_BASE || 'http://127.0.0.1:8803').replace(/\/+$/, '');
if (/\/\/attendsync-api\./.test(BASE) && !process.env.ALLOW_PROD_TESTS) {
  throw new Error('Refusing to audit production without ALLOW_PROD_TESTS=1');
}
const PASS = process.env.AS_PASS || 'TestPass123!';
const OUT = path.resolve(process.argv[2] || 'qr-scanner-audit');
const PORT = parseInt(process.env.CDP_PORT || '9466', 10);
const CHROME = process.env.CHROME_BIN || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const ONLY_CAMERA = process.env.SKIP_SHOTS === '1';

fs.mkdirSync(OUT, { recursive: true });
const profile = path.join(OUT, 'chrome-profile');
fs.mkdirSync(profile, { recursive: true });

const VIEWPORTS = [
  { name: 'mobile-360x800', width: 360, height: 800, mobile: true },
  { name: 'mobile-375x812', width: 375, height: 812, mobile: true },
  { name: 'mobile-390x844', width: 390, height: 844, mobile: true },
  { name: 'mobile-414x896', width: 414, height: 896, mobile: true },
  { name: 'mobile-430x932', width: 430, height: 932, mobile: true },
  { name: 'tablet-768x1024', width: 768, height: 1024, mobile: true },
  { name: 'tablet-820x1180', width: 820, height: 1180, mobile: true },
  { name: 'tablet-1024x768', width: 1024, height: 768, mobile: false },
  { name: 'tablet-1180x820', width: 1180, height: 820, mobile: false },
  { name: 'laptop-1280x800', width: 1280, height: 800, mobile: false },
  { name: 'laptop-1366x768', width: 1366, height: 768, mobile: false },
  { name: 'desktop-1440x900', width: 1440, height: 900, mobile: false },
  { name: 'desktop-1600x900', width: 1600, height: 900, mobile: false },
  { name: 'desktop-1920x1080', width: 1920, height: 1080, mobile: false },
];

const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
  '--window-size=1440,900', '--force-device-scale-factor=1',
  '--use-fake-ui-for-media-stream',
  '--use-fake-device-for-media-stream',
  '--autoplay-policy=no-user-gesture-required',
  'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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

let ws; let nextId = 1; const pending = new Map();
const consoleErrors = [];
const pageErrors = [];
let currentRole = '';
function send(method, params = {}) {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}
const cmd = (method, params = {}) => send(method, params);
async function evaluate(expression, awaitPromise = false) {
  const r = await cmd('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
  if (r.exceptionDetails) {
    throw new Error('page exception: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  }
  return r.result?.value;
}
async function waitFor(expr, timeoutMs = 20000, label = expr) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { if (await evaluate(expr)) return true; } catch (e) { /* keep polling */ }
    await sleep(250);
  }
  throw new Error('timeout waiting for ' + label);
}
async function setViewport(vp) {
  await cmd('Emulation.setDeviceMetricsOverride', {
    width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: vp.mobile,
  });
  await cmd('Emulation.setTouchEmulationEnabled', vp.mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await sleep(300);
}
async function screenshot(name) {
  if (ONLY_CAMERA) return;
  const r = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(path.join(OUT, name), Buffer.from(r.data, 'base64'));
}

const PROBE = `(() => {
  const vw = window.innerWidth, vh = window.innerHeight;
  const rect = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return { hidden: true };
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height),
      right: Math.round(r.right), bottom: Math.round(r.bottom),
      display: cs.display, position: cs.position, objectFit: cs.objectFit,
    };
  };
  const visibleRect = (el) => {
    if (!el) return null;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) };
  };
  const smallButtons = [];
  document.querySelectorAll('button, select, input[type="text"]').forEach((el) => {
    const r = visibleRect(el);
    if (!r || r.w <= 1 || r.h <= 1) return;
    if (el.id === 'qrInput') return;
    if (r.w < 40 || r.h < 40) {
      smallButtons.push({ tag: el.tagName.toLowerCase(), id: el.id || '', text: (el.textContent || '').trim().slice(0, 24), w: r.w, h: r.h });
    }
  });
  const offscreenControls = [];
  const root = document.querySelector('#scannerWrapper') || document.querySelector('.guard-main');
  if (root) {
    root.querySelectorAll('button, select, input, .scan-region-guide, .scan-hint').forEach((el) => {
      if (el.id === 'qrInput') return;
      const r = visibleRect(el);
      if (!r || r.w <= 1 || r.h <= 1) return;
      if (r.right > vw + 1 || r.x < -1) {
        offscreenControls.push({ tag: el.tagName.toLowerCase(), id: el.id || '', cls: (el.className || '').toString().slice(0, 30), x: r.x, right: r.right, w: r.w });
      }
    });
  }
  const stage = document.querySelector('#scanArea') || document.querySelector('#guardPreviewStage');
  const card = document.querySelector('#scannerColumn .scanner-container, #scannerColumn .scanner-container-premium, .guard-wrapper .camera-main');
  const side = document.querySelector('.guard-wrapper .camera-side');
  const video = document.querySelector('#cameraPreview video');
  const vRect = video ? visibleRect(video) : null;
  const layoutWrap = document.querySelector('#scannerWrapper > .qr-scanner-layout');
  const wrapRect = layoutWrap ? layoutWrap.getBoundingClientRect() : null;
  const cardRect = card ? card.getBoundingClientRect() : null;
  const mainContent = document.querySelector('.main-content');
  const mainRect = mainContent ? mainContent.getBoundingClientRect() : null;
  const sideGap = (cardRect && mainRect) ? Math.round(Math.max(0, mainRect.right - cardRect.right)) : null;
  return {
    viewport: { w: vw, h: vh },
    docScrollWidth: document.documentElement.scrollWidth,
    docScrollHeight: document.documentElement.scrollHeight,
    horizontalOverflow: document.documentElement.scrollWidth > vw + 1,
    stage: stage ? (() => { const r = stage.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.left), y: Math.round(r.top), bottom: Math.round(r.bottom) }; })() : null,
    preview: rect('#cameraPreview'),
    video: video ? {
      rect: vRect,
      videoWidth: video.videoWidth, videoHeight: video.videoHeight,
      readyState: video.readyState, paused: video.paused,
      tracks: video.srcObject ? video.srcObject.getVideoTracks().map((t) => t.readyState) : [],
    } : null,
    videoCount: document.querySelectorAll('video').length,
    scannerCard: cardRect ? { x: Math.round(cardRect.left), w: Math.round(cardRect.width), right: Math.round(cardRect.right) } : null,
    layoutWrap: wrapRect ? { x: Math.round(wrapRect.left), w: Math.round(wrapRect.width), right: Math.round(wrapRect.right) } : null,
    mainContent: mainRect ? { x: Math.round(mainRect.left), w: Math.round(mainRect.width), right: Math.round(mainRect.right) } : null,
    sideGapRight: sideGap,
    sidePanelBelow: side ? (() => { const r = side.getBoundingClientRect(); const cr = card ? card.getBoundingClientRect() : null; return cr ? Math.round(r.top - cr.bottom) : null; })() : null,
    guides: Array.from(document.querySelectorAll('.scan-region-guide')).map(visibleRect).filter(Boolean),
    hints: Array.from(document.querySelectorAll('.scan-hint')).map((el) => ({ text: (el.textContent || '').trim(), rect: visibleRect(el) })).filter((h) => h.rect),
    controls: {
      start: rect('#startScannerBtn') || rect('#toggleCameraBtn'),
      stop: rect('#stopScannerBtn'),
      switchCam: rect('#switchCameraBtn'),
      deviceSelect: rect('#cameraDeviceSelect'),
      manualInput: rect('#guardManualQrInput'),
      manualBtn: rect('#guardManualScanBtn'),
    },
    smallButtons: smallButtons.slice(0, 12),
    offscreenControls,
    statusBadge: (document.querySelector('#scannerStatusLabel') || document.querySelector('#cameraStatusText') || {}).textContent || null,
  };
})()`;

async function loginAs(role) {
  const username = role === 'teacher' ? 'teacher1' : role === 'guard' ? 'guard1' : 'admin';
  let res, body = {};
  for (let attempt = 0; attempt < 4; attempt++) {
    res = await fetch(BASE + '/api/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password: PASS }),
    });
    body = await res.json().catch(() => ({}));
    if (res.ok && body.success) break;
    await sleep(1500);
  }
  if (!res.ok || !body.success) throw new Error(`login ${role} failed: HTTP ${res.status} ${JSON.stringify(body).slice(0, 160)}`);
  const host = new URL(BASE).hostname;
  const cookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  await cmd('Network.clearBrowserCookies');
  for (const raw of cookies) {
    const [pair] = raw.split(';');
    const eq = pair.indexOf('=');
    await cmd('Network.setCookie', {
      name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1).trim(),
      domain: host, path: '/', httpOnly: true, sameSite: 'Lax',
    });
  }
  const payload = body.data || {};
  await cmd('Page.addScriptToEvaluateOnNewDocument', {
    source: `try{
      sessionStorage.setItem('currentUser', ${JSON.stringify(JSON.stringify(payload))});
      sessionStorage.setItem('session_active', 'true');
      ${payload.csrf_token ? `sessionStorage.setItem('csrfToken', ${JSON.stringify(JSON.stringify(payload.csrf_token))});` : ''}
    }catch(e){}`,
  });
}

async function openScanner(role) {
  currentRole = role;
  if (role === 'guard') {
    await cmd('Page.navigate', { url: BASE + '/pages/guard-dashboard.html' });
    await waitFor(`!!document.getElementById('toggleCameraBtn') && !!document.getElementById('cameraPreview')`, 30000, 'guard page');
    await sleep(1200);
    return;
  }
  await cmd('Page.navigate', { url: BASE + '/' });
  await waitFor(`!!document.getElementById('page-content') && !!document.querySelector('.topbar')`, 30000, 'app shell');
  await sleep(1200);
  if (role === 'admin') {
    await evaluate(`loadPage('fingerprint')`);
    await waitFor(`typeof window.switchScannerTab === 'function' && !!document.querySelector('.scanner-tab[data-tab="scanner"]')`, 20000, 'admin scanner tab');
    await sleep(600);
    await evaluate(`(() => { if (typeof window.switchScannerTab === 'function') window.switchScannerTab('scanner'); return true; })()`);
    await waitFor(`(() => { const w = document.getElementById('scannerWrapper'); return w && getComputedStyle(w).display !== 'none' && !!document.getElementById('scanArea'); })()`, 15000, 'admin scanner visible');
  } else {
    await evaluate(`loadPage('teacher-qr-scanner')`);
    await waitFor(`(() => { const w = document.getElementById('scannerWrapper'); return w && getComputedStyle(w).display !== 'none' && !!document.getElementById('scanArea'); })()`, 20000, 'teacher scanner visible');
  }
  await sleep(1200);
}

async function startCamera(role) {
  const startSel = role === 'guard' ? '#toggleCameraBtn' : '#startScannerBtn';
  const before = await evaluate(`document.querySelectorAll('video').length`);
  await evaluate(`(() => { const b = document.querySelector(${JSON.stringify(startSel)}); if (b) b.scrollIntoView({block:'center'}); b && b.click(); return true; })()`);
  await waitFor(`(() => {
    const v = document.querySelector('#cameraPreview video');
    if (!v) return false;
    const cs = getComputedStyle(v);
    return cs.display !== 'none' && v.videoWidth > 0 && v.readyState >= 2;
  })()`, 20000, 'camera live');
  await sleep(1500);
  return before;
}

async function stopCamera(role) {
  const stopSel = role === 'guard' ? '#toggleCameraBtn' : '#stopScannerBtn';
  await evaluate(`(() => { const b = document.querySelector(${JSON.stringify(stopSel)}); if (b) b.scrollIntoView({block:'center'}); b && b.click(); return true; })()`);
  await sleep(2000);
  return evaluate(`(() => {
    const v = document.querySelector('#cameraPreview video');
    const liveTracks = v && v.srcObject ? v.srcObject.getVideoTracks().filter((t) => t.readyState === 'live').length : 0;
    const container = document.getElementById('cameraContainer');
    const preview = document.getElementById('cameraPreview');
    return {
      videoCount: document.querySelectorAll('video').length,
      liveTracks,
      cameraContainerHidden: container ? getComputedStyle(container).display === 'none' : null,
      previewHidden: preview ? getComputedStyle(preview).display === 'none' : null,
      status: (document.querySelector('#scannerStatusLabel') || document.querySelector('#cameraStatusText') || {}).textContent || null,
    };
  })()`);
}

async function main() {
  let version = null;
  for (let i = 0; i < 80 && !version; i++) {
    try { version = await httpJson(`http://127.0.0.1:${PORT}/json/version`); } catch (e) { await sleep(250); }
  }
  if (!version) throw new Error('Chrome DevTools endpoint never became ready');
  const target = await httpJson(`http://127.0.0.1:${PORT}/json/new?about:blank`, 'PUT');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      consoleErrors.push({ role: currentRole, text: (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300) });
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      pageErrors.push({ role: currentRole, text: (msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text || '').slice(0, 300) });
    }
  };
  await cmd('Page.enable');
  await cmd('Runtime.enable');
  await cmd('Network.enable');

  const results = { base: BASE, startedAt: new Date().toISOString(), roles: {}, consoleErrors, pageErrors };
  const roles = ['admin', 'teacher', 'guard'];

  for (const role of roles) {
    await loginAs(role);
    await setViewport(VIEWPORTS[0]);
    await openScanner(role);
    results.roles[role] = { viewports: {}, camera: {} };

    if (!ONLY_CAMERA) {
      for (const vp of VIEWPORTS) {
        await setViewport(vp);
        await sleep(500);
        // Guard: hide the live camera if it auto-started, so screenshots show the idle state
        const data = await evaluate(PROBE);
        results.roles[role].viewports[vp.name] = data;
        await screenshot(`${role}__${vp.name}.png`);
      }
      await setViewport(VIEWPORTS[10]); // laptop 1366x768
      await sleep(400);
    }

    // Camera lifecycle: start -> live probe -> screenshot -> stop -> restart -> stop
    try {
      if (role !== 'guard') await setViewport(VIEWPORTS[10]);
      const before = await startCamera(role);
      const live = await evaluate(PROBE);
      results.roles[role].camera.start = { videosBefore: before, probe: live };
      await screenshot(`${role}__camera-live-1366x768.png`);

      const stopped = await stopCamera(role);
      results.roles[role].camera.stop = stopped;

      if (!ONLY_CAMERA) {
        await setViewport(VIEWPORTS[2]); // mobile 390x844
        await sleep(400);
        await startCamera(role);
        const liveMobile = await evaluate(PROBE);
        results.roles[role].camera.startMobile = { probe: liveMobile };
        await screenshot(`${role}__camera-live-390x844.png`);
        const stoppedMobile = await stopCamera(role);
        results.roles[role].camera.stopMobile = stoppedMobile;
        await setViewport(VIEWPORTS[10]);
        await sleep(300);
      }

      // Re-enter flow: start again (duplicate-stream check) then stop
      const beforeRestart = await evaluate(`document.querySelectorAll('video').length`);
      await startCamera(role);
      const restart = await evaluate(PROBE);
      results.roles[role].camera.restart = { videosBeforeStart: beforeRestart, probe: restart };
      const stoppedRestart = await stopCamera(role);
      results.roles[role].camera.stopRestart = stoppedRestart;
    } catch (e) {
      results.roles[role].camera.error = e.message;
    }

    // Navigate away and return (camera stop on leave + no duplicate streams)
    try {
      if (role === 'guard') {
        await cmd('Page.navigate', { url: 'about:blank' });
        await sleep(800);
        await cmd('Page.navigate', { url: BASE + '/pages/guard-dashboard.html' });
        await waitFor(`!!document.getElementById('toggleCameraBtn')`, 20000, 'return guard');
        await sleep(1200);
        results.roles[role].reenter = await evaluate(`({ videos: document.querySelectorAll('video').length, videosWithLiveTrack: Array.from(document.querySelectorAll('video')).filter(v => v.srcObject && v.srcObject.getVideoTracks().some(t => t.readyState === 'live')).length })`);
      } else {
        await evaluate(`loadPage('dashboard')`);
        await sleep(1500);
        const afterLeave = await evaluate(`({ videos: document.querySelectorAll('video').length, videosWithLiveTrack: Array.from(document.querySelectorAll('video')).filter(v => v.srcObject && v.srcObject.getVideoTracks().some(t => t.readyState === 'live')).length })`);
        await openScanner(role);
        const afterReturn = await evaluate(`({ videos: document.querySelectorAll('video').length, scannerVisible: (() => { const w = document.getElementById('scannerWrapper'); return !!w && getComputedStyle(w).display !== 'none'; })() })`);
        results.roles[role].reenter = { afterLeave, afterReturn };
      }
    } catch (e) {
      results.roles[role].reenter = { error: e.message };
    }

    console.log('[scanner-audit] finished', role);
  }

  fs.writeFileSync(path.join(OUT, 'scanner-audit.json'), JSON.stringify(results, null, 2));
  console.log('wrote', path.join(OUT, 'scanner-audit.json'));
  console.log('consoleErrors', consoleErrors.length, 'pageErrors', pageErrors.length);
}

main()
  .catch((err) => { console.error('[scanner-audit] FAILED:', err); process.exitCode = 1; })
  .finally(async () => {
    try { await cmd('Browser.close'); } catch (e) { /* ignore */ }
    setTimeout(() => { try { chrome.kill(); } catch (e) { /* ignore */ } }, 500);
  });
