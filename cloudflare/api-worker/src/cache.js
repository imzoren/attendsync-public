/**
 * Short-lived, versioned dashboard/read cache on top of KV.
 *
 * Correctness model (never serve stale attendance):
 *   - Every attendance write path bumps `attendance:ver` (monotonic counter).
 *   - Cache keys embed the version: `dash:<kind>:v<ver>:…`.
 *   - A write makes all previously cached entries unreachable by key.
 *   - Entries also carry a 60 s TTL as a backstop for KV read-after-write
 *     lag and for the (rare) missed bump site.
 *
 * Scope & safety:
 *   - Read-only aggregates only (dashboard counts, chart series, daily matrix).
 *   - NEVER caches passwords, tokens, sessions, or authorization decisions.
 *   - All helpers fail soft: on any KV error the caller simply recomputes.
 *   - Authoritative freshness is always one bump away; staleness is bounded
 *     by the TTL even if a bump site is missed.
 */
export const ATTENDANCE_VER_KEY = 'attendance:ver';
const DASH_TTL_SEC = 60;

/** Current attendance version (string). '0' when unknown/absent. */
export async function attendanceVersion(env) {
  if (!env?.APP_KV) return '0';
  try {
    return String((await env.APP_KV.get(ATTENDANCE_VER_KEY)) || '0');
  } catch {
    return '0';
  }
}

/**
 * Bump the attendance version after any attendance write. Best-effort and
 * never throws — a missed bump is bounded by the 60 s TTL.
 */
export async function bumpAttendanceVersion(env) {
  if (!env?.APP_KV) return;
  try {
    const cur = parseInt((await env.APP_KV.get(ATTENDANCE_VER_KEY)) || '0', 10) || 0;
    await env.APP_KV.put(ATTENDANCE_VER_KEY, String(cur + 1), { expirationTtl: 60 * 60 * 24 * 90 });
  } catch {
    // Best effort: TTL still bounds staleness.
  }
}

/** Read a JSON cache entry. Returns null on miss/error. */
export async function dashCacheGet(env, key) {
  if (!env?.APP_KV) return null;
  try {
    const raw = await env.APP_KV.get(key);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Write a JSON cache entry (60 s TTL). Best-effort, never throws. */
export async function dashCacheSet(env, key, value) {
  if (!env?.APP_KV) return;
  try {
    await env.APP_KV.put(key, JSON.stringify(value), { expirationTtl: DASH_TTL_SEC });
  } catch {
    // Best effort: dashboard simply recomputes on next poll.
  }
}

/** Build a versioned dashboard cache key. */
export function dashCacheKey(ver, kind, parts) {
  const scope = (parts || []).map((p) => (p == null ? '' : String(p))).join('|');
  return `dash:${kind}:v${ver}:${scope}`;
}

/**
 * Cached wrapper for read-only aggregates.
 *   const result = await cachedRead(env, 'daily', [date, grade, section], () => compute());
 * The factory runs only on a version-keyed miss.
 */
// =====================================================================
// Automation marker versioning (session-finalized sweep idempotency).
//
// The absence sweep's KV marker used to be `absence:done:<date>:<session>` —
// write-once per day. Any roster or schedule change after that day's sweep
// (delete/re-register, late registration, cutoff extension) was invisible to
// later clock ticks, which kept returning `already_processed` (2026-12-16
// incident). The marker key now embeds two monotonic D1 counters:
//
//   absence:done:<date>:<session>:r<rosterVersion>c<configVersion>
//
// Writers bump the counters atomically (single-statement increment in the
// settings table, read fresh by every tick via cronGateRead). A mutation
// after a sweep changes the key the next tick looks up, so the sweep re-runs
// exactly when it must; the INSERT...SELECT NOT EXISTS + UNIQUE constraint
// keep re-runs duplicate-free, and the notification ledger claim keeps
// guardian sends exactly-once. Legacy unversioned keys are simply ignored
// (first tick after deploy re-sweeps once, inserts nothing new, then writes
// the versioned marker). Rollback to the pre-versioning build resumes
// reading the legacy keys if still within their 2-day TTL.
// =====================================================================
export const AUTOMATION_ROSTER_VERSION_KEY = 'automation_roster_version';
export const AUTOMATION_CONFIG_VERSION_KEY = 'automation_config_version';

// Settings keys whose change must re-open a session sweep. Deliberately
// narrow: branding, Telegram templates, time-out and late-threshold edits do
// not affect Absent-sweep eligibility/cutoffs and must not invalidate markers.
const AUTOMATION_CONFIG_KEYS = new Set([
  'absence_automation_enabled',
  'enable_afternoon',
  'school_calendar_status',
  'time_in_start',
  'time_in_end',
  'afternoon_time_in_start',
  'afternoon_time_in_end',
]);

/** True when a settings key is automation-relevant for marker versioning. */
export function isAutomationConfigKey(key) {
  return AUTOMATION_CONFIG_KEYS.has(String(key || ''));
}

/** Versioned absence-sweep marker key for a date+session. */
export function absenceMarkerKey(date, session, rosterVer, configVer) {
  return `absence:done:${date}:${session}:r${rosterVer ?? '0'}c${configVer ?? '0'}`;
}

const bumpVersionStmt = (env, key) => env.DB.prepare(
  `INSERT INTO settings (setting_key, setting_value, setting_group) VALUES (?, '1', 'general')
   ON CONFLICT(setting_key) DO UPDATE SET setting_value = CAST(setting_value AS INTEGER) + 1, updated_at = CURRENT_TIMESTAMP`
).bind(key);

/**
 * Atomically increment the roster and/or config version counter(s).
 * Single-statement CAST+1 increments are serialized by D1, so concurrent
 * bumps cannot lose an update. Best-effort (never throws to the caller):
 * a failed bump is logged and merely delays reprocessing to the marker TTL,
 * mirroring bumpAttendanceVersion's contract.
 */
export async function bumpAutomationVersions(env, { roster = false, config = false } = {}) {
  if (!env?.DB || (!roster && !config)) return;
  try {
    const stmts = [];
    if (roster) stmts.push(bumpVersionStmt(env, AUTOMATION_ROSTER_VERSION_KEY));
    if (config) stmts.push(bumpVersionStmt(env, AUTOMATION_CONFIG_VERSION_KEY));
    await env.DB.batch(stmts);
  } catch (e) {
    console.error('[automation-version] bump failed (marker may go stale until TTL):', (e && e.message) || e);
  }
}

export async function cachedRead(env, kind, parts, compute) {
  const ver = await attendanceVersion(env);
  const key = dashCacheKey(ver, kind, parts);
  const hit = await dashCacheGet(env, key);
  if (hit) return hit;
  const fresh = await compute();
  await dashCacheSet(env, key, fresh);
  return fresh;
}
