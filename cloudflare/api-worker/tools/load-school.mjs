#!/usr/bin/env node
/**
 * AttendSync load test — disposable LOCAL D1 + local Worker. NEVER production.
 *
 *   node tools/load-school.mjs [sizes=500,1000,2000]
 *
 * What it measures (honestly labelled):
 *   - wall-clock ms per request/endpoint (real, local)
 *   - application-estimated rows via /api/automation/status usage counters (estimate)
 *   - row counts INSERTed for attendance/notification ledger (real, from d1 CLI output)
 *   - integrity invariants: no duplicate attendance, no duplicate sent ledger rows
 *
 * What it CANNOT measure locally:
 *   - actual Cloudflare D1 rows_read / rows_written (provider-side metric). Only the
 *     Cloudflare dashboard/Account Analytics sees those. Numbers printed here are
 *     app-side estimates and wall-clock results from a local (miniflare) D1.
 *
 * Safety:
 *   - local wrangler dev only, --persist-to a fresh throwaway directory per size
 *   - no external network calls (no TELEGRAM_BOT_TOKEN configured locally; cron ticks
 *     record guardian notifications as 'skipped'/'failed' in the disposable D1 only)
 *   - never touches production/staging endpoints
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SIZES = (process.argv[2] || '500,1000,2000').split(',').map((s) => parseInt(s, 10));
const PORT0 = 8797;
const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const PERSIST_BASE = join(ROOT, '.d1load');
const SCHEMA = join(ROOT, 'backups/d1/schema.sql');
const SEED = join(ROOT, 'backups/d1/seed.sql');
const OUT_DIR = join(ROOT, '..', '..', 'audit-output');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

function d1cmd(persist, file, json = true) {
  const args = ['--yes', 'wrangler@4', 'd1', 'execute', 'attendsync-db', '--local', '--persist-to', persist, '--file', file];
  if (json) args.push('--json');
  const out = execFileSync('npx', args, { encoding: 'utf8', shell: true, maxBuffer: 128 * 1024 * 1024, env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
  return out;
}
function d1query(persist, sql) {
  const one = String(sql).replace(/\s*\n\s*/g, ' ').trim();
  // Mirror the absence-policy harness: single shell-quoted command string.
  const cmd = `npx --yes wrangler@4 d1 execute attendsync-db --local --json --persist-to=${persist} --command "${one}"`;
  const out = execFileSync(cmd, { encoding: 'utf8', shell: true, maxBuffer: 128 * 1024 * 1024, env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
  try { return JSON.parse(out.slice(out.indexOf('['))); } catch { return null; }
}

function genSyntheticSql(N) {
  const lines = [];
  // guardians: N base + N/5 second guardians
  lines.push('DELETE FROM student_guardians;');
  lines.push('DELETE FROM learner_status;');
  lines.push('DELETE FROM attendance_notification_logs;');
  lines.push('DELETE FROM scan_audit;');
  lines.push('DELETE FROM attendance;');
  lines.push('DELETE FROM students;');
  lines.push('DELETE FROM guardians;');
  const grades = ['7', '8', '9', '10', '11', '12'];
  const sections = ['A', 'B'];
  const gVals = [];
  for (let i = 1; i <= N + Math.floor(N / 5); i++) {
    gVals.push(`(${2000 + i}, 'Load Test Guardian ${i}', '63917${String(100000 + i).slice(-6)}', 'ld-token-${i}', 'Pending')`);
  }
  const sVals = [];
  const sgVals = [];
  let gid = 0;
  for (let i = 1; i <= N; i++) {
    const gi = grades[(i - 1) % grades.length];
    const sec = sections[Math.floor((i - 1) / grades.length) % sections.length];
    const gender = i % 2 === 0 ? 'Male' : 'Female';
    sVals.push(`(${1000 + i}, 'STU-LD-${String(i).padStart(6, '0')}', 'ASNHS-LD-${String(i).padStart(6, '0')}', 'Load${i}', 'M', 'Student', '${gender}', '${gi}', '${sec}', 'Load Test Address ${i}', 'Guardian ${i}', 'Mother', '63917${String(100000 + i).slice(-6)}', 'QR-LD-${String(i).padStart(6, '0')}', 'Active', 'new', '2026-06-01 08:00:00')`);
    gid++;
    sgVals.push(`(${1000 + i}, ${2000 + gid}, 'Mother', 1)`);
    if (i % 5 === 0) {
      gid++;
      sgVals.push(`(${1000 + i}, ${2000 + gid}, 'Father', 0)`);
    }
  }
  const chunkVals = (cols, tuples, n) => {
    const out = [];
    for (let i = 0; i < tuples.length; i += n) {
      out.push(`INSERT INTO ${cols} VALUES\n${tuples.slice(i, i + n).join(',\n')};`);
    }
    return out.join('\n');
  };
  lines.push(chunkVals('guardians (id, full_name, phone_number, telegram_token, telegram_status)', gVals, 100));
  lines.push(chunkVals('students (id, student_id, school_id, first_name, middle_name, last_name, gender, grade, section, address, guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type, created_at)', sVals, 100));
  lines.push(chunkVals('student_guardians (student_id, guardian_id, relationship, is_primary)', sgVals, 200));
  // Backdated day 2026-11-15 (seeded verified school_day): 80% scanned Present in the morning.
  lines.push(
    `INSERT INTO attendance (student_id, attendance_date, session, time_in, status, scanner_source, created_at, updated_at)
     SELECT id, '2026-11-15', 'morning', '06:4' || (id % 10), 'Present', 'laptop', '2026-11-15 06:45:00', '2026-11-15 06:45:00'
       FROM students WHERE id >= 1001 AND (CAST(substr(student_id, -2) AS INTEGER) % 10) < 8;`
  );
  return lines.join('\n');
}

async function http(port, path, { method = 'GET', cookie, body, headers } = {}) {
  const t0 = Date.now();
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(headers || {}) },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'manual',
    signal: AbortSignal.timeout(180000),
  });
  const ms = Date.now() - t0;
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* binary/csv */ }
  return { status: res.status, ms, json, bytes: text.length, headers: res.headers };
}

async function runSize(N) {
  const persist = join(PERSIST_BASE, String(N), 'state');
  rmSync(join(PERSIST_BASE, String(N)), { recursive: true, force: true });
  mkdirSync(persist, { recursive: true });
  log(`\n=== size ${N}: applying schema/seed ===`);
  d1cmd(persist, SCHEMA, false);
  d1cmd(persist, SEED, false);
  const synthFile = join(PERSIST_BASE, String(N), 'synthetic.sql');
  writeFileSync(synthFile, genSyntheticSql(N));
  d1cmd(persist, synthFile, false);
  // Widen the morning Time-In window to cover "now" (load test only), so QR
  // scans measure the real write path instead of the "not started yet" branch.
  const winFile = join(PERSIST_BASE, String(N), 'window.sql');
  writeFileSync(winFile,
    `INSERT INTO settings (setting_key, setting_value, setting_group) VALUES
      ('time_in_start','00:00','attendance'),
      ('time_in_end','23:59','attendance'),
      ('late_threshold','15','attendance')
    ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value, updated_at=CURRENT_TIMESTAMP;`);
  d1cmd(persist, winFile, false);

  const port = PORT0 + N;
  log(`=== size ${N}: starting local worker on :${port} ===`);
  const child = spawn('npx', ['--yes', 'wrangler@4', 'dev', '--port', String(port), '--ip', '127.0.0.1', '--local', `--persist-to=${persist}`],
    { shell: true, stdio: 'ignore', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
  let ok = false;
  for (let attempt = 0; attempt < 120; attempt++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(3000) }); if (r.ok) { ok = true; break; } } catch { /* booting */ }
    await sleep(1500);
  }
  if (!ok) { log('worker failed to start'); try { execFileSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } catch { /* */ } return null; }

  const out = { size: N, port, steps: [], notes: [] };
  const timeit = async (label, fn) => { const r = await fn(); out.steps.push({ label, ms: r.ms, status: r.status }); log(`  ${label}: ${r.ms} ms (HTTP ${r.status})`); return r; };

  try {
    // ---- login (capture CSRF token used by the web frontend) ----------------
    const login = await timeit('login admin', () => http(port, '/api/login', { method: 'POST', body: { username: 'admin', password: 'TestPass123!' } }));
    let cookie = '';
    const setCookie = login.headers.get('set-cookie') || '';
    cookie = setCookie.split(';')[0];
    const csrf = login.json?.data?.csrf_token || '';
    if (!cookie) { log('!! login failed — aborting size', N); out.notes.push('login_failed'); return out; }
    const xsrf = { 'X-CSRF-Token': csrf };

    // ---- dashboard stats (legacy path) -----------------------------------
    const stats1 = await timeit('dashboard stats (cold)', () => http(port, '/backend/attendance_stats.php?action=get_stats', { cookie }));
    const stats2 = await timeit('dashboard stats (warm/cache)', () => http(port, '/backend/attendance_stats.php?action=get_stats', { cookie }));
    out.dashboard_cached_speedup_ms = (stats1.ms || 0) - (stats2.ms || 0);

    const apiStats = await timeit('/api/dashboard/stats (cold)', () => http(port, '/api/dashboard/stats', { cookie }));
    const apiStats2 = await timeit('/api/dashboard/stats (warm/cache)', () => http(port, '/api/dashboard/stats', { cookie }));

    // ---- chart data -------------------------------------------------------
    await timeit('chart data 30d (attendance_stats get_chart_data)', () => http(port, '/backend/attendance_stats.php?action=get_chart_data&start_date=2026-11-01&end_date=2026-11-30', { cookie }));

    // ---- SF2 matrix (grade 7-A) -------------------------------------------
    await timeit('SF2 matrix grade 7 A (get_matrix)', () => http(port, '/backend/attendance_api.php?action=get_matrix&grade=7&section=A&month=11&year=2026', { cookie }));

    // ---- SF4 per class (grade 7-A) -----------------------------------------
    await timeit('SF4 per-class grade 7 A (get_sf4_data)', () => http(port, '/backend/attendance_api.php?action=get_sf4_data&grade=7&section=A&month=11&year=2026', { cookie }));

    // ---- whole-school SF4 summary (all classes) ----------------------------
    await timeit('SF4 whole-school JSON (/api/reports/sf4, CSV)', () => http(port, '/api/reports/sf4?format=csv&month=11&year=2026', { cookie }));
    await timeit('SF4 generate (build + draft snapshots, disposable)', () => http(port, '/api/sf4/generate', { method: 'POST', cookie, headers: xsrf, body: { month: 11, year: 2026 } }));

    // ---- QR scans (200 distinct students; whatever window we are in) -------
    let scanMs = 0; let scanOk = 0; let scanSample = null;
    for (let i = 1; i <= 200; i++) {
      const r = await http(port, '/backend/attendance_api.php', { method: 'POST', cookie, headers: xsrf, body: { student_id: `QR-LD-${String(i).padStart(6, '0')}`, scanner_source: 'laptop' } });
      scanMs += r.ms; if (r.status === 200) scanOk++;
      if (i === 1) scanSample = { status: r.status, body: r.json || { raw: String(r.bytes).slice(0, 300) } };
    }
    out.steps.push({ label: 'QR scan x200 (total)', ms: scanMs, status: 200 });
    out.scan_sample = scanSample;
    log(`  QR scan x200 (total): ${scanMs} ms, http200: ${scanOk}, sample: ${JSON.stringify(scanSample)}`);

    // ---- cron backfill on back-dated finalized day -------------------------
    const tick1 = await timeit('cron backfill tick 2026-11-15 (cold)', () => http(port, '/api/automation/tick?date=2026-11-15', { method: 'POST', cookie, headers: xsrf }));
    out.tick1 = tick1.json?.data || tick1.json;
    const tick2 = await timeit('cron backfill tick 2026-11-15 (idempotent re-tick)', () => http(port, '/api/automation/tick?date=2026-11-15', { method: 'POST', cookie, headers: xsrf }));
    out.tick2 = tick2.json?.data || tick2.json;

    // ---- app-side usage counters -------------------------------------------
    const usage = await http(port, '/api/automation/status', { cookie });
    out.usage_after = usage.json?.data?.usage || null;

    // ---- dashboard after cron: absent counts must be visible ---------------
    const statsAfter = await timeit('dashboard stats (after cron; cache must reflect writes)', () => http(port, '/backend/attendance_stats.php?action=get_stats&date=2026-11-15', { cookie }));
    out.stats_after_cron = statsAfter.json || { raw: String(statsAfter.bytes).slice(0, 400) };

    // ---- SF2 exports --------------------------------------------------------
    await timeit('SF2 CSV export', () => http(port, '/backend/sf2_excel_export.php', { cookie }));

    // ---- integrity invariants via CLI ----------------------------------------
    const dup = d1query(persist, "SELECT COUNT(*) AS n FROM (SELECT student_id, attendance_date, session, COUNT(*) c FROM attendance GROUP BY student_id, attendance_date, session HAVING c > 1)");
    out.duplicate_attendance_groups = dup?.[0]?.results?.[0]?.n ?? dup?.[0]?.results?.[0]?.['COUNT(*)'] ?? null;
    const counts = d1query(persist, "SELECT status, COUNT(*) AS n FROM attendance WHERE attendance_date = '2026-11-15' GROUP BY status");
    out.status_counts_2026_11_15 = counts?.[0]?.results || null;
    const dupNotif = d1query(persist, "SELECT COUNT(*) AS n FROM (SELECT attendance_id, notification_type, COUNT(*) c FROM attendance_notification_logs GROUP BY attendance_id, notification_type HAVING c > 1)");
    out.duplicate_sent_ledger_groups = dupNotif?.[0]?.results?.[0]?.n ?? null;
    const logs = d1query(persist, "SELECT status, COUNT(*) AS n FROM attendance_notification_logs GROUP BY status");
    out.notification_ledger_counts = logs?.[0]?.results || null;

    log(`  integrity: dup attendance groups=${out.duplicate_attendance_groups}, notification ledger=${JSON.stringify(out.notification_ledger_counts)}`);
  } finally {
    try { execFileSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } catch { /* */ }
  }
  return out;
}

const results = [];
for (const N of SIZES) {
  const r = await runSize(N);
  if (r) results.push(r);
}
const outFile = join(OUT_DIR, `load-school-${new Date().toISOString().slice(0, 10)}.json`);
writeFileSync(outFile, JSON.stringify(results, null, 2));
// Keep a per-size snapshot as well so repeated runs don't overwrite history.
for (const r of results) {
  writeFileSync(join(OUT_DIR, `load-school-${r.size}-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}.json`), JSON.stringify([r], null, 2));
}
log(`\nwrote ${outFile}`);
// Disposable local D1 state is deleted; only the JSON summary is kept.
try { rmSync(PERSIST_BASE, { recursive: true, force: true }); } catch { /* best effort */ }
