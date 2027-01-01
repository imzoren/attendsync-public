/**
 * R2-branch verification against a LOCAL wrangler dev with an R2 binding.
 *
 * R2 is not enabled on the Cloudflare account, so this proves the R2 code
 * path (put/get/delete, R2 size cap, private access) under Miniflare. If it
 * passes here, enabling R2 in production is a binding-only change.
 *
 *   node tests/r2.local.mjs            # expects http://127.0.0.1:8788
 */
const BASE = process.env.R2_LOCAL_BASE || 'http://127.0.0.1:8788';
const PW = 'TestPass123!';
let cookies = '';
let token = '';

const H = () => {
  const h = {};
  if (cookies) h.Cookie = cookies;
  if (token) h['X-CSRF-Token'] = token;
  return h;
};

async function json(method, path, body) {
  const headers = H();
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json: parsed, text, headers: res.headers };
}

let pass = 0; let fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name} ${extra}`); }
}

// ---------------------------------------------------------------- health
{
  const r = await json('GET', '/api/health');
  check('health reports storage=r2', r.json?.storage === 'r2', JSON.stringify(r.json));
}

// ---------------------------------------------------------------- login
{
  const res = await fetch(`${BASE}/api/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: PW }),
  });
  const j = await res.json();
  check('login ok', res.status === 200 && j.success === true, JSON.stringify(j));
  cookies = `as_session=${(/as_session=([^;]*)/.exec(res.headers.get('set-cookie') || '') || [, ''])[1]}`;
  token = j.data?.csrf_token || '';
  check('csrf token issued', token.length > 8);
}

// ---------------------------------------------------------------- generic file
let fileKey = '';
{
  const fd = new FormData();
  const payload = new TextEncoder().encode('hello-r2-world');
  fd.set('file', new Blob([payload], { type: 'text/plain' }), 'note.txt');
  const up = await fetch(`${BASE}/api/files?kind=doc`, { method: 'POST', headers: H(), body: fd });
  const uj = await up.json();
  check('R2 upload accepted', (up.status === 200 || up.status === 201) && uj.success === true, JSON.stringify(uj));
  fileKey = uj.data?.key || '';

  const get = await fetch(`${BASE}/api/files/${fileKey}`, { headers: H() });
  const got = new Uint8Array(await get.arrayBuffer());
  check('R2 download round-trips bytes', get.status === 200 && got.length === payload.length && got[0] === payload[0]);

  const anon = await fetch(`${BASE}/api/files/${fileKey}`);
  check('R2 object is private (anon blocked)', anon.status === 401 || anon.status === 403, `status=${anon.status}`);

  const del = await fetch(`${BASE}/api/files/${fileKey}`, { method: 'DELETE', headers: H() });
  check('R2 delete accepted', del.status === 200);
  const gone = await fetch(`${BASE}/api/files/${fileKey}`, { headers: H() });
  check('R2 object gone after delete', gone.status === 404, `status=${gone.status}`);
}

// ---------------------------------------------------------------- photo
{
  const png = new Uint8Array(2048);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const fd = new FormData();
  fd.set('file', new Blob([png], { type: 'image/png' }), 'photo.png');
  const up = await fetch(`${BASE}/api/students/1/photo`, { method: 'POST', headers: H(), body: fd });
  check('R2 photo upload accepted', up.status === 200, await up.text());
  const get = await fetch(`${BASE}/api/students/1/photo`, { headers: H() });
  const bytes = new Uint8Array(await get.arrayBuffer());
  check('R2 photo retrieval works', get.status === 200 && bytes.length === png.length);
}

// ---------------------------------------------------------------- caps
{
  // 2 MiB is above the D1 fallback cap (1.5 MiB) but below the R2 cap (10 MiB).
  const fd = new FormData();
  fd.set('file', new Blob([new Uint8Array(2 * 1024 * 1024)], { type: 'application/pdf' }), 'big.pdf');
  const up = await fetch(`${BASE}/api/files?kind=doc`, { method: 'POST', headers: H(), body: fd });
  check('R2 accepts a 2 MiB file (above the D1 fallback cap)', up.status === 200 || up.status === 201, `status=${up.status}`);

  // Above the R2 cap -> rejected.
  const fd2 = new FormData();
  fd2.set('file', new Blob([new Uint8Array(11 * 1024 * 1024)], { type: 'application/pdf' }), 'huge.pdf');
  const up2 = await fetch(`${BASE}/api/files?kind=doc`, { method: 'POST', headers: H(), body: fd2 });
  const j2 = await up2.json().catch(() => ({}));
  check('R2 rejects >10 MiB with the R2 cap message', up2.status === 413 && /10240 KiB/.test(j2.message || ''), `${up2.status} ${j2.message}`);

  const fd3 = new FormData();
  fd3.set('file', new Blob([new Uint8Array([0x4d, 0x5a])], { type: 'application/x-msdownload' }), 'a.exe');
  const up3 = await fetch(`${BASE}/api/files`, { method: 'POST', headers: H(), body: fd3 });
  check('R2 branch still rejects disallowed types', up3.status === 413 || up3.status === 415, `status=${up3.status}`);
}

console.log(`\nR2 local verification: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
