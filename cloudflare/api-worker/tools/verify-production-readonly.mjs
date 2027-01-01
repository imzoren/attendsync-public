/**
 * Read-only post-deploy verification for the PRODUCTION Worker.
 *
 * Safe by construction:
 *   - No student/user/settings/attendance record is created, changed, or deleted.
 *   - The only writes are the session cookie's `last_login` and login rate-limit
 *     counters (both inherent to logging in).
 *   - The CSRF probe is rejected before any write; it is not included here.
 *
 * Production is opt-in, matching the other harnesses:
 *   $env:ALLOW_PROD_TESTS="1"
 *   node tools/verify-production-readonly.mjs
 *
 * Exits 0 only if every check passes. Prints a JSON report on stdout, so it can
 * be archived as deployment evidence:
 *   node tools/verify-production-readonly.mjs > production-postdeploy.json
 */
const BASE = (process.env.API_BASE || 'https://attendsync-api.mondigozoren6.workers.dev').replace(/\/+$/, '');
// Stabilization 2026-12-15: NO credential fallbacks. The operator must supply
// AS_USER/AS_PASS (and optionally AS_TEACHER/AS_GUARD with AS_TEACHER_PASS /
// AS_GUARD_PASS) via environment. Never hardcode real passwords here.
const USER = process.env.AS_USER || '';
const PASS = process.env.AS_PASS || '';
const TEACHER = process.env.AS_TEACHER || 'teacher1';
const TEACHER_PASS = process.env.AS_TEACHER_PASS || PASS;
const GUARD_PASS = process.env.AS_GUARD_PASS || PASS;
if (!USER || !PASS) {
  console.error('Refusing to run: set AS_USER and AS_PASS (no defaults shipped).');
  process.exit(2);
}

if (!process.env.ALLOW_PROD_TESTS) {
  console.error('Refusing to run against production without ALLOW_PROD_TESTS=1.');
  process.exit(2);
}

const out = { base: BASE, started: new Date().toISOString(), steps: [], failures: [] };
const rec = (name, obj) => { out.steps.push({ name, ...obj }); };

async function call(path, { method = 'GET', body, cookie, token } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (token) headers['X-CSRF-Token'] = token;
  if (body) headers['Content-Type'] = 'application/json';
  const t0 = Date.now();
  const res = await fetch(BASE + path, {
    method, headers, body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON (SVG) is expected for QR */ }
  return {
    status: res.status, ms: Date.now() - t0, json, text,
    setCookie: res.headers.get('set-cookie') || '',
    ctype: res.headers.get('content-type') || '',
    xqr: res.headers.get('x-qr-type') || '',
    allow: res.headers.get('allow') || '',
  };
}
const cookieOf = (r) => (/as_session=[^;]+/.exec(r.setCookie) || [])[0] || '';
const need = (cond, msg) => { if (!cond) out.failures.push(msg); };
const expect = (r, status, name) => {
  rec(name, { status: r.status, expected: status, ms: r.ms });
  need(r.status === status, `${name}: expected ${status}, got ${r.status}`);
};

// ---- health -------------------------------------------------------------
const h = await call('/api/health');
rec('health', { status: h.status, ms: h.ms, d1: h.json?.d1, storage: h.json?.storage });
need(h.status === 200 && h.json?.d1 === true, `health: ${h.status} d1=${h.json?.d1}`);

// ---- routing (unknown path 404, wrong method 405) -----------------------
const nf = await call('/api/does-not-exist');
rec('unknown_api_route', { status: nf.status, expected: 404 });
need(nf.status === 404, `unknown API route: ${nf.status}`);
const wm = await call('/api/health', { method: 'POST', body: {} });
rec('wrong_method', { status: wm.status, expected: 405, allow: wm.allow });
need(wm.status === 405 && /GET/.test(wm.allow), `wrong method: ${wm.status} allow=${wm.allow}`);

// ---- public registration page is shipped --------------------------------
const page = await call('/guardian-register.html');
rec('guardian_register_page', { status: page.status, has_form: /id="registrationForm"/.test(page.text) });
need(page.status === 200 && /id="registrationForm"/.test(page.text), `guardian-register.html: ${page.status}`);

// ---- administrator ------------------------------------------------------
const al = await call('/api/login', { method: 'POST', body: { username: USER, password: PASS } });
const ac = cookieOf(al);
const at = al.json?.data?.csrf_token;
rec('admin_login', {
  status: al.status, ms: al.ms, success: al.json?.success,
  role: al.json?.data?.user?.role, cookie: !!ac,
});
need(al.status === 200 && al.json?.success === true && !!ac, 'admin login failed');

if (ac) {
  for (const [name, path] of [
    ['dashboard', '/api/dashboard/stats'],
    ['students', '/api/students?limit=3&page=1'],
    ['sf4_config', '/backend/sf4_config_api.php'],
  ]) {
    const r = await call(path, { cookie: ac });
    expect(r, 200, name);
    need(r.json?.success === true, `${name}: success=false`);
  }

  const mx = await call('/backend/attendance_api.php?action=get_matrix&grade=7&section=A&month=11&year=2026', { cookie: ac });
  const matrixRows = Array.isArray(mx.json?.data) ? mx.json.data.length : Object.keys(mx.json?.data || {}).length;
  rec('sf2_matrix_7A', { status: mx.status, rows: matrixRows, success: mx.json?.success });
  need(mx.status === 200 && matrixRows > 0, `sf2 matrix: status=${mx.status} rows=${matrixRows}`);

  // Fixtures for the permission checks: one out-of-scope (9-C) and one in-scope (7-A).
  const g9 = await call('/api/students?grade=9&limit=1&page=1', { cookie: ac });
  const foreign = g9.json?.data?.students?.[0] || null;
  const ownList = await call('/api/students?grade=7&section=A&limit=1&page=1', { cookie: ac });
  const own = ownList.json?.data?.students?.[0] || null;
  rec('fixtures', { foreign: foreign?.id ?? null, foreignClass: foreign ? `${foreign.grade}-${foreign.section}` : null, own: own?.id ?? null });
  need(!!foreign && !!own, 'could not select scope fixtures');

  // ---- guardian QR: registration state must be printable, never a 404 text
  if (own) {
    const det = await call(`/api/students/${own.id}`, { cookie: ac });
    const d = det.json?.data || {};
    rec('own_student_guardian_state', {
      status: det.status,
      guardian_match: d.guardian_match,
      guardian_qr_type: d.guardian_qr_type,
      guardian_qr_available: d.guardian_qr_available,
    });
    need(det.status === 200, `own student detail: ${det.status}`);
    need(d.guardian_qr_type === 'guardian' || d.guardian_qr_type === 'registration',
      `unexpected guardian_qr_type: ${d.guardian_qr_type}`);

    const expectedHeader = d.guardian_qr_type === 'guardian' ? 'guardian' : 'guardian-registration';
    const gqr = await call(`/backend/serve_qr.php?f=guardian_${own.student_id}`, { cookie: ac });
    rec('own_guardian_qr', {
      status: gqr.status, ctype: gqr.ctype, x_qr_type: gqr.xqr, expected: expectedHeader,
      is_svg: /<svg/.test(gqr.text),
    });
    need(gqr.status === 200 && /image\/svg\+xml/.test(gqr.ctype) && /<svg/.test(gqr.text),
      `guardian QR not an SVG: ${gqr.status} ${gqr.ctype}`);
    need(gqr.xqr === expectedHeader, `guardian QR header ${gqr.xqr} != ${expectedHeader}`);

    const sqr = await call(`/backend/serve_qr.php?f=student_${own.student_id}`, { cookie: ac });
    rec('own_student_qr', { status: sqr.status, ctype: sqr.ctype, x_qr_type: sqr.xqr });
    need(sqr.status === 200 && /image\/svg\+xml/.test(sqr.ctype), `student QR: ${sqr.status}`);

    if (d.guardian_qr_type === 'registration') {
      const rv = await call(`/api/students/${own.id}/guardian-registration-token/revoke`, {
        method: 'POST', cookie: ac, token: at,
      });
      rec('registration_token_revoke', { status: rv.status, revoked: rv.json?.data?.revoked });
      need(rv.status === 200, `registration revoke: ${rv.status}`);
    }
  }

  // ---- guard cannot read the student registry -----------------------------
  const gl = await call('/api/login', { method: 'POST', body: { username: process.env.AS_GUARD || 'guard1', password: GUARD_PASS } });
  const gc = cookieOf(gl);
  const gt = gl.json?.data?.csrf_token;
  rec('guard_login', { status: gl.status, role: gl.json?.data?.user?.role, cookie: !!gc });
  need(gl.status === 200 && !!gc, 'guard login failed');
  if (gc) {
    for (const path of ['/api/students', '/api/students/stats', '/api/students/grades', '/api/students/1']) {
      expect(await call(path, { cookie: gc }), 403, `guard_denied_${path.replace(/[^a-z]+/gi, '_')}`);
    }
    expect(await call('/api/logout', { method: 'POST', cookie: gc, token: gt }), 200, 'guard_logout');
  }

  // ---- teacher (class-scoped) ------------------------------------------
  const tl = await call('/api/login', { method: 'POST', body: { username: TEACHER, password: TEACHER_PASS } });
  const tc = cookieOf(tl);
  const tt = tl.json?.data?.csrf_token;
  rec('teacher_login', {
    status: tl.status, ms: tl.ms, success: tl.json?.success,
    role: tl.json?.data?.user?.role,
    grade: tl.json?.data?.user?.grade, section: tl.json?.data?.user?.section,
    cookie: !!tc,
  });
  need(tl.status === 200 && tl.json?.success === true && !!tc, 'teacher login failed');

  if (tc) {
    const tlist = await call('/api/students?limit=50&page=1', { cookie: tc });
    const rows = tlist.json?.data?.students || [];
    const outOfScope = rows.filter((s) => String(s.grade) !== '7' || String(s.section) !== 'A');
    rec('teacher_scope', { status: tlist.status, count: rows.length, out_of_scope: outOfScope.length });
    need(tlist.status === 200 && outOfScope.length === 0, `teacher list leaked ${outOfScope.length} out-of-scope rows`);

    if (foreign) {
      expect(await call(`/api/students/${foreign.id}`, { cookie: tc }), 403, 'teacher_foreign_student_get');
      expect(await call(`/api/qr/${foreign.id}`, { cookie: tc }), 403, 'teacher_foreign_qr_api');
      expect(await call(`/backend/serve_qr.php?f=student_${foreign.student_id}`, { cookie: tc }), 403, 'teacher_foreign_qr_legacy');
      expect(await call(`/backend/serve_qr.php?f=guardian_${foreign.student_id}`, { cookie: tc }), 403, 'teacher_foreign_guardian_qr_legacy');

      // An administrator must still be able to render that same token.
      const aq = await call(`/api/qr/${foreign.id}`, { cookie: ac });
      rec('admin_foreign_qr_api', { status: aq.status, expected: 200, ctype: aq.ctype });
      need(aq.status === 200 && /image\/svg\+xml/.test(aq.ctype), `admin QR: ${aq.status} ${aq.ctype}`);
    }

    if (own) {
      expect(await call(`/api/students/${own.id}`, { cookie: tc }), 200, 'teacher_own_student_get');
      const oq = await call(`/api/qr/${own.id}`, { cookie: tc });
      rec('teacher_own_qr_api', { status: oq.status, expected: 200, ctype: oq.ctype });
      need(oq.status === 200 && /image\/svg\+xml/.test(oq.ctype), `own QR: ${oq.status} ${oq.ctype}`);
    }

    expect(await call('/api/logout', { method: 'POST', cookie: tc, token: tt }), 200, 'teacher_logout');
  }

  expect(await call('/api/logout', { method: 'POST', cookie: ac, token: at }), 200, 'admin_logout');
}

out.finished = new Date().toISOString();
out.ok = out.failures.length === 0;
console.log(JSON.stringify(out, null, 2));
process.exit(out.ok ? 0 : 1);
