/** Minimal CDP probe: does the /login form submit reach the server, and why not? */
import { spawn } from 'node:child_process';
import http from 'node:http';

const BASE = (process.env.API_BASE || 'http://127.0.0.1:8799').replace(/\/+$/, '');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = Number(process.env.CDP_PORT || 9449);
const AS_USER = process.env.AS_USER || 'admin';
const AS_PASS = process.env.AS_PASS || 'TestPass123!';

const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${process.env.TEMP.replace(/\\/g, '/')}/as-probe`, '--no-first-run', '--disable-gpu', 'about:blank'], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const httpJson = (url) => new Promise((res, rej) => { const req = http.request(url, { method: 'GET' }, (resp) => { let b = ''; resp.on('data', (c) => (b += c)); resp.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }); req.on('error', rej); req.end(); });

let ws, sessionId, nextId = 1; const pending = new Map(); const queues = new Map();
async function waitForChrome() {
  const deadline = Date.now() + 30000;
  for (;;) {
    try { const v = await httpJson(`http://127.0.0.1:${PORT}/json/version`); if (v?.Browser) return v; } catch { /* not up */ }
    if (Date.now() > deadline) throw new Error('chrome did not start');
    await sleep(400);
  }
}
const send = (method, params = {}, sid) => {
  const key = sid || 'browser';
  if (!queues.has(key)) queues.set(key, Promise.resolve());
  const q = queues.get(key).then(() => new Promise((resolve, reject) => {
    const id = nextId++; pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, ...(sid ? { sessionId: sid } : {}) }));
  }));
  queues.set(key, q.catch(() => {})); return q;
};

ws = new WebSocket((await waitForChrome()).webSocketDebuggerUrl);
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) { const { resolve, reject } = pending.get(msg.id); pending.delete(msg.id); msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result); }
};
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

const { targetId } = await send('Target.createTarget', { url: BASE + '/login' });
const att = await send('Target.attachToTarget', { targetId, flatten: true });
sessionId = att.sessionId;
await send('Page.enable', {}, sessionId);
await send('Runtime.enable', {}, sessionId);
await sleep(2500);
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, sessionId); if (r.exceptionDetails) return 'EXC: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; };
console.log('readyState =', await ev('document.readyState'));
console.log('typeof initLoginForm =', await ev('typeof initLoginForm'));
console.log('currentRoute =', await ev('window.currentRoute || null'));
console.log('loginListener? =', await ev(`(() => { const f = document.getElementById('loginForm'); return f ? 'form-present' : 'no-form'; })()`));
// attach a probe listener to count submit events
console.log('probe setup =', await ev(`(() => { const f = document.getElementById('loginForm'); if (!f) return 'no form'; f.addEventListener('submit', () => { window.__submitSeen = (window.__submitSeen || 0) + 1; }); return 'ok'; })()`));
await ev(`(() => { document.getElementById('username').value = '${AS_USER}'; document.getElementById('password').value = '${AS_PASS}'; return true; })()`);
console.log('dispatch =', await ev(`(() => { const f = document.getElementById('loginForm'); f.dispatchEvent(new Event('submit', { cancelable: true })); return 'dispatched'; })()`));
await sleep(1500);
console.log('submitSeen =', await ev('window.__submitSeen || 0'));
console.log('currentUser =', await ev('sessionStorage.getItem("currentUser")'));
console.log('alertMessage =', await ev(`document.getElementById('alertMessage')?.textContent`));
// now try clicking the button directly
await ev(`document.querySelector('.btn-login').click()`);
await sleep(1500);
console.log('after click: currentUser =', await ev('sessionStorage.getItem("currentUser")'));
console.log('after click: submitSeen =', await ev('window.__submitSeen || 0'));
await send('Target.closeTarget', { targetId });
ws.close();
try { chrome.kill(); } catch {}
process.exit(0);
