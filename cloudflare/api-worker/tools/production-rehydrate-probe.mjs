/** Read-only production probe: sessionStorage-empty SPA rehydration (uses the new /api/session path). */
import { spawn } from 'node:child_process';
import http from 'node:http';

const BASE = (process.env.API_BASE || 'https://attendsync-api.mondigozoren6.workers.dev').replace(/\/+$/, '');
if (!/workers\.dev/i.test(BASE)) throw new Error('This probe targets the deployed Worker only.');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9451;

const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${process.env.TEMP.replace(/\\/g, '/')}/as-prod-rehydrate`, '--no-first-run', '--disable-gpu', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const httpJson = (url) => new Promise((res, rej) => { const req = http.request(url, { method: 'GET' }, (resp) => { let b = ''; resp.on('data', (c) => (b += c)); resp.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }); req.on('error', rej); req.end(); });

let ws, sessionId, nextId = 1; const pending = new Map(); const queues = new Map();
const send = (method, params = {}, sid) => {
  const key = sid || 'browser';
  if (!queues.has(key)) queues.set(key, Promise.resolve());
  const q = queues.get(key).then(() => new Promise((resolve, reject) => {
    const id = nextId++; pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, ...(sid ? { sessionId: sid } : {}) }));
  }));
  queues.set(key, q.catch(() => {})); return q;
};
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, sessionId); if (r.exceptionDetails) throw new Error('EXC ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text)); return r.result?.value; };
async function waitForChrome() { const deadline = Date.now() + 30000; for (;;) { try { const v = await httpJson(`http://127.0.0.1:${PORT}/json/version`); if (v?.Browser) return v; } catch { /* */ } if (Date.now() > deadline) throw new Error('chrome did not start'); await sleep(400); } }
async function waitFor(expr, timeoutMs = 60000) { const start = Date.now(); for (;;) { const v = await ev(expr); if (v) return v; if (Date.now() - start > timeoutMs) throw new Error('waitFor timeout: ' + expr.slice(0, 80)); await sleep(250); } }

ws = new WebSocket((await waitForChrome()).webSocketDebuggerUrl);
ws.onmessage = (evt) => { const msg = JSON.parse(evt.data); if (msg.id && pending.has(msg.id)) { const { resolve, reject } = pending.get(msg.id); pending.delete(msg.id); msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result); } };
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

const { targetId } = await send('Target.createTarget', { url: BASE + '/' });
const att = await send('Target.attachToTarget', { targetId, flatten: true });
sessionId = att.sessionId;
await send('Page.enable', {}, sessionId);
await send('Runtime.enable', {}, sessionId);

// 1. log in through the SPA
await waitFor(`document.readyState === 'complete' && !!document.getElementById('username')`);
await ev(`(() => { document.getElementById('username').value = 'admin'; document.getElementById('password').value = 'TestPass123!'; document.getElementById('loginForm').dispatchEvent(new Event('submit', { cancelable: true })); return true; })()`);
await waitFor(`!!sessionStorage.getItem('currentUser')`);
await waitFor(`!location.pathname.includes('login')`);
console.log('login ok');

// 2. wipe storage completely, then navigate to a protected route
await ev(`sessionStorage.clear()`);
await ev(`window.location.hash = '#/admin-settings'`);
await waitFor(`window.currentRoute === 'admin-settings' && !!document.getElementById('calVerifyBadge')`);
const badge = await ev(`document.getElementById('calVerifyBadge')?.textContent`);
console.log('rehydrated after sessionStorage.clear() -> admin-settings, badge:', badge);

// 3. reload page with empty storage -> must NOT bounce to login
await ev(`sessionStorage.clear()`);
await send('Page.reload', {}, sessionId);
await waitFor(`!!sessionStorage.getItem('currentUser')`);
console.log('rehydrated after full page reload -> currentUser present:', await ev(`JSON.parse(sessionStorage.getItem('currentUser')).role`));

await send('Target.closeTarget', { targetId });
ws.close();
try { chrome.kill(); } catch {}
process.exit(0);
