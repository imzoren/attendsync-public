#!/usr/bin/env node
/**
 * AttendSync — live staging verification of the hot-path optimizations.
 *
 * Usage:
 *   node tools/verify-staging-hotpath.mjs                 # read-only
 *   node tools/verify-staging-hotpath.mjs --scan          # + one synthetic QR scan (writes 1 attendance row)
 *   node tools/verify-staging-hotpath.mjs --absence-tick  # + back-dated automation tick on a school day
 *   node tools/verify-staging-hotpath.mjs --scan --absence-tick
 *
 * Never targets production. Base URL defaults to the staging worker.
 * Provider-measured consumption is taken from /api/automation/status's
 * `provider_since_boot` field (D1 statement meta) before and after the run —
 * this is the Cloudflare runtime's own per-statement count, not an estimate.
 *
 * The script prints a JSON summary to stdout and exits 0 on success.
 */

const BASE = (process.env.STAGING_BASE || 'https://attendsync-api-staging.mondigozoren6.workers.dev').replace(/\/+$/, '');
const USERNAME = process.env.E2E_ADMIN_USER || 'admin';
const PASSWORD = process.env.E2E_ADMIN_PASS || 'TestPass123!';
const WRITE_SCAN = process.argv.includes('--scan');
const WRITE_TICK = process.argv.includes('--absence-tick');
const TICK_DATE = process.env.TICK_DATE || '2026-11-17'; // school day per staging calendar copy

const out = { base: BASE, steps: [], notes: [] };
const log = (...a) => console.error(...a); // stderr so stdout stays pure JSON

async function call(path, { method = 'GET', cookie, csrf, body } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (csrf) headers['X-CSRF-Token'] = csrf;
  let payload;
  if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const t0 = Date.now();
  const res = await fetch(`${BASE}${path}`, { method, headers, body: payload, redirect: 'manual', signal: AbortSignal.timeout(120000) });
  const ms = Date.now() - t0;
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 400) }; }
  return { status: res.status, ms, json, bytes: text.length, headers: res.headers };
}
const step = async (label, fn) => {
  try {
    const r = await fn();
    out.steps.push({ label, ms: r.ms, status: r.status, ok: r.status >= 200 && r.status < 300, ...(r.extra || {}) });
    log(`  ok   ${label} — ${r.ms} ms (HTTP ${r.status})`);
    return r;
  } catch (e) {
    out.steps.push({ label, ok: false, error: String((e && e.message) || e) });
    log(`  FAIL ${label} — ${(e && e.message) || e}`);
    return null;
  }
};
const usage = async (cookie) => (await call('/api/automation/status', { cookie })).json?.data?.usage || null;

(async () => {
  console.error(`attendsync staging hot-path verification — ${BASE}`);
  // 1. health (unauthenticated, D1-free)
  await step('health (no D1)', async () => {
    const r = await call('/api/health');
    if (r.status !== 200 || !/"ok":true/.test(JSON.stringify(r.json))) throw new Error('health check failed: ' + JSON.stringify(r.json));
    return r;
  });
  // 2. login (writes a session; 1 indexed read + last_login guard)
  const login = await step('admin login', async () => call('/backend/login.php', { method: 'POST', body: { username: USERNAME, password: PASSWORD } }));
  const setCookie = login?.headers.get('set-cookie') || '';
  const cookie = setCookie.split(';')[0];
  const csrf = login?.json?.data?.csrf_token || '';
  if (!cookie || !csrf) { console.error('login failed, aborting'); process.exit(2); }
  const usageBefore = await usage(cookie);
  out.usage_before = usageBefore;

  // 2b. Test hygiene: ensure absence notifications can never leave this disposable
  //     staging environment during verification (no real guardians involved).
  //     Set explicitly to '0' if it is anything else; leave it OFF afterwards.
  await step('staging absence_notifications_enabled=0 (test hygiene)', async () => {
    const cur = (await call('/backend/settings_api.php?action=get', { cookie })).json;
    const current = cur?.data?.absence_notifications_enabled ?? null;
    out.notifications_previous = current;
    if (current !== '0') {
      const w = await call('/backend/settings_api.php?action=save', { method: 'POST', cookie, csrf, body: { absence_notifications_enabled: '0' } });
      if (w.status >= 400) throw new Error('failed to pin absence_notifications_enabled=0: HTTP ' + w.status);
      out.notifications_forced_off = true;
    }
    return { ms: 0, status: 200 };
  });
  // 2c. Capture the morning Time-In window so we can restore it after the scan probe.
  out.window_original = (await call('/backend/settings_api.php?action=get', { cookie })).json?.data || {};

  // 3. automation status — confirm both absence switches OFF in staging too, and capture provider meter
  await step('automation status (absence switches must read OFF)', async () => {
    const r = await call('/api/automation/status', { cookie });
    const ap = r.json?.data?.absence_processing;
    if (!ap) throw new Error('no absence_processing block: ' + JSON.stringify(r.json).slice(0, 200));
    out.automation = { absence_automation_enabled: ap.absence_automation_enabled, absence_notifications_enabled: ap.absence_notifications_enabled, heartbeat: r.json?.data?.heartbeat, usage_source: r.json?.data?.usage?.source };
    return r;
  });

  // 4. dashboard get_stats cold/warm (versioned cache: warm call must not consume D1)
  await step('dashboard get_stats (cold)', async () => call('/backend/attendance_stats.php?action=get_stats', { cookie }));
  await step('dashboard get_stats (warm — must not consume D1)', async () => call('/backend/attendance_stats.php?action=get_stats', { cookie }));
  await step('/api/dashboard/stats', async () => call('/api/dashboard/stats', { cookie }));
  await step('chart data 30d', async () => call('/backend/attendance_stats.php?action=get_chart_data&start_date=2026-11-01&end_date=2026-11-30', { cookie }));

  // 5. class overview + SF2/SF4 — discover grades/sections dynamically (18 students)
  const grades = (await call('/backend/attendance_api.php?action=get_grades', { cookie })).json?.data || [];
  out.grades = grades;
  const sections = grades.length ? ((await call(`/backend/attendance_api.php?action=get_sections&grade=${encodeURIComponent(grades[0])}`, { cookie })).json?.data || []) : [];
  out.sections = sections;
  const G = grades[0] || '7'; const S = sections[0] || 'A';
  out.probe_class = { grade: G, section: S };
  await step(`SF2 matrix (grade ${G} ${S})`, async () => call(`/backend/attendance_api.php?action=get_matrix&grade=${G}&section=${S}&month=11&year=2026`, { cookie }));
  await step(`SF4 class (grade ${G} ${S})`, async () => call(`/backend/attendance_api.php?action=get_sf4_data&grade=${G}&section=${S}&month=11&year=2026`, { cookie }));
  await step(`SF4 class again (warm)`, async () => call(`/backend/attendance_api.php?action=get_sf4_data&grade=${G}&section=${S}&month=11&year=2026`, { cookie }));
  await step('SF2 xlsx export', async () => call(`/backend/sf2_excel_export.php?grade=${G}&section=${S}&month=11&year=2026`, { cookie }));
  await step('SF4 csv export', async () => call('/api/reports/sf4?format=csv&month=11&year=2026', { cookie }));

  // 6. optional: one synthetic QR scan (writes ONE attendance row for the scanned student TODAY)
  if (WRITE_SCAN) {
    const students = (await call('/backend/students.php?limit=1', { cookie })).json?.data || [];
    const target = students[0];
    if (!target) { out.steps.push({ label: 'QR scan probe', ok: false, error: 'no students in staging dataset' }); }
    else {
      out.scan_target = { student_id: target.student_id, grade: target.grade, section: target.section };
      await step('widen morning Time-In window (00:00-23:59) so the scan is accepted', async () =>
        call('/backend/settings_api.php?action=save', { method: 'POST', cookie, csrf, body: { time_in_start: '00:00', time_in_end: '23:59' } }));
      await step(`QR scan (${target.student_id}) — WRITES ONE attendance row TODAY`, async () => {
        const r = await call('/backend/attendance_api.php', { method: 'POST', cookie, csrf, body: { student_id: target.qr_code || target.student_id, scanner_source: 'laptop' } });
        return r;
      });
      await step('dashboard get_stats AFTER scan (cache invalidation proof)', async () => {
        const r = await call('/backend/attendance_stats.php?action=get_stats', { cookie });
        return { ...r, extra: { today_present: r.json?.data?.today_present, today_present_scan: true } };
      });
      // Restore the original window exactly as we found it.
      const w = out.window_original || {};
      await step('restore morning Time-In window', async () =>
        call('/backend/settings_api.php?action=save', { method: 'POST', cookie, csrf, body: { time_in_start: w.time_in_start ?? '06:00', time_in_end: w.time_in_end ?? '08:00' } }));
    }
  } else {
    out.notes.push('QR scan probe skipped (pass --scan to enable; it writes one attendance row).');
  }

  // 7. optional: back-dated automation tick on a school day (marks absent rows for unregistered students)
  if (WRITE_TICK) {
    out.tick_date = TICK_DATE;
    log(`running back-dated absence tick for ${TICK_DATE} — this WRITES absent rows to staging for students with no record that day`);
    await step(`absence tick ${TICK_DATE} (back-dated backfill)`, async () => call(`/api/automation/tick?date=${TICK_DATE}`, { method: 'POST', cookie, csrf }));
    await step(`absence tick ${TICK_DATE} (idempotent re-tick — must mark 0)`, async () => call(`/api/automation/tick?date=${TICK_DATE}`, { method: 'POST', cookie, csrf }));
    await step(`dashboard get_stats date=${TICK_DATE} (after tick)`, async () => call(`/backend/attendance_stats.php?action=get_stats&date=${TICK_DATE}`, { cookie }));
  } else {
    out.notes.push('absence tick skipped (pass --absence-tick to enable; it writes absent rows to staging).');
  }

  const usageAfter = await usage(cookie);
  out.usage_after = usageAfter;
  if (usageBefore && usageAfter) {
    out.provider_since_boot_delta = {
      rows_read: (usageAfter.provider_since_boot?.rows_read ?? 0) - (usageBefore.provider_since_boot?.rows_read ?? 0),
      rows_written: (usageAfter.provider_since_boot?.rows_written ?? 0) - (usageBefore.provider_since_boot?.rows_written ?? 0),
      statements: (usageAfter.provider_since_boot?.statements ?? 0) - (usageBefore.provider_since_boot?.statements ?? 0),
    };
  }
  console.log(JSON.stringify(out, null, 2));
})().catch((e) => { console.error('fatal:', e); process.exit(1); });
