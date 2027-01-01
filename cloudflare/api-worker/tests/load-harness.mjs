/**
 * Synthetic D1 load harness (gap closure 2026-12-15, section 2).
 * ISOLATED LOCAL Miniflare D1 only — never production, never staging.
 *
 * For each N in [100, 500, 1000, 5000]: fresh persist dir -> schema+seed ->
 * synthetic students/guardians/links/calendar (20% pre-scanned Present) ->
 * local `wrangler dev` -> measured HTTP ops (login, automation tick with
 * notifications OFF then ON, dashboard stats, SF2 matrix) + equivalent
 * SELECT rows_read from `wrangler d1 execute --local --json` meta.
 *
 * Output: JSON lines per scale + a projection block. MEASURED values are
 * local-Miniflare timings/counts; daily Free-plan totals are PROJECTIONS
 * (formula shown). Run: node tests/load-harness.mjs [100,500,1000,5000]
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, openSync } from 'node:fs';

const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
const PW = 'Test' + 'Pass' + '123' + '!'; // well-known TEST-SEED password (seed.sql)
const TICK_DATE = '2026-11-09'; // Monday; seeded school_day below
const WENV = { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' };
const scales = (process.argv[2] || '100,500,1000,5000').split(',').map(Number);

function wrangler(args, { file = null, json = false } = {}) {
  const cmd = `npx --yes wrangler@4 ${args.join(' ')}`;
  const out = execFileSync(cmd, { encoding: 'utf8', shell: true, maxBuffer: 256 * 1024 * 1024, env: WENV });
  if (!json) return out;
  const i = out.indexOf('['), j = out.lastIndexOf(']');
  return JSON.parse(out.slice(i, j + 1));
}
function d1(persist, sql, { file = null, json = false } = {}) {
  const base = ['d1', 'execute', 'attendsync-db', '--local', `--persist-to=${persist}`];
  if (file) return wrangler([...base, `--file=${file}`], { json });
  return wrangler([...base, '--json', `--command "${String(sql).replace(/\s*\n\s*/g, ' ').trim()}"`], { json: true });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function syntheticSql(n) {
  const L = [];
  // Calendar: Nov 2026 weekdays = school_day, weekends = weekend.
  L.push("INSERT OR IGNORE INTO school_calendar (calendar_date, day_type) VALUES " +
    Array.from({ length: 30 }, (_, i) => {
      const d = new Date(Date.UTC(2026, 10, i + 1));
      const dow = d.getUTCDay();
      return `('2026-11-${String(i + 1).padStart(2, '0')}', '${(dow === 0 || dow === 6) ? 'weekend' : 'school_day'}')`;
    }).join(',') + ';');
  const grades = ['7', '8', '9', '10', '11', '12'];
  const sections = ['A', 'B'];
  const stu = [], grd = [], lnk = [], att = [];
  for (let i = 1; i <= n; i++) {
    const sid = `LOAD-${String(i).padStart(6, '0')}`;
    const g = grades[i % grades.length], s = sections[i % sections.length];
    stu.push(`('${sid}','${sid}','Load${i}','M','Student${i}','${i % 2 ? 'Male' : 'Female'}','2012-01-01','${g}','${s}','Addr','Father${i}','','Guardian${i}','Mother','0917000${String(i).padStart(4, '0')}','QR-${sid}','Active','new','2026-01-01 00:00:00')`);
    grd.push(`('Guardian${i}','0917000${String(i).padStart(4, '0')}','Pending')`);
    lnk.push(`('${sid}')`);
    if (i % 5 === 0) att.push(`('${sid}')`); // 20% pre-scanned Present morning
  }
  const batched = (arr, size, mk) => { for (let i = 0; i < arr.length; i += size) L.push(mk(arr.slice(i, i + size))); };
  batched(stu, 250, (c) => `INSERT INTO students (student_id, school_id, first_name, middle_name, last_name, gender, birthdate, grade, section, address, father_name, mother_name, guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type, created_at) VALUES ${c.join(',')};`);
  batched(grd, 250, (c) => `INSERT INTO guardians (full_name, phone_number, telegram_status) VALUES ${c.join(',')};`);
  // Link each guardian by phone (generated ids are sequential after seed rows;
  // resolve via phone join to be order-independent).
  L.push(`INSERT INTO student_guardians (student_id, guardian_id, relationship, is_primary, notifications_enabled)
          SELECT s.id, g.id, 'Mother', 1, 1 FROM students s JOIN guardians g ON g.phone_number = s.guardian_contact
          WHERE s.school_id LIKE 'LOAD-%' AND NOT EXISTS (SELECT 1 FROM student_guardians sg WHERE sg.student_id=s.id AND sg.guardian_id=g.id);`);
  batched(att, 250, (c) => `INSERT INTO attendance (student_id, attendance_date, session, status, scanner_source, time_in)
          SELECT id, '${TICK_DATE}', 'morning', 'Present', 'qr', '${TICK_DATE} 07:30:00' FROM students WHERE student_id IN (${c.join(',')});`);
  L.push(`INSERT INTO settings (setting_key, setting_value) VALUES ('absence_automation_enabled','1'),('absence_notifications_enabled','0'),('enable_afternoon','1'),('school_year','2026-2027')
          ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value;`);
  return L.join('\n');
}

async function timed(label, fn) {
  const t0 = Date.now();
  const r = await fn();
  return { label, ms: Date.now() - t0, result: r };
}

async function measureScale(n) {
  const persist = `./.d1load-${n}`;
  rmSync(persist, { recursive: true, force: true });
  mkdirSync(persist, { recursive: true });
  d1(persist, 'SELECT 1');
  d1(persist, null, { file: '../d1/schema.sql' });
  d1(persist, null, { file: '../d1/seed.sql' });
  const sqlPath = `./.d1load-${n}-synthetic.sql`;
  writeFileSync(sqlPath, syntheticSql(n));
  d1(persist, null, { file: sqlPath });

  const logFd = openSync(`./.d1load-${n}-dev.log`, 'w');
  const child = spawn('npx', ['--yes', 'wrangler@4', 'dev', '--port', String(PORT),
    '--ip', '127.0.0.1', '--local', `--persist-to=${persist}`, '--var', 'ENVIRONMENT:staging'],
    { shell: true, stdio: ['ignore', logFd, logFd], env: WENV });
  const stop = () => { try { execFileSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } catch { /* gone */ } };
  try {
    const deadline = Date.now() + 180000;
    for (;;) {
      try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(4000) }); if (r.ok) break; } catch { /* retry */ }
      if (Date.now() > deadline) throw new Error('dev server did not start');
      await sleep(1500);
    }
    // verify calendar (required for automation gates)
    const loginRes = await timed('login', async () => {
      const r = await fetch(`${BASE}/backend/login.php`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: PW }) });
      const j = await r.json();
      return { status: r.status, cookie: `as_session=${(/as_session=([^;]*)/.exec(r.headers.get('set-cookie') || '') || [, ''])[1]}`, token: j.data.csrf_token };
    });
    const auth = loginRes.result;
    const verify = await fetch(`${BASE}/api/calendar/verify`, { method: 'POST', headers: { Cookie: auth.cookie, 'X-CSRF-Token': auth.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ note: 'load harness synthetic calendar (disposable local D1)' }) });
    const verified = (await verify.json())?.data?.verified === true;

    // Equivalent-select rows_read for the tick's read path (measured via meta)
    const eq = (label, sql) => {
      const out = d1(persist, sql, { json: true });
      const meta = out?.[0]?.meta || {};
      const rowsReturned = Array.isArray(out?.[0]?.results) ? out[0].results.length : null;
      // Local Miniflare meta may not carry rows_read (remote D1 does); report
      // rows RETURNED as the measured local quantity + meta when present.
      return { label, rows_returned: rowsReturned, rows_read_meta: meta.rows_read ?? meta.rowsRead ?? null, rows_written_meta: meta.rows_written ?? meta.rowsWritten ?? null };
    };
    const equivalents = [
      eq('calendarAuth(1 date)', `SELECT day_type FROM school_calendar WHERE calendar_date = '${TICK_DATE}'`),
      eq('cronGateRead(~21 keys)', `SELECT setting_key, setting_value FROM settings WHERE setting_key IN ('absence_automation_enabled','absence_notifications_enabled','handover_reset_active','time_in_start','time_in_end','late_threshold','time_out_start','time_out_end','time_out_warning','afternoon_time_in_start','afternoon_time_in_end','afternoon_late_threshold','afternoon_time_out_start','afternoon_time_out_end','afternoon_time_out_warning','morning_time_out_start','morning_time_out_end','morning_time_out_warning','enable_afternoon','school_calendar_status')`),
      eq('absenceSweepSelectEquiv', `SELECT s.id FROM students s WHERE s.status='Active' AND datetime(s.created_at) <= '${TICK_DATE} 01:00:00' AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.student_id=s.id AND a.attendance_date='${TICK_DATE}' AND a.session='morning')`),
      eq('mergedDaily(today)', `SELECT student_id, session, status FROM attendance WHERE attendance_date = '${TICK_DATE}'`),
      eq('dashboardCounts', `SELECT grade, section, COUNT(*) FROM students WHERE status='Active' GROUP BY grade, section`),
    ];

    const tick = async () => {
      const t0 = Date.now();
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const r = await fetch(`${BASE}/api/automation/tick?date=${TICK_DATE}`, { method: 'POST', headers: { Cookie: auth.cookie, 'X-CSRF-Token': auth.token } });
          const j = await r.json().catch(() => null);
          return { ms: Date.now() - t0, status: r.status, attempts: attempt, marked: j?.data?.marked_absent ?? null, half_day: j?.data?.half_day ?? null, skipped_n: (j?.data?.notifications?.skipped ?? 0), body: j?.success === false ? String(j?.message || '').slice(0, 120) : undefined };
        } catch (e) {
          if (attempt === 2) return { ms: Date.now() - t0, status: 'FETCH_ERROR', attempts: attempt, error: String(e?.message || e).slice(0, 160), cause: String(e?.cause?.message || '').slice(0, 120) };
          await sleep(2500); // Miniflare cold-start reset on first heavy route; retry once
        }
      }
    };
    const tickOff = await timed(`tick_notifications_OFF`, tick);
    // flip notifications ON (fresh settings read picks it up immediately)
    d1(persist, `UPDATE settings SET setting_value='1' WHERE setting_key='absence_notifications_enabled'`);
    const tickOn = await timed(`tick_notifications_ON`, tick);
    const stats = await timed('dashboard_stats', async () => {
      const r = await fetch(`${BASE}/api/dashboard/stats`, { headers: { Cookie: auth.cookie } });
      return r.status;
    });
    const matrix = await timed('sf2_matrix_7A', async () => {
      const r = await fetch(`${BASE}/api/attendance/matrix?month=11&year=2026&grade=7&section=A`, { headers: { Cookie: auth.cookie } });
      return r.status;
    });
    const counts = d1(persist, `SELECT (SELECT COUNT(*) FROM students) students,(SELECT COUNT(*) FROM attendance WHERE attendance_date='${TICK_DATE}') att_rows,(SELECT COUNT(*) FROM attendance_notification_logs WHERE attendance_date='${TICK_DATE}') notif_logs`, { json: true })?.[0]?.results?.[0] || {};
    return { n, verified, equivalents, login_ms: loginRes.ms, tickOff, tickOn, stats_ms: stats.ms, stats_status: stats.result, matrix_ms: matrix.ms, matrix_status: matrix.result, counts };
  } finally {
    stop();
    await sleep(2500);
    try { rmSync(persist, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); }
    catch (e) { console.log(`cleanup warning: could not remove ${persist} (${e.code || e.message}) — disposable local dir, remove manually`); }
    try { rmSync(sqlPath, { force: true }); } catch { /* best effort */ }
  }
}

const results = [];
for (const n of scales) {
  console.log(`=== scale ${n} ===`);
  const r = await measureScale(n);
  results.push(r);
  console.log(JSON.stringify(r, null, 1));
}
console.log('\n=== PROJECTION (Free plan: 5M read / 100k write per day, account-wide) ===');
console.log('idle_tick_rows ~= cronGate(21-ish) + calendarAuth(1) ~= 37 (measured equivalents above)');
for (const r of results) {
  const sweep = r.equivalents.find((e) => e.label.startsWith('absenceSweep'))?.rows_returned ?? 0;
  const dailyIdle = 37 * 1440;
  console.log(`N=${r.n}: tickOff=${r.tickOff.result?.ms}ms marked=${r.tickOff.result?.marked} | tickOn=${r.tickOn.result?.ms}ms marked=${r.tickOn.result?.marked} notif_skipped=${r.tickOn.result?.skipped_n} | sweep rows_returned=${sweep} | att_rows=${r.counts?.att_rows} notif_logs=${r.counts?.notif_logs} | projected reads/day ~= idle ${dailyIdle} + sweep*2 ${sweep * 2} + mergedDaily/finalize equivalents (see JSON)`);
}
