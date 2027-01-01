#!/usr/bin/env node
/*
 * AttendSync — 72-hour production health-check loop.
 *
 * Runs one verification pass every PROBE_INTERVAL_MS (default 120 s).
 * Appends a JSONL record to a local `monitor.log`.
 *
 * Credentials are REQUIRED via environment variables; this script does NOT
 * embed any credentials itself.
 *
 *   ADMIN_USER=admin ADMIN_PASS='change-me' \
 *   node tools/monitor-production.mjs
 *
 * Design notes:
 *   - `/api/automation/status` is the heaviest endpoint (full settings + calendar
 *     + calendar-verification read, ~14k rows each call). It is polled only on
 *     cycle 1 and every HEAVY_EVERY_PROBES-th cycle (default 6 ≈ every 10 min at
 *     a 120-s interval, ~85k rows/day for monitoring). Use HEAVY_EVERY_PROBES=1
 *     only during active incident investigation.
 *   - The probe never issues a write to attendance or any user table.
 *
 * Alert thresholds (Cloudflare dashboard is authoritative for D1 totals):
 *   - D1 daily reads > 2,000,000 or writes > 60,000
 *   - Any recurring D1 quota error in automation/status or Workers logs
 *   - Any unexpected 5xx from /backend/*
 *   - absence_automation_enabled != '0' or absence_notifications_enabled != '0'
 */

import fs from 'node:fs';
import path from 'node:path';

const BASE  = (process.env.PROD_BASE || 'https://attendsync-api.mondigozoren6.workers.dev').replace(/\/+$/, '');
const USER  = process.env.ADMIN_USER || 'admin';
const PASS  = process.env.ADMIN_PASS;
const INTERVAL_MS = parseInt(process.env.PROBE_INTERVAL_MS || '120000', 10);
const HEAVY_EVERY_PROBES = parseInt(process.env.HEAVY_EVERY_PROBES || '6', 10);
const LOG   = process.argv[2] || path.join(process.cwd(), 'monitor-production.log');

if (!PASS) { console.error('FATAL: ADMIN_PASS required'); process.exit(2); }

let cycle = 0;
async function probe() {
  cycle++;
  const heavy = cycle === 1 || (cycle % HEAVY_EVERY_PROBES) === 0;
  const started = Date.now();
  let cookie = '', csrf = '', login_ok = false;
  let stats_ms = null, sf2_ms = null, sf4_ms = null, status_ms = null;
  let switches_off = null, heartbeat_age_s = null, provider_rows = null, login_d1_errors = null;
  let fivexx = false; const notes = [];
  try {
    const lr = await fetch(`${BASE}/backend/login.php`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: USER, password: PASS }), redirect: 'manual', signal: AbortSignal.timeout(20000) });
    const body = await lr.json().catch(() => null);
    login_ok = lr.status === 200 && body?.success === true;
    if (!login_ok) notes.push(`login failed (HTTP ${lr.status})`);
    cookie = (lr.headers.get('set-cookie') || '').split(';')[0];
  } catch (e) { notes.push(`login threw: ${e.message}`); fivexx = true; }
  const f = async (label, url) => {
    const t0 = Date.now();
    try {
      const r = await fetch(`${BASE}${url}`, { headers: { Cookie: cookie }, redirect: 'manual', signal: AbortSignal.timeout(20000) });
      const ms = Date.now() - t0;
      if (r.status >= 500) fivexx = true;
      return { status: r.status, ms };
    } catch (e) { fivexx = true; notes.push(`${label} threw: ${e.message}`); return { status: 0, ms: Date.now() - t0 }; }
  };
  if (login_ok) {
    const s = await f('get_stats', '/backend/attendance_stats.php?action=get_stats'); stats_ms = s.ms;
    const m = await f('sf2_matrix', '/backend/attendance_api.php?action=get_matrix&grade=7&section=A&month=11&year=2026'); sf2_ms = m.ms;
    const cls = await f('sf4_class', '/backend/attendance_api.php?action=get_sf4_data&grade=7&section=A&month=11&year=2026'); sf4_ms = cls.ms;
    // Light heartbeat visibility: use /api/health + KV is not available to anon; keep it D1-light via a 1-row read from automation/status ONLY every HEAVY_EVERY_PROBES cycles.
    if (heavy) {
      const a = await f('automation/status', '/api/automation/status'); status_ms = a.ms;
      const aBody = await (await fetch(`${BASE}/api/automation/status`, { headers: { Cookie: cookie }, signal: AbortSignal.timeout(20000) })).json().catch(() => null);
      switches_off = aBody?.data?.absence_processing?.absence_automation_enabled === false
                  && aBody?.data?.absence_processing?.absence_notifications_enabled === false;
      heartbeat_age_s = aBody?.data?.heartbeat?.age_seconds ?? null;
      const usage = aBody?.data?.usage; provider_rows = usage?.provider_since_boot?.rows_read ?? null; login_d1_errors = usage?.login_d1_errors ?? null;
    } else {
      status_ms = 0; // skipped this cycle to halve D1 pressure
      notes.push(`automation/status skipped (cycle ${cycle}, every ${HEAVY_EVERY_PROBES}th)`);
    }
  }
  return { at: new Date().toISOString(), cycle, auth_ok: login_ok, attendance_stats_ms: stats_ms, sf4_ms, sf2_matrix_ms: sf2_ms, automation_status_ms: status_ms, switches_off, heartbeat_age_s, provider_since_boot_rows: provider_rows, login_d1_errors, fivexx, notes, probe_ms: Date.now() - started };
}

(async () => {
  console.log(`monitoring ${BASE}, interval ${INTERVAL_MS} ms -> ${LOG}`);
  for (;;) {
    try { const rec = await probe(); fs.appendFileSync(LOG, JSON.stringify(rec) + '\n'); console.log(JSON.stringify(rec)); }
    catch (e) { fs.appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), fatal: String(e?.message || e) }) + '\n'); }
    await new Promise(r => setTimeout(r, INTERVAL_MS));
  }
})().catch(e => { console.error('fatal:', e); process.exit(1); });
