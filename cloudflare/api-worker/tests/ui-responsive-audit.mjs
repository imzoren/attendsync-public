/**
 * AttendSync — real-browser responsive UI audit.
 *
 * Drives the deployed (staging by default) SPA in headless Chrome through CDP
 * and records objective layout defects at desktop / tablet / mobile widths:
 *   - document horizontal overflow
 *   - elements crossing the right/left viewport edge
 *   - toast bounding box vs viewport (misaligned / off-screen toasts)
 *   - notification dropdown bounding box vs viewport
 *   - modal bounding box / internal scroll
 *   - tables wider than their scroll wrapper
 *
 * No new dependencies: Node's built-in WebSocket + Chrome's DevTools protocol.
 *
 *   node tests/ui-responsive-audit.mjs [outdir]
 *   API_BASE=https://attendsync-api-staging... node tests/ui-responsive-audit.mjs out
 */
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const BASE = (process.env.API_BASE || 'https://attendsync-api-staging.mondigozoren6.workers.dev').replace(/\/+$/, '');
if (/\/\/attendsync-api\./.test(BASE) && !process.env.ALLOW_PROD_TESTS) {
  throw new Error('Refusing to audit production without ALLOW_PROD_TESTS=1');
}
const USER = process.env.AS_USER || 'admin';
const PASS = process.env.AS_PASS || 'TestPass123!';
const OUT = path.resolve(process.argv[2] || 'ui-audit-out');
const PORT = parseInt(process.env.CDP_PORT || '9455', 10);
const CHROME = process.env.CHROME_BIN || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const ROUTES = (process.env.UI_ROUTES || 'dashboard,students,register-student,consolidated,reports,users,settings,risk-management,messages').split(',').filter(Boolean);
const FULL_SHOTS = process.env.FULL_SHOTS === '1';

fs.mkdirSync(OUT, { recursive: true });
const profile = path.join(OUT, 'chrome-profile');
fs.mkdirSync(profile, { recursive: true });

const VIEWPORTS = [
  { name: 'desktop-1440x900', width: 1440, height: 900, mobile: false },
  { name: 'desktop-1366x768', width: 1366, height: 768, mobile: false },
  { name: 'tablet-1024x768', width: 1024, height: 768, mobile: false },
  { name: 'tablet-768x1024', width: 768, height: 1024, mobile: true },
  { name: 'mobile-390x844', width: 390, height: 844, mobile: true },
  { name: 'mobile-360x800', width: 360, height: 800, mobile: true },
];

const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-gpu',
  '--hide-scrollbars',
  '--window-size=1440,900',
  '--force-device-scale-factor=1',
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

let ws; let nextId = 1; let sessionId = null;
const pending = new Map();
function send(method, params = {}) {
  const id = nextId++;
  const payload = { id, method, params };
  if (sessionId) payload.sessionId = sessionId;
  ws.send(JSON.stringify(payload));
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

async function waitFor(expression, timeoutMs = 20000, label = expression) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { if (await evaluate(expression)) return true; } catch (e) { /* keep polling */ }
    await sleep(250);
  }
  throw new Error('timeout waiting for ' + label);
}

async function setViewport(vp) {
  await cmd('Emulation.setDeviceMetricsOverride', {
    width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: vp.mobile,
  });
  if (vp.mobile) {
    await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  } else {
    await cmd('Emulation.setTouchEmulationEnabled', { enabled: false });
  }
  await sleep(250);
}

async function screenshot(name) {
  const r = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(path.join(OUT, name), Buffer.from(r.data, 'base64'));
}

// Injected helper used by every probe. Returns measurable defects.
const PROBE = `
(() => {
  const vw = window.innerWidth, vh = window.innerHeight;
  const describe = (el) => {
    if (!el) return 'unknown';
    let s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    if (el.classList && el.classList.length) s += '.' + Array.from(el.classList).slice(0, 3).join('.');
    return s;
  };
  const inScroller = (el) => {
    let p = el.parentElement;
    while (p && p !== document.body) {
      const cs = getComputedStyle(p);
      if (/(auto|scroll)/.test(cs.overflowX)) return true;
      p = p.parentElement;
    }
    return false;
  };
  const visible = (el) => {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
    // Off-canvas drawer nav is intentionally parked outside the viewport.
    const sidebar = el.closest('.sidebar');
    if (sidebar && !sidebar.classList.contains('open')) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  const overflows = [];
  document.querySelectorAll('body *').forEach((el) => {
    if (!visible(el) || inScroller(el)) return;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    if (cs.position === 'fixed') return;
    if (r.right > vw + 1.5 || r.left < -1.5) {
      overflows.push({
        el: describe(el),
        left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width),
        text: (el.textContent || '').trim().slice(0, 40),
      });
    }
  });
  // De-duplicate to the largest 12 offenders.
  overflows.sort((a, b) => b.width - a.width);

  const tables = [];
  document.querySelectorAll('table').forEach((t) => {
    if (!visible(t)) return;
    const wrap = t.closest('.table-responsive, .table-wrap, .students-table-wrapper, .users-table-wrapper, .reports-table-wrapper, .attendance-table-container, [style*="overflow"]');
    tables.push({
      table: describe(t),
      tableWidth: Math.round(t.getBoundingClientRect().width),
      wrapWidth: wrap ? Math.round(wrap.getBoundingClientRect().width) : null,
      hasWrapper: !!wrap,
      scrollable: wrap ? /(auto|scroll)/.test(getComputedStyle(wrap).overflowX) : false,
    });
  });

  const fixedBars = [];
  ['.topbar', '.sidebar', '#mobileNav', '.mobile-nav', '.mobile-bottom-nav', '.bottom-nav', '.dashboard-footer'].forEach((sel) => {
    document.querySelectorAll(sel).forEach((el) => {
      if (!visible(el)) return;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      fixedBars.push({ sel, position: cs.position, top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height) });
    });
  });

  const rect = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), padding: cs.padding, margin: cs.margin };
  };

  const filtersEl = document.querySelector('.filters-bar');
  const filtersStyle = filtersEl ? getComputedStyle(filtersEl) : null;
  const filtersLayout = filtersStyle ? {
    display: filtersStyle.display, direction: filtersStyle.flexDirection, justify: filtersStyle.justifyContent,
    align: filtersStyle.alignItems, width: Math.round(filtersEl.getBoundingClientRect().width),
    height: Math.round(filtersEl.getBoundingClientRect().height),
    groups: Array.from(filtersEl.children).map((c) => ({ cls: c.className.slice(0, 40), w: Math.round(c.getBoundingClientRect().width), display: getComputedStyle(c).display })),
  } : null;
  const statCard = document.querySelector('.student-stats .card');
  const statCol = statCard ? statCard.parentElement : null;
  const statBoxes = statCard ? {
    colW: Math.round(statCol.getBoundingClientRect().width),
    cardW: Math.round(statCard.getBoundingClientRect().width),
    bodyW: Math.round(statCard.querySelector('.card-body').getBoundingClientRect().width),
    colDisplay: getComputedStyle(statCol).display,
    cardDisplay: getComputedStyle(statCard).display,
    cardWidthCss: getComputedStyle(statCard).width,
  } : null;
  const statLabel = document.querySelector('.student-stats .card small') || document.querySelector('.student-stats .text-muted');
  const statLabelStyle = statLabel ? getComputedStyle(statLabel) : null;
  const statLabelInfo = statLabelStyle ? {
    text: (statLabel.textContent || '').trim().slice(0, 30),
    width: Math.round(statLabel.getBoundingClientRect().width),
    fontSize: statLabelStyle.fontSize,
    wordBreak: statLabelStyle.wordBreak,
    overflowWrap: statLabelStyle.overflowWrap,
    whiteSpace: statLabelStyle.whiteSpace,
    letterSpacing: statLabelStyle.letterSpacing,
    display: statLabelStyle.display,
    parentWidth: Math.round(statLabel.parentElement.getBoundingClientRect().width),
    parentDisplay: getComputedStyle(statLabel.parentElement).display,
  } : null;
  const mq = (q) => { try { return window.matchMedia(q).matches; } catch (e) { return null; } };
  const statsEl = document.querySelector('.student-stats');
  const statsRow = statsEl && statsEl.querySelector(':scope > .row');
  const statsRowStyle = statsRow ? getComputedStyle(statsRow) : null;
  return {
    filtersLayout,
    statLabelInfo,
    statBoxes,
    mq: { mobile767: mq('(max-width: 767.98px)'), tablet768: mq('(min-width: 768px) and (max-width: 1199.98px)'), mobile480: mq('(max-width: 479.98px)') },
    statsHTML: statsEl ? statsEl.outerHTML.slice(0, 700) : null,
    statsLayout: statsRowStyle ? { display: statsRowStyle.display, cols: statsRowStyle.gridTemplateColumns, gap: statsRowStyle.gap, width: Math.round(statsRow.getBoundingClientRect().width) } : null,
    statsRules: (() => {
      if (!statsRow || !document.styleSheets) return null;
      const found = [];
      const walk = (rules, media) => {
        for (const rule of rules || []) {
          if (rule.cssRules) { walk(rule.cssRules, rule.conditionText || media); continue; }
          if (!rule.selectorText || !rule.style) continue;
          let matches = false;
          try { matches = statsRow.matches(rule.selectorText); } catch (e) { matches = false; }
          if (!matches) continue;
          const d = rule.style.display;
          const g = rule.style.gridTemplateColumns;
          if (d || g) found.push({ media: media || null, selector: rule.selectorText.slice(0, 90), display: d, cols: g });
        }
      };
      for (const sheet of document.styleSheets) {
        try { walk(sheet.cssRules, null); } catch (e) { /* cross-origin */ }
      }
      return found;
    })(),
    shell: { body: rect('body'), app: rect('#dashboardApp'), main: rect('.main-content'), topbarWrapper: rect('.topbar-wrapper'), sidebar: rect('.sidebar') },
    viewport: { w: vw, h: vh },
    docScrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    horizontalOverflow: document.documentElement.scrollWidth > vw + 1,
    overflowCount: overflows.length,
    overflows: overflows.slice(0, 12),
    tables,
    fixedBars,
  };
})()
`;

async function probeToast() {
  await evaluate(`showToast({ title: 'Saved', message: 'Student registration and guardian QR were updated successfully for the selected learner record.', type: 'success' })`);
  await sleep(350);
  return evaluate(`(() => {
    const t = document.querySelector('.toast-notification');
    if (!t) return { present: false };
    const r = t.getBoundingClientRect();
    const vw = innerWidth, vh = innerHeight;
    const nav = document.querySelector('.mobile-nav, .mobile-bottom-nav, .bottom-nav, #mobileNav');
    const navRect = nav && getComputedStyle(nav).display !== 'none' ? nav.getBoundingClientRect() : null;
    const bell = document.querySelector('#notificationBellBtn');
    const bellRect = bell ? bell.getBoundingClientRect() : null;
    return {
      present: true,
      rect: { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) },
      insideViewport: r.left >= 0 && r.right <= vw + 0.5 && r.top >= 0 && r.bottom <= vh + 0.5,
      overlapsBell: bellRect ? !(r.right < bellRect.left || r.left > bellRect.right || r.bottom < bellRect.top || r.top > bellRect.bottom) : false,
      overlapsMobileNav: navRect ? !(r.right < navRect.left || r.left > navRect.right || r.bottom < navRect.top || r.top > navRect.bottom) : false,
      widthPct: Math.round((r.width / vw) * 100),
    };
  })()`);
}

async function probeNotifications() {
  const ok = await evaluate(`(() => {
    const b = document.getElementById('notificationBellBtn');
    if (!b) return false;
    b.click();
    return true;
  })()`);
  if (!ok) return { present: false };
  await sleep(1200);
  return evaluate(`(() => {
    const d = document.getElementById('notificationDropdown');
    if (!d || getComputedStyle(d).display === 'none') return { present: false };
    const r = d.getBoundingClientRect();
    const vw = innerWidth, vh = innerHeight;
    return {
      present: true,
      rect: { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width) },
      insideViewport: r.left >= -0.5 && r.right <= vw + 0.5 && r.top >= 0,
      clippedBottom: r.bottom > vh + 0.5,
      bodyScrollPct: Math.round((r.height / vh) * 100),
      computed: { position: getComputedStyle(d).position, maxHeight: getComputedStyle(d).maxHeight, overflow: getComputedStyle(d).overflow },
      offsetParent: d.offsetParent ? d.offsetParent.className : null,
    };
  })()`);
}

async function closeNotifications() {
  await evaluate(`(() => { if (typeof window.closeNotificationDropdown === 'function') window.closeNotificationDropdown(); })()`);
}

async function probeModal() {
  await evaluate(`(() => {
    if (window.ModalUI) ModalUI.confirm({ title: 'Delete student record?', message: 'This removes the learner and their guardians from the active roster.', danger: true });
  })()`);
  await sleep(450);
  const result = await evaluate(`(() => {
    const layer = document.querySelector('.as-modal-layer.is-open .as-modal');
    if (!layer) return { present: false };
    const r = layer.getBoundingClientRect();
    const vw = innerWidth, vh = innerHeight;
    const body = layer.querySelector('.as-modal__body');
    const closeBtn = layer.querySelector('.as-modal__close');
    const cr = closeBtn ? closeBtn.getBoundingClientRect() : null;
    return {
      present: true,
      rect: { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) },
      insideViewport: r.left >= -0.5 && r.right <= vw + 0.5 && r.top >= -0.5 && r.bottom <= vh + 0.5,
      bodyScrolls: body ? body.scrollHeight > body.clientHeight + 2 : false,
      bodyOverflowY: body ? getComputedStyle(body).overflowY : null,
      closeVisible: cr ? (cr.top >= 0 && cr.bottom <= vh && cr.right <= vw) : false,
      tallerThanViewport: r.height > vh,
    };
  })()`);
  await screenshotSafe('modal');
  await evaluate(`(() => { if (window.ModalUI) ModalUI.closeAll(); })()`);
  await sleep(300);
  return result;
}

async function probeDrawer() {
  const clicked = await evaluate(`(() => {
    const b = document.getElementById('sidebarToggle');
    if (!b) return false;
    b.click();
    return true;
  })()`);
  if (!clicked) return { available: false };
  await sleep(500);
  const opened = await evaluate(`(() => {
    const sb = document.getElementById('sidebar');
    const ov = document.querySelector('.nav-drawer-overlay');
    const r = sb ? sb.getBoundingClientRect() : null;
    return {
      sidebarOpen: !!(sb && sb.classList.contains('open')),
      onScreen: !!(r && r.right > 0),
      overlayActive: !!(ov && ov.classList.contains('active')),
      bodyLocked: document.body.classList.contains('nav-drawer-open'),
    };
  })()`);
  await screenshotSafe('drawer-open');
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(400);
  const closed = await evaluate(`(() => {
    const sb = document.getElementById('sidebar');
    const ov = document.querySelector('.nav-drawer-overlay');
    return { sidebarOpen: !!(sb && sb.classList.contains('open')), overlayActive: !!(ov && ov.classList.contains('active')) };
  })()`);
  return { available: true, opened, closed, closesOnEscape: !closed.sidebarOpen && !closed.overlayActive };
}

async function probeBootstrapModal() {
  const opened = await evaluate(`(() => {
    const m = document.querySelector('.modal');
    if (!m || typeof bootstrap === 'undefined') return false;
    bootstrap.Modal.getOrCreateInstance(m).show();
    return true;
  })()`);
  if (!opened) return { present: false };
  await sleep(600);
  const result = await evaluate(`(() => {
    const open = document.querySelector('.modal.show');
    if (!open) return { present: false };
    const dialog = open.querySelector('.modal-dialog');
    const content = open.querySelector('.modal-content');
    const body = open.querySelector('.modal-body');
    const r = content.getBoundingClientRect();
    const vw = innerWidth, vh = innerHeight;
    return {
      present: true,
      id: open.id,
      rect: { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), height: Math.round(r.height) },
      insideViewport: r.left >= -1 && r.right <= vw + 1 && r.top >= -1 && r.bottom <= vh + 1,
      dialogWidth: dialog ? Math.round(dialog.getBoundingClientRect().width) : null,
      bodyScrolls: body ? body.scrollHeight > body.clientHeight + 2 : false,
      headerVisible: !!open.querySelector('.modal-header'),
      closeVisible: (() => { const c = open.querySelector('.btn-close'); if (!c) return false; const cr = c.getBoundingClientRect(); return cr.top >= 0 && cr.bottom <= vh && cr.right <= vw; })(),
    };
  })()`);
  await screenshotSafe('bootstrap-modal');
  await evaluate(`(() => { const m = document.querySelector('.modal.show'); if (m) bootstrap.Modal.getInstance(m)?.hide(); })()`);
  await sleep(400);
  return result;
}

async function screenshotSafe(tag) {
  try { await screenshot(`${tag}.png`); } catch (e) { /* ignore */ }
}

async function main() {
  let version = null;
  for (let i = 0; i < 80 && !version; i++) {
    try { version = await httpJson(`http://127.0.0.1:${PORT}/json/version`); } catch (e) { await sleep(250); }
  }
  if (!version) throw new Error('Chrome DevTools endpoint never became ready on port ' + PORT);
  const target = await httpJson(`http://127.0.0.1:${PORT}/json/new?about:blank`, 'PUT');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    }
  };

  await cmd('Page.enable');
  await cmd('Runtime.enable');
  await cmd('Network.enable');

  const results = { base: BASE, startedAt: new Date().toISOString(), routes: {}, summary: {} };

  await setViewport(VIEWPORTS[0]);

  // Authenticate through the real API and install the same signed session
  // cookie + sessionStorage payload the login form produces. This keeps the
  // harness independent of the login form's DOM while exercising real auth.
  const loginRes = await fetch(BASE + '/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: USER, password: PASS }),
  });
  const loginBody = await loginRes.json();
  if (!loginRes.ok || !loginBody.success) {
    throw new Error('login failed: HTTP ' + loginRes.status + ' ' + JSON.stringify(loginBody).slice(0, 200));
  }
  const cookieHeader = loginRes.headers.getSetCookie ? loginRes.headers.getSetCookie() : [];
  const host = new URL(BASE).hostname;
  for (const raw of cookieHeader) {
    const [pair] = raw.split(';');
    const eq = pair.indexOf('=');
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    await cmd('Network.setCookie', {
      name, value, domain: host, path: '/', secure: true, httpOnly: true, sameSite: 'Lax',
    });
  }
  const userPayload = loginBody.data || {};
  await cmd('Page.addScriptToEvaluateOnNewDocument', {
    source: `try{
      sessionStorage.setItem('currentUser', ${JSON.stringify(JSON.stringify(userPayload))});
      sessionStorage.setItem('session_active', 'true');
      ${userPayload.csrf_token ? `sessionStorage.setItem('csrfToken', ${JSON.stringify(JSON.stringify(userPayload.csrf_token))});` : ''}
    }catch(e){}`,
  });
  const DIRECT_PATH = process.env.UI_DIRECT_PATH || '';
  if (DIRECT_PATH) {
    await cmd('Page.navigate', { url: BASE + DIRECT_PATH });
    await sleep(3000);
    for (const vp of VIEWPORTS) {
      await setViewport(vp);
      await sleep(700);
      const data = await evaluate(PROBE);
      results.routes[vp.name] = { [DIRECT_PATH]: data };
      await screenshotSafe(`${vp.name}__${DIRECT_PATH.replace(/[^a-z0-9]+/gi, '_')}`);
      console.log('[audit] direct finished', vp.name);
    }
    fs.writeFileSync(path.join(OUT, 'audit.json'), JSON.stringify(results, null, 2));
    console.log('wrote', path.join(OUT, 'audit.json'));
    return;
  }

  await cmd('Page.navigate', { url: BASE + '/' });
  try {
    await waitFor(`!!document.getElementById('page-content') && !!document.querySelector('.topbar')`, 30000, 'app shell');
  } catch (e) {
    const diag = await evaluate(`({ url: location.href, alert: (document.getElementById('alertMessage')||{}).textContent, body: (document.body.innerText||'').slice(0,300) })`).catch(() => ({}));
    throw new Error('app shell failed: ' + JSON.stringify(diag));
  }
  await sleep(1500);

  for (const vp of VIEWPORTS) {
    await setViewport(vp);
    results.routes[vp.name] = {};

    // Structural shell check on whatever page is loaded.
    for (const route of ROUTES) {
      try {
        await evaluate(`loadPage(${JSON.stringify(route)})`);
        await waitFor(`!!window.currentRoute && window.currentRoute.includes(${JSON.stringify(route)})`, 20000, route + ' route');
        await sleep(1200);
        const data = await evaluate(PROBE);
        if (route === 'students') {
          data.bootstrapModal = await probeBootstrapModal();
        }
        results.routes[vp.name][route] = data;
        if (FULL_SHOTS || data.horizontalOverflow || data.overflowCount) {
          await screenshotSafe(`${vp.name}__${route}`);
        }
      } catch (e) {
        results.routes[vp.name][route] = { error: e.message };
      }
    }

    // Shared component probes on the dashboard.
    try {
      await evaluate(`loadPage('dashboard')`);
      await waitFor(`window.currentRoute === 'dashboard'`, 20000, 'dashboard');
      await sleep(900);
      results.routes[vp.name].toast = await probeToast();
      await screenshotSafe(`${vp.name}__toast`);
      results.routes[vp.name].notifications = await probeNotifications();
      await screenshotSafe(`${vp.name}__notifications`);
      await closeNotifications();
      results.routes[vp.name].modal = await probeModal();
      if (vp.mobile) {
        results.routes[vp.name].drawer = await probeDrawer();
      }
    } catch (e) {
      results.routes[vp.name].componentError = e.message;
    }
    console.log('[audit] finished', vp.name);
  }

  // Fold a compact summary.
  for (const vp of VIEWPORTS) {
    const row = results.routes[vp.name];
    const pageRows = ROUTES.map((r) => row[r]).filter((x) => x && !x.error);
    results.summary[vp.name] = {
      pagesWithHorizontalOverflow: pageRows.filter((p) => p.horizontalOverflow).length,
      pagesAudited: pageRows.length,
      worstOverflow: Math.max(0, ...pageRows.map((p) => p.docScrollWidth - p.viewport.w)),
      toast: row.toast || null,
      notifications: row.notifications || null,
      modal: row.modal || null,
    };
  }

  const file = path.join(OUT, 'audit.json');
  fs.writeFileSync(file, JSON.stringify(results, null, 2));
  console.log('wrote', file);
}

main()
  .catch((err) => { console.error('[audit] FAILED:', err); process.exitCode = 1; })
  .finally(async () => {
    try { await cmd('Browser.close'); } catch (e) { /* ignore */ }
    setTimeout(() => { try { chrome.kill(); } catch (e) { /* ignore */ } }, 500);
  });
