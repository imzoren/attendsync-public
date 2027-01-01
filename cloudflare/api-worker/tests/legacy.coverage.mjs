/**
 * Definitive legacy-endpoint coverage probe.
 *
 * Enumerates EVERY action that exists in the PHP backend (`backend/*.php`) and
 * probes it against a target worker, so the "still returning 501" list is
 * evidence-based rather than asserted.
 *
 *   LEGACY_BASE=http://127.0.0.1:8788 node tests/legacy.coverage.mjs
 *
 * Because the target is a disposable local D1, mutating actions are probed too
 * (with the real CSRF header) — a 501 means "not implemented"; any other
 * status means the code path exists.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const BASE = process.env.LEGACY_BASE || 'http://127.0.0.1:8788';
const SITE = process.env.SITE_DIR || join(process.cwd(), 'site');
const BACKEND = process.env.BACKEND_DIR || join(process.cwd(), '..', '..', 'backend');

// ------------------------------------------------------------------ PHP scan
function phpFiles() {
  try { return readdirSync(BACKEND).filter((f) => f.endsWith('.php')); }
  catch { return []; }
}

function actionsOf(file) {
  let txt;
  try { txt = readFileSync(join(BACKEND, file), 'utf8'); } catch { return []; }
  const out = new Set();
  for (const m of txt.matchAll(/case\s+'([A-Za-z0-9_]+)'/g)) out.add(m[1]);
  return [...out].sort();
}

// --------------------------------------------------- frontend reference scan
function walk(dir, acc = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'vendor') walk(p, acc); }
    else if (/\.(php|js|html)$/i.test(e.name)) acc.push(p);
  }
  return acc;
}

const phpNames = new Set(phpFiles());

/** Strip comment-only lines so doc/comment mentions are not read as calls. */
function codeLines(txt) {
  return txt.split(/\r?\n/)
    .filter((l) => {
      const t = l.trim();
      return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('<!--'));
    })
    .join('\n');
}

const referenced = new Set();
try {
  for (const f of walk(SITE)) {
    const txt = codeLines(readFileSync(f, 'utf8'));
    for (const m of txt.matchAll(/([A-Za-z0-9_]+\.php)/g)) {
      if (phpNames.has(m[1])) referenced.add(m[1]);
    }
  }
} catch { /* site dir missing */ }

// ---------------------------------------------------------------- target I/O
let cookies = ''; let token = '';
const H = (json) => {
  const h = {};
  if (json) h['Content-Type'] = 'application/json';
  if (cookies) h.Cookie = cookies;
  if (token) h['X-CSRF-Token'] = token;
  return h;
};

async function probe(file, action, method) {
  const qs = action ? `?action=${encodeURIComponent(action)}` : '';
  const url = `${BASE}/backend/${file}${qs}`;
  try {
    const res = await fetch(url, {
      method: method || 'GET',
      headers: method && method !== 'GET' ? H(true) : H(false),
      body: method && method !== 'GET' ? '{}' : undefined,
    });
    let code = '';
    if (res.status === 501) { try { code = (await res.json()).code || ''; } catch { /* */ } }
    return { status: res.status, code };
  } catch (e) { return { status: 0, code: 'NETWORK:' + e.message }; }
}

// --------------------------------------------------------------------- main
{
  const res = await fetch(`${BASE}/api/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'TestPass123!' }),
  });
  const j = await res.json().catch(() => ({}));
  if (!j.success) { console.error('login failed', await res.text().catch(() => '')); process.exit(2); }
  cookies = `as_session=${(/as_session=([^;]*)/.exec(res.headers.get('set-cookie') || '') || [, ''])[1]}`;
  token = j.data.csrf_token;
}

const rows = [];
for (const file of phpFiles().sort()) {
  const acts = actionsOf(file);
  const isRef = referenced.has(file);
  if (acts.length === 0) {
    const r = await probe(file, '', 'GET');
    rows.push({ file, action: '(none)', ref: isRef, ...r });
  } else {
    for (const a of acts) {
      // Read-style actions via GET; everything else via POST (proves the
      // state-changing path exists without asserting its side effects).
      const readish = /^(get_|list$|history$|check$|test|download_template|diagnose|bot_status|webhook_status|stats$|today$|week$|month$|yesterday$|custom$|log$)/.test(a)
        || /^(Absent|Present|Late|Excused|get_)/.test(a);
      const r = await probe(file, a, readish ? 'GET' : 'POST');
      rows.push({ file, action: a, ref: isRef, ...r });
    }
  }
}

const n501 = rows.filter((r) => r.status === 501);
console.log(`Probed ${rows.length} (file, action) pairs against ${BASE}\n`);
console.log('FILE'.padEnd(28) + 'ACTION'.padEnd(30) + 'REF  STATUS');
let last = '';
for (const r of rows) {
  const f = r.file === last ? '' : r.file; last = r.file;
  console.log(f.padEnd(28) + String(r.action).padEnd(30) + (r.ref ? 'yes ' : 'no  ') + String(r.status) + (r.code ? ' ' + r.code : ''));
}
console.log(`\n--- 501 (not implemented): ${n501.length} ---`);
const byFile = {};
for (const r of n501) (byFile[r.file] ||= []).push(r.action);
for (const [f, a] of Object.entries(byFile)) console.log(`  ${f}: ${a.join(', ')}  ${referenced.has(f) ? '[FRONTEND-REFERENCED]' : '[not reachable from shipped frontend]'}`);
console.log(`\nfrontend-referenced backend files: ${referenced.size}`);
console.log([...referenced].sort().join(', '));

// ---------------------------------------------------------------------------
// Definitive contract check: probe every (file, action) the shipped frontend
// actually calls. A pair counts as a GAP only if it 501s on BOTH GET and POST.
// ---------------------------------------------------------------------------
function frontendPairs() {
  const out = new Map();
  for (const f of walk(SITE)) {
    const txt = codeLines(readFileSync(f, 'utf8'));
    for (const m of txt.matchAll(/([A-Za-z0-9_]+\.php)([^'"`\n]{0,120})/g)) {
      if (!phpNames.has(m[1])) continue;
      const a = /[?&]action=([A-Za-z0-9_]+)/.exec(m[2] || '');
      out.set(`${m[1]}|${a ? a[1] : ''}`, { file: m[1], action: a ? a[1] : '' });
    }
  }
  return [...out.values()];
}

const fe = frontendPairs();
const gaps = [];
for (const { file, action } of fe) {
  const g = await probe(file, action, 'GET');
  if (g.status !== 501) continue;
  const p = await probe(file, action, 'POST');
  if (p.status === 501) gaps.push({ file, action });
}
console.log(`\n=== FRONTEND CONTRACT: ${fe.length} distinct (file,action) pairs called by the shipped frontend ===`);
console.log(`FRONTEND GAPS (501 on BOTH GET and POST): ${gaps.length}`);
for (const g of gaps) console.log(`  GAP ${g.file}?action=${g.action}`);
