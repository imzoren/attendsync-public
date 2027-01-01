/**
 * Lightweight D1 row-usage tracker. KV holds one integer per (date, kind)
 * plus the grand total for backwards compatibility.
 *
 * Honesty contract — read this before using the numbers:
 *   - These counters are APPLICATION-SIDE ESTIMATES only. Rows are counted as
 *     rows RETURNED by queries we instrument, plus explicitly supplied
 *     estimates. They are NOT, and can never be presented as, the actual
 *     rows read/written at the Cloudflare D1 layer (which includes index
 *     pages, retries, etc.).
 *   - The ONLY authoritative source for Free-Tier consumption is the
 *     Cloudflare account dashboard (Workers & Pages → D1 → Metrics, or the
 *     Account Analytics API). This module deliberately cannot and does not
 *     read that API.
 *   - Provider-reported figures, when available via `meta.rows_read` /
 *     `meta.rows_written` on a D1 statement, are counted separately under
 *     `metrics:d1:provider:<date>:<kind>` and are labelled `provider`.
 *
 * Kinds: cron | dashboard | login | scanner | report | handover | other
 *
 * Cost: 1 KV write per tracked call (+1 KV read when the counter must be
 * accumulated). Independent of D1 availability.
 */
export const METRICS_PREFIX = 'metrics:d1:row_count:';
export const METRICS_KIND_PREFIX = 'metrics:d1:kind:';
export const METRICS_PROVIDER_PREFIX = 'metrics:d1:provider:';
export const ROW_LIMIT_WARNING = 4_500_000;
export const D1_KINDS = Object.freeze(['cron', 'dashboard', 'login', 'scanner', 'report', 'handover', 'other']);

// Free-tier write coalescing for the estimate counters (see incrKv).
const METRIC_WRITE_INTERVAL_MS = 60_000;
const _metricWriteState = new Map();
// KV persistence of these APPLICATION-SIDE ESTIMATES is opt-in (default OFF).
// The Cloudflare dashboard / Analytics API is the authoritative source for
// free-tier consumption; writing an estimate to KV on every tracked call was
// the largest consumer of the ~1,000/day KV write quota. Enable only if the
// in-app estimate display is explicitly wanted (setting metrics_kv_enabled=1).
let _metricsEnabledCache = { at: 0, val: false };
async function metricsKvEnabled(env) {
  const now = Date.now();
  if (now - _metricsEnabledCache.at < 60_000) return _metricsEnabledCache.val;
  let val = false;
  try {
    const row = await env.DB.prepare("SELECT setting_value FROM settings WHERE setting_key = 'metrics_kv_enabled'").first();
    val = String(row?.setting_value ?? '0') === '1';
  } catch { val = false; }
  _metricsEnabledCache = { at: now, val };
  return val;
}
/** Test hook: reset the in-memory coalescing + opt-in cache between tests. */
export function _resetMetricWriteState() { _metricWriteState.clear(); _metricsEnabledCache = { at: 0, val: false }; }

export function manilaDateKey() {
  const d = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Manila' }));
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** key (Manila-local date) for today's counter. */
export function metricKey(dateKey = manilaDateKey()) {
  return `${METRICS_PREFIX}${dateKey}`;
}
export function kindMetricKey(kind, dateKey = manilaDateKey()) {
  return `${METRICS_KIND_PREFIX}${dateKey}:${kind}`;
}
export function providerMetricKey(kind, dateKey = manilaDateKey()) {
  return `${METRICS_PROVIDER_PREFIX}${dateKey}:${kind}`;
}

async function incrKv(env, key, delta) {
  if (!Number.isFinite(delta) || delta <= 0) return null;
  // Free-tier guard: Workers KV allows only ~1,000 writes/day. These counters
  // are application-side ESTIMATES (the Cloudflare dashboard is authoritative),
  // so coalesce bursts instead of writing on every tracked call. Within a warm
  // isolate we accumulate deltas in memory and flush to KV at most once per
  // METRIC_WRITE_INTERVAL_MS per key. This keeps the estimate feature while
  // staying inside the free write quota. Best-effort: lost on isolate recycle.
  const now = Date.now();
  let entry = _metricWriteState.get(key);
  if (!entry) { entry = { lastWrite: 0, pending: 0 }; _metricWriteState.set(key, entry); }
  entry.pending += delta;
  if (now - entry.lastWrite < METRIC_WRITE_INTERVAL_MS) return null; // coalesced
  const current = Number((await env.APP_KV.get(key)) || '0');
  const next = current + entry.pending;
  await env.APP_KV.put(key, String(next), { expirationTtl: 60 * 60 * 24 * 35 });
  entry.lastWrite = now;
  entry.pending = 0;
  return next;
}

/**
 * Record application-estimated rows for a kind. Also accumulates the total
 * (backwards-compatible `metrics:d1:row_count:<date>` counter).
 * Never throws; returns the new total or null when unavailable.
 */
export async function recordUsage(env, kind, rowsReadEst, rowsWrittenEst) {
  if (!env?.APP_KV) return null;
  if (!(await metricsKvEnabled(env))) return null;
  const k = D1_KINDS.includes(kind) ? kind : 'other';
  const rn = Number(rowsReadEst || 0);
  const wn = Number(rowsWrittenEst || 0);
  const delta = (Number.isFinite(rn) ? Math.max(0, rn) : 0) + (Number.isFinite(wn) ? Math.max(0, wn) : 0);
  if (!Number.isFinite(delta) || delta <= 0) return null;
  try {
    await incrKv(env, kindMetricKey(k), delta);
    return await incrKv(env, metricKey(), delta);
  } catch {
    return null;
  }
}

/**
 * Record provider-reported rows (from D1 statement meta), kept strictly
 * separate from the application estimates. Never throws.
 */
export async function recordProviderUsage(env, kind, rowsRead, rowsWritten) {
  if (!env?.APP_KV) return null;
  if (!(await metricsKvEnabled(env))) return null;
  const k = D1_KINDS.includes(kind) ? kind : 'other';
  const delta = (Number(rowsRead) || 0) + (Number(rowsWritten) || 0);
  if (!Number.isFinite(delta) || delta <= 0) return null;
  try {
    return await incrKv(env, providerMetricKey(k), delta);
  } catch {
    return null;
  }
}

/** Increment the total counter only (backwards compatibility). */
export async function incrMetric(env, rowsRead, rowsWritten) {
  if (!env?.APP_KV) return null;
  if (!(await metricsKvEnabled(env))) return null;
  const rn = Number(rowsRead || 0);
  const wn = Number(rowsWritten || 0);
  if (!Number.isFinite(rn) || !Number.isFinite(wn)) return null;
  const delta = Math.max(0, rn) + Math.max(0, wn);
  if (delta <= 0) return 0;
  const key = metricKey();
  try {
    return await incrKv(env, key, delta);
  } catch {
    return null;
  }
}

/** Snapshot current day counters (application estimates only). */
export async function readUsage(env) {
  if (!env?.APP_KV) return { today: 0, monthEstimate: 0, bound: false, source: 'application-estimate', byKind: null };
  const dateKey = manilaDateKey();
  try {
    const total = Number((await env.APP_KV.get(metricKey(dateKey))) || '0');
    const byKind = {};
    for (const k of D1_KINDS) {
      byKind[k] = Number((await env.APP_KV.get(kindMetricKey(k, dateKey))) || '0');
    }
    const providerByKind = {};
    for (const k of D1_KINDS) {
      providerByKind[k] = Number((await env.APP_KV.get(providerMetricKey(k, dateKey))) || '0');
    }
    const month = Number((await env.APP_KV.get(metricKey() + ':month')) || '0');
    return { today: total, monthEstimate: month, bound: true, source: 'application-estimate', byKind, providerByKind };
  } catch {
    return { today: 0, monthEstimate: 0, bound: false, source: 'application-estimate', byKind: null };
  }
}
