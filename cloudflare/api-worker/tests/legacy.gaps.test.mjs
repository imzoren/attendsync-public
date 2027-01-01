/**
 * Regression tests for the previously-gapped legacy endpoints
 * (discovered by tests/legacy.coverage.mjs):
 *   - school_config_public.php   (public branding, no auth)
 *   - export_students.php        (CSV, fail-closed teacher scope)
 *   - user_api.php get/create/update/delete/get_teachers
 *   - register_student.php?action=peek_student_id
 *
 *   LEGACY_BASE=http://127.0.0.1:8788 node tests/legacy.gaps.test.mjs
 */
const BASE = process.env.LEGACY_BASE || 'http://127.0.0.1:8788';
let pass = 0; let fail = 0;
const check = (n, c, x = '') => { if (c) { pass++; console.log(`  ok   ${n}`); } else { fail++; console.log(`  FAIL ${n} ${x}`); } };

async function login(username, password) {
  const res = await fetch(`${BASE}/api/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const j = await res.json();
  if (!j.success) throw new Error(`login ${username} failed: ${JSON.stringify(j)}`);
  return {
    cookie: `as_session=${(/as_session=([^;]*)/.exec(res.headers.get('set-cookie') || '') || [, ''])[1]}`,
    token: j.data.csrf_token,
  };
}
const call = (s, method, path, body) => fetch(`${BASE}${path}`, {
  method,
  headers: {
    ...(s ? { Cookie: s.cookie } : {}),
    ...(body ? { 'Content-Type': 'application/json' } : {}),
    ...(s && method !== 'GET' ? { 'X-CSRF-Token': s.token } : {}),
  },
  body: body ? JSON.stringify(body) : undefined,
});

// ------------------------------------------------------ school_config_public
{
  const res = await fetch(`${BASE}/backend/school_config_public.php`);
  const j = await res.json();
  check('school_config_public works WITHOUT auth', res.status === 200 && j.success === true, `${res.status}`);
  check('  exposes school_name', typeof j.data?.school_name === 'string' && j.data.school_name.length > 0);
  check('  does NOT leak secrets/credentials', !JSON.stringify(j).match(/password|secret|token|api_key/i));
  const post = await fetch(`${BASE}/backend/school_config_public.php`, { method: 'POST' });
  check('  rejects non-GET (405)', post.status === 405, `${post.status}`);
}

const admin = await login('admin', 'TestPass123!');

/** Minimal RFC4180-ish CSV parser (handles quotes/commas/CRLF). */
function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\r') { /* skip */ }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.length > 1);
}

// ---------------------------------------------------------- export_students
{
  const res = await call(admin, 'GET', '/backend/export_students.php?scope=filtered');
  const ct = res.headers.get('content-type') || '';
  const text = await res.text();
  const table = parseCsv(text);
  check('export_students returns CSV', res.status === 200 && ct.includes('text/csv'), `${res.status} ${ct}`);
  check('  attachment filename present', /attachment; filename="Students_Export_\d{4}-\d{2}-\d{2}_\d{4}\.csv"/.test(res.headers.get('content-disposition') || ''), res.headers.get('content-disposition'));
  check('  exact PHP header row', table[0].join(',') === 'Student ID,Last Name,First Name,Middle Name,Grade,Section,Guardian Name,Contact Number,Status,Telegram Status,Date Registered', table[0].join(','));
  check('  has data rows', table.length > 1, `rows=${table.length}`);

  // The seed contains a stored spreadsheet-injection fixture; every cell that
  // would be treated as a formula must come out single-quote-prefixed (literal).
  const cells = table.slice(1).flat();
  const unescaped = cells.filter((c) => /^[=+@\t\r]/.test(c) || (/^-/.test(c) && !/^-?[\d.,]+$/.test(c)));
  const neutralised = cells.filter((c) => /^'[=+@-]/.test(c));
  check('  formula-leading cells are neutralised', unescaped.length === 0 && neutralised.length > 0, `unescaped=${unescaped.length} neutralised=${neutralised.length}`);

  const sel = await call(admin, 'GET', '/backend/export_students.php?scope=selected&ids=1');
  check('  scope=selected&ids=1 yields exactly one data row', parseCsv(await sel.text()).length === 2);
}

// --------------------------------------------- export_students teacher scope
{
  const teacher = await login('teacher1', 'TestPass123!');
  // Widen attempt: ask for a different grade/section + selected ids.
  const res = await call(teacher, 'GET', '/backend/export_students.php?scope=selected&grade=99&section=ZZ&ids=1,2,3,4,5');
  const rows = parseCsv(await res.text()).slice(1);
  const bad = rows.filter((r) => !(r[4] === '7' && r[5] === 'A'));
  check('Teacher export is pinned to own class (7/A)', bad.length === 0, `${bad.length} foreign rows: ${(bad[0] || []).join('|')}`);
  check('  teacher export is non-empty', rows.length > 0);
}

// ----------------------------------------------------------------- user_api
{
  const uniq = `qa_${Date.now().toString(36)}`;
  const create = await call(admin, 'POST', '/backend/user_api.php?action=create', {
    username: uniq, password: 'TeacherPass123!', first_name: 'QA', last_name: 'Teacher', role: 'Teacher', grade: '9', section: 'QA',
  });
  const cj = await create.json();
  check('user_api create', create.status === 200 && cj.success === true, `${create.status} ${JSON.stringify(cj)}`);
  const id = cj.data?.id;
  check('  create returns id', !!id);

  const get = await call(admin, 'GET', `/backend/user_api.php?action=get&id=${id}`);
  const gj = await get.json();
  check('user_api get', get.status === 200 && gj.success === true && gj.data.username === uniq, JSON.stringify(gj));
  check('  get has display_name', typeof gj.data?.display_name === 'string' && gj.data.display_name.includes('QA'));

  const upd = await call(admin, 'POST', '/backend/user_api.php?action=update', { id, first_name: 'QA2', role: 'Guard' });
  const uj = await upd.json();
  check('user_api update', upd.status === 200 && uj.success === true, JSON.stringify(uj));

  const teachers = await call(admin, 'GET', '/backend/user_api.php?action=get_teachers');
  const tj = await teachers.json();
  check('user_api get_teachers', teachers.status === 200 && tj.success === true && Array.isArray(tj.data), JSON.stringify(tj).slice(0, 120));
  check('  teacher rows carry full_name/display_name', tj.data.length > 0 && !!tj.data[0].full_name, JSON.stringify(tj.data?.[0] || {}));

  const del = await call(admin, 'DELETE', `/backend/user_api.php?action=delete&id=${id}`);
  const dj = await del.json();
  check('user_api delete', del.status === 200 && dj.success === true, JSON.stringify(dj));

  // Administrator protection through this endpoint (PHP behaviour).
  const mkAdmin = await call(admin, 'POST', '/backend/user_api.php?action=create', {
    username: `adm_${Date.now().toString(36)}`, password: 'AdminPass123!', first_name: 'A', last_name: 'B', role: 'Administrator',
  });
  const mj = await mkAdmin.json();
  check('user_api create rejects Administrator role', mkAdmin.status === 200 && mj.success === false, JSON.stringify(mj));
}

// -------------------------------------------------------- peek_student_id
{
  const res = await call(admin, 'GET', '/backend/register_student.php?action=peek_student_id');
  const j = await res.json();
  check('peek_student_id returns canonical id', res.status === 200 && j.success === true && /^STU-\d{4}-\d{6}$/.test(j.data?.student_id || ''), JSON.stringify(j));
  // The previewed id must be the id the next save would use.
  const again = await (await call(admin, 'GET', '/backend/register_student.php?action=peek_student_id')).json();
  check('  peek is stable (allocates nothing)', again.data?.student_id === j.data?.student_id, `${again.data?.student_id} vs ${j.data?.student_id}`);
}

// ------------------------------------------------------ unauthenticated gate
{
  const res = await fetch(`${BASE}/backend/export_students.php?scope=filtered`);
  const j = await res.json().catch(() => ({}));
  check('export_students requires auth', res.status === 401 && j.success === false, `${res.status}`);
}

console.log(`\nlegacy gap regression: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
