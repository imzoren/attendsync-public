/**
 * AttendSync Cloudflare Worker — shared core.
 * HTTP helpers, crypto/session/auth, time, DB, validation, audit.
 */
export const enc = new TextEncoder();
export const dec = new TextDecoder();

export const SESSION_COOKIE = 'as_session'; // legacy name (kept readable during transition)
export const SESSION_COOKIE_HOST = '__Host-as_session'; // Secure + Path=/ + no Domain
export const SESSION_TTL_SEC = 60 * 60 * 8; // 8h
export const TZ = 'Asia/Manila';

/**
 * Cookie names to use for this origin, active name first.
 * `__Host-` is only meaningful over HTTPS (it REQUIRES Secure, Path=/ and no
 * Domain); on plain-HTTP local development the legacy name is used so the
 * suite remains testable without disabling any production control.
 */
export function sessionCookieNames(url) {
  return url && url.protocol === 'https:'
    ? [SESSION_COOKIE_HOST, SESSION_COOKIE]
    : [SESSION_COOKIE];
}
export function sessionCookieName(url) { return sessionCookieNames(url)[0]; }

// =====================================================================
// HTTP
// =====================================================================
const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
export function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...extra } });
}
export function ok(data = null) { return json({ success: true, data }); }
export function fail(message, status = 400, extra = {}) {
  return json({ success: false, message, ...extra }, status);
}
export function contentType(name) { return { 'Content-Type': name, 'Cache-Control': 'no-store' }; }

// =====================================================================
// crypto / encoding
// =====================================================================
export function b64url(bytes) {
  const b = new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function b64urlDecode(str) {
  const pad = str.length % 4 ? '='.repeat(4 - (str.length % 4)) : '';
  return atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad);
}
export function randomToken(bytes = 24) {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return b64url(b);
}
export function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = enc.encode(a), bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let r = 0;
  for (let i = 0; i < ab.length; i++) r |= ab[i] ^ bb[i];
  return r === 0;
}
export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

// =====================================================================
// session
// =====================================================================
async function hmacKey(secret, usage) {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, usage);
}
export async function sign(value, secret) {
  // Fail closed: an empty/whitespace secret would silently become a known
  // empty HMAC key, letting anyone forge sessions. Refuse to sign instead.
  if (typeof secret !== 'string' || !secret.trim()) throw new Error('Signing secret is not configured.');
  const key = await hmacKey(secret, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(value)));
}
export async function createSession(env, user) {
  // Fail closed in every environment: never mint sessions with a missing
  // SESSION_SECRET (see sign()). Login surfaces this as a generic 500 and
  // logs it; unauthenticated requests are rejected by readSession below.
  if (typeof env?.SESSION_SECRET !== 'string' || !env.SESSION_SECRET.trim()) {
    throw new Error('SESSION_SECRET is not configured; refusing to create session.');
  }
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    uid: user.id, role: user.role, grade: user.grade ?? null, section: user.section ?? null,
    csrf: randomToken(18),
    // Millisecond issue time: revocation compares against a millisecond marker,
    // so a new login in the same second after logout is not falsely revoked.
    iat: Date.now(), jti: randomToken(12),
    exp: now + SESSION_TTL_SEC,
  };
  const body = b64url(enc.encode(JSON.stringify(payload)));
  const sig = await sign(body, env.SESSION_SECRET);
  return { cookie: `${body}.${sig}`, payload };
}

// Logout revocation: a durable D1 marker for the exact session (`jti`).
// Revoking only the current session means signing out on one device does not
// sign the user out everywhere. A user-wide epoch marker is still honoured for
// deployments/operators that want "sign out all sessions". Legacy cookies
// minted before `jti` existed remain valid until their natural expiry.
//
// Zero-cost architecture: revocation is security state and must not depend on
// the scarce Workers KV write quota (~1k/day). Markers live in D1
// `session_revocations` (with an expiry, since D1 has no TTL); KV is read as a
// fallback for pre-migration markers. Reads fail OPEN so a storage error never
// locks users out (matches prior behaviour).
let _sessRevTableReady = null;
function sessRevTable(env) {
  if (!_sessRevTableReady) {
    _sessRevTableReady = env.DB.prepare(
      'CREATE TABLE IF NOT EXISTS session_revocations (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER NOT NULL)'
    ).run().catch((e) => { _sessRevTableReady = null; throw e; });
  }
  return _sessRevTableReady;
}
/**
 * Is this session revoked?
 * Returns true  -> revoked,
 *         false -> conclusively not revoked (D1 answered and no marker exists),
 *         null  -> validity could not be established (D1 failed and KV could
 *                  not prove a marker). readSession() treats null as invalid.
 *
 * D1 is authoritative. KV is only a fallback for pre-migration markers, so a
 * KV outage with a healthy D1 is not an authentication problem, while a D1
 * outage with no KV proof must never silently authenticate a session.
 */
async function sessionRevoked(env, payload) {
  if (!payload || !payload.uid) return false;
  const nowMs = Date.now();
  const iat = typeof payload.iat === 'number' ? payload.iat : 0;
  let dbError = false;
  try {
    await sessRevTable(env);
    if (payload.jti) {
      const row = await env.DB.prepare('SELECT expires_at FROM session_revocations WHERE key = ?').bind(`sess:revoked:${payload.uid}:${payload.jti}`).first();
      if (row && row.expires_at > nowMs) return true;
    }
    // User-wide epoch marker (revoke-all): applies to modern jti sessions too.
    // Legacy payloads have no iat; treating that as 0 makes a logout epoch
    // actually revoke them instead of leaving the old cookie usable.
    {
      const row = await env.DB.prepare('SELECT value, expires_at FROM session_revocations WHERE key = ?').bind(`sess:revoked:${payload.uid}`).first();
      if (row && row.expires_at > nowMs) {
        const epoch = parseInt(row.value, 10) || 0;
        if (epoch > 0 && iat <= epoch) {
          // Self password-change keeps the current session alive (keep-marker);
          // every other session issued at/before the epoch is revoked.
          if (payload.jti) {
            const keep = await env.DB.prepare('SELECT expires_at FROM session_revocations WHERE key = ?').bind(`sess:keep:${payload.uid}:${payload.jti}`).first();
            if (!(keep && keep.expires_at > nowMs)) return true;
          } else return true;
        }
      }
    }
  } catch { dbError = true; }
  if (env.APP_KV) {
    try {
      if (payload.jti) {
        if (await env.APP_KV.get(`sess:revoked:${payload.uid}:${payload.jti}`)) return true;
      }
      let epoch = 0;
      try {
        epoch = parseInt((await env.APP_KV.get(`sess:revoked:${payload.uid}`)) || '0', 10) || 0;
      } catch { epoch = 0; }
      if (epoch > 0 && iat <= epoch) return true;
      // KV answered and holds no marker: conclusive only if D1 also answered.
      return dbError ? null : false;
    } catch { return dbError ? null : false; }
  }
  return dbError ? null : false;
}

/** Revoke this session (or, for a legacy session without jti, the user's). */
export async function revokeUserSessions(env, session) {
  if (!session?.uid) return false;
  const nowMs = Date.now();
  const expires = nowMs + SESSION_TTL_SEC * 1000;
  try {
    await sessRevTable(env);
    const key = session.jti ? `sess:revoked:${session.uid}:${session.jti}` : `sess:revoked:${session.uid}`;
    const value = session.jti ? '1' : String(nowMs);
    await env.DB.prepare(
      'INSERT INTO session_revocations (key, value, expires_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, expires_at=excluded.expires_at'
    ).bind(key, value, expires).run();
    // Best-effort cleanup of expired revocations (D1 has no TTL). Cheap, infrequent (logout path only).
    try { await env.DB.prepare('DELETE FROM session_revocations WHERE expires_at <= ?').bind(nowMs).run(); } catch { /* best effort */ }
    return true;
  } catch (e) {
    console.error('[auth] session revocation D1 write failed (trying KV fallback):', (e && e.message) || e);
    // D1 is the primary store, but a failed revocation must not leave the old
    // cookie usable. Best-effort mirror into KV, which sessionRevoked() also
    // consults when D1 cannot prove validity.
    try {
      if (env.APP_KV) {
        const key = session.jti ? `sess:revoked:${session.uid}:${session.jti}` : `sess:revoked:${session.uid}`;
        await env.APP_KV.put(key, session.jti ? '1' : String(nowMs), { expirationTtl: SESSION_TTL_SEC });
      }
    } catch { /* both stores unavailable: cookie is still cleared in the response */ }
    return false;
  }
}

/** Revoke ALL sessions for a user (password change/reset, role change, delete).
 *  opts.keepJti: exempt one current session (self password-change flow). */
export async function revokeAllUserSessions(env, uid, opts = {}) {
  if (!uid) return false;
  const nowMs = Date.now();
  const expires = nowMs + SESSION_TTL_SEC * 1000;
  try {
    await sessRevTable(env);
    await env.DB.prepare(
      'INSERT INTO session_revocations (key, value, expires_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, expires_at=excluded.expires_at'
    ).bind(`sess:revoked:${uid}`, String(nowMs), expires).run();
    if (opts.keepJti) {
      await env.DB.prepare(
        'INSERT INTO session_revocations (key, value, expires_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, expires_at=excluded.expires_at'
      ).bind(`sess:keep:${uid}:${opts.keepJti}`, '1', expires).run();
    }
    return true;
  } catch (e) {
    console.error('[auth] revoke-all D1 write failed:', (e && e.message) || e);
    try {
      if (env.APP_KV) {
        await env.APP_KV.put(`sess:revoked:${uid}`, String(nowMs), { expirationTtl: SESSION_TTL_SEC });
        if (opts.keepJti) await env.APP_KV.put(`sess:keep:${uid}:${opts.keepJti}`, '1', { expirationTtl: SESSION_TTL_SEC });
      }
    } catch { /* both stores unavailable */ }
    return false;
  }
}

// =====================================================================
// Attendance QR tokens (stabilization 2026-12-15)
// Newly rendered student QRs carry "<student_id>.<22-char HMAC>".
// Scanners verify the signature when present. Legacy printed cards carry
// the bare sequential student_id and remain accepted DURING TRANSITION
// (env ATTENDANCE_QR_LEGACY='0' disables them after reprint). Manual/USB
// entry by authenticated staff uses the bare ID (legacy path) by design.
// =====================================================================
export async function signAttendanceQr(env, studentId) {
  const sig = await sign(`attendance-qr:${studentId}`, env.SESSION_SECRET);
  return `${studentId}.${sig.slice(0, 22)}`;
}
export async function parseAttendanceQr(env, code) {
  const raw = String(code || '').trim();
  const dot = raw.lastIndexOf('.');
  if (dot <= 0) return { studentId: raw, signed: false, valid: true, legacy: true };
  const idPart = raw.slice(0, dot);
  const sigPart = raw.slice(dot + 1);
  let expected = '';
  try { expected = (await sign(`attendance-qr:${idPart}`, env.SESSION_SECRET)).slice(0, 22); }
  catch { return { studentId: idPart, signed: true, valid: false, legacy: false }; }
  const valid = timingSafeEqual(sigPart, expected);
  return { studentId: idPart, signed: true, valid, legacy: false };
}

/** Validate one raw cookie value. Returns the session payload or null. */
export async function readSessionValue(env, raw) {
  if (!raw || raw.indexOf('.') < 0) return null;
  // Missing SESSION_SECRET => no session is valid (fail closed, never a
  // known empty-key forgery). sign() also throws; both layers refuse.
  if (typeof env?.SESSION_SECRET !== 'string' || !env.SESSION_SECRET.trim()) return null;
  const [body, sig] = raw.split('.');
  let expected;
  try { expected = await sign(body, env.SESSION_SECRET); } catch { return null; }
  if (!timingSafeEqual(sig, expected)) return null;
  let payload;
  try { payload = JSON.parse(b64urlDecode(body)); } catch { return null; }
  if (!payload || typeof payload.exp !== 'number' || payload.exp < Math.floor(Date.now() / 1000)) return null;
  // Only a server-issued identity for a real account shape is accepted.
  if (!Number.isInteger(payload.uid) || payload.uid <= 0) return null;
  if (!['Administrator', 'Teacher', 'Guard'].includes(String(payload.role || ''))) return null;
  // Fail closed: true = revoked, null = validity could not be established.
  if ((await sessionRevoked(env, payload)) !== false) return null;
  return payload;
}

export async function readSession(env, request) {
  const cookies = parseCookies(request.headers.get('Cookie'));
  // Prefer the hardened cookie; fall back to the legacy name so sessions
  // issued before the __Host- rollout keep working until they expire.
  return readSessionValue(env, cookies[SESSION_COOKIE_HOST] || cookies[SESSION_COOKIE]);
}

export function sessionCookieHeader(value, url, maxAge = SESSION_TTL_SEC, name = null) {
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  // Expires in the past as well as Max-Age=0: some older clients ignore Max-Age.
  const expires = maxAge <= 0 ? '; Expires=Thu, 01 Jan 1970 00:00:00 GMT' : '';
  const cookieName = name || sessionCookieName(url);
  return `${cookieName}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${expires}${secure}`;
}

// =====================================================================
// guards
// =====================================================================
const MUTATING = ['POST', 'PUT', 'PATCH', 'DELETE'];
export function isMutating(m) { return MUTATING.includes(m); }

export async function requireSession(env, request) {
  const s = await readSession(env, request);
  if (!s) return { error: fail('Unauthorized: please log in.', 401) };
  if (isMutating(request.method)) {
    const token = request.headers.get('X-CSRF-Token') || '';
    if (!timingSafeEqual(token, s.csrf || '')) return { error: fail('Invalid or missing CSRF token.', 403) };
  }
  return { session: s };
}
export function requireAdmin(session) {
  if (session.role !== 'Administrator') return fail('Forbidden: administrator access required.', 403);
  return null;
}
export function requireRole(session, roles) {
  if (!roles.includes(session.role)) return fail('Forbidden.', 403);
  return null;
}

/** Resolve grade/section scope for list/report queries. Teacher is fail-closed. */
export function scopedClass(session, url) {
  const grade = (url?.searchParams?.get('grade') || '').trim();
  const section = (url?.searchParams?.get('section') || '').trim();
  if (session.role === 'Teacher') {
    const tG = session.grade || '', tS = session.section || '';
    if (!tG || !tS) return { error: fail('Forbidden: missing teacher class assignment.', 403) };
    if ((grade && grade !== tG) || (section && section !== tS)) return { error: fail('Forbidden: class scope violation.', 403) };
    return { grade: tG, section: tS };
  }
  return { grade, section };
}

// =====================================================================
// time (Asia/Manila — no DST, but use Intl for correctness)
// =====================================================================
export function manilaNow(date = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(date).map((x) => [x.type, x.value]));
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    time: `${p.hour}:${p.minute}:${p.second}`,
    minutes: parseInt(p.hour, 10) * 60 + parseInt(p.minute, 10),
    hour: parseInt(p.hour, 10),
    minute: parseInt(p.minute, 10),
  };
}
export const manilaToday = () => manilaNow().date;
export function hhmmToMinutes(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
  if (!m) return null;
  const h = parseInt(m[1], 10), mi = parseInt(m[2], 10);
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}
/** Parse YYYY-MM-DD to a UTC Date (safe for pure date arithmetic). */
export function parseDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}
export function fmtDate(d) {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}
export function addDays(s, n) {
  const d = parseDate(s);
  if (!d) return null;
  d.setUTCDate(d.getUTCDate() + n);
  return fmtDate(d);
}
export function daysInMonth(year, month) { return new Date(Date.UTC(year, month, 0)).getUTCDate(); }
/** 1=Mon .. 7=Sun */
export function isoDow(s) {
  const d = parseDate(s);
  if (!d) return null;
  const g = d.getUTCDay();
  return g === 0 ? 7 : g;
}
export function isValidDate(s) {
  const d = parseDate(s);
  return !!d && fmtDate(d) === s;
}

// =====================================================================
// DB helpers
// =====================================================================
// Settings are read fresh on every call and are deliberately NOT cached in
// isolate memory. A settings save (class time windows, late threshold, risk
// thresholds, school branding) must take effect on the very next request,
// even when Cloudflare routes it to a different isolate. The D1 read is one
// small indexed scan (~40 rows), which is negligible next to the matrix /
// report queries. What IS cached per isolate is the school calendar (see
// attendance.js); a calendar edit only affects future attendance evaluation,
// never the response to an in-flight scan.
export async function settingsMap(db, like = null) {
  const sql = like
    ? `SELECT setting_key, setting_value FROM settings WHERE setting_key LIKE ?`
    : `SELECT setting_key, setting_value FROM settings`;
  const stmt = like ? db.prepare(sql).bind(like) : db.prepare(sql);
  const { results } = await stmt.all();
  const map = {};
  for (const r of results) map[r.setting_key] = r.setting_value;
  return map;
}

// Reserved no-op so write paths have a deliberate invalidation hook to call.
// The settings table MUST be read fresh on every call (see settings-cache.test.mjs).
// Kept as a no-op to avoid accidentally reintroducing isolate caching.
export function invalidateSettingsCache() {}

// Split an array into chunks small enough for D1's bound-parameter limit.
export function chunkArray(arr, size) {
  const out = [];
  const n = Math.max(1, size | 0);
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

// Cron gate reader: only the settings the automation orchestrator needs.
// Avoids reading the full settings table every 60 s. Settings are always
// read fresh — no caching — so admin changes are reflected immediately.
const CRON_GATE_KEYS = Object.freeze([
  'absence_automation_enabled', 'absence_notifications_enabled',
  'handover_reset_active',
  'time_in_start', 'time_in_end', 'late_threshold',
  'time_out_start', 'time_out_end', 'time_out_warning',
  'afternoon_time_in_start', 'afternoon_time_in_end', 'afternoon_late_threshold',
  'afternoon_time_out_start', 'afternoon_time_out_end', 'afternoon_time_out_warning',
  'morning_time_out_start', 'morning_time_out_end', 'morning_time_out_warning',
  'enable_afternoon',
  'school_calendar_status',
  'automation_roster_version', 'automation_config_version',
]);
export async function cronGateRead(db) {
  const ph = CRON_GATE_KEYS.map(() => '?').join(',');
  const rows = await db.prepare(
    `SELECT setting_key, setting_value FROM settings WHERE setting_key IN (${ph})`
  ).bind(...CRON_GATE_KEYS).all();
  const map = {};
  for (const r of rows.results || []) map[r.setting_key] = r.setting_value;
  return map;
}

// Narrow reader for the attendance aggregation hot path (dashboard, SF2,
// month summaries, scanner sweeps). Reads only the keys the attendance
// pipeline consumes — always fresh, never cached — so the full settings
// table is not dragged into every attendance read.
const ATTENDANCE_SETTINGS_KEYS = Object.freeze([
  // session windows (sessionWindows())
  'enable_afternoon',
  'time_in_start', 'time_in_end', 'late_threshold', 'time_out_start', 'time_out_end',
  'afternoon_time_in_start', 'afternoon_time_in_end', 'afternoon_late_threshold',
  'afternoon_time_out_start', 'afternoon_time_out_end',
  // unverified auto-mark exclusion
  'reports_exclude_unverified_automarks',
  // calendar verification gate (decides whether automation/dashboards may report the day)
  'school_calendar_status',
]);
export { ATTENDANCE_SETTINGS_KEYS };
export async function attendanceSettingsMap(db) {
  const ph = ATTENDANCE_SETTINGS_KEYS.map(() => '?').join(',');
  const rows = await db.prepare(
    `SELECT setting_key, setting_value FROM settings WHERE setting_key IN (${ph})`
  ).bind(...ATTENDANCE_SETTINGS_KEYS).all();
  const map = {};
  for (const r of rows.results || []) map[r.setting_key] = r.setting_value;
  return map;
}

/**
 * Short deterministic fingerprint of the attendance-relevant settings, read
 * FRESH on every call. Cache keys include this fragment so that ANY settings
 * change (time windows, afternoon toggle, phantom exclusion, calendar
 * verification status, school year, …) invalidates cached aggregates
 * immediately — including changes made directly in SQL, which bypass every
 * application write hook. Cost: one 13-row indexed read per request — the
 * same fresh read the dashboard performs anyway.
 */
export async function attendanceSettingsFragment(db, extraKeys = []) {
  const keys = [...ATTENDANCE_SETTINGS_KEYS, ...(extraKeys.length ? extraKeys : [])];
  const ph = keys.map(() => '?').join(',');
  const rows = await db.prepare(
    `SELECT setting_key, setting_value FROM settings WHERE setting_key IN (${ph})`
  ).bind(...keys).all();
  const map = {};
  for (const r of rows.results || []) map[r.setting_key] = r.setting_value;
  const safe = (v) => String(v ?? '').replace(/[^a-zA-Z0-9:.+-]/g, '');
  return keys.map((k) => `${k}=${safe(map[k])}`).join('&');
}
// Provider-side statement accounting: D1's statement meta carries Cloudflare's
// own rows_read / rows_written when the runtime reports them (production D1,
// and miniflare with a compatible meta). Accumulated per isolate since boot;
// the KV daily counters remain the day-level tracker. This is NOT a billing
// source — the account dashboard is — but when present it is the provider's
// own count, clearly separated from our application-side estimates.
const _providerMeter = { rowsRead: 0, rowsWritten: 0, statements: 0, metaStatements: 0 };
export function providerMeterPeek() { return { ..._providerMeter }; }
export function providerMeterReset() {
  _providerMeter.rowsRead = 0; _providerMeter.rowsWritten = 0;
  _providerMeter.statements = 0; _providerMeter.metaStatements = 0;
}
function _noteStatement(meta, isRun) {
  _providerMeter.statements++;
  if (!meta) return;
  let saw = false;
  const rr = Number(meta.rows_read);
  if (Number.isFinite(rr)) { _providerMeter.rowsRead += rr; saw = true; }
  const rw = Number(meta.rows_written);
  if (Number.isFinite(rw)) { _providerMeter.rowsWritten += rw; saw = true; }
  else if (isRun && Number.isFinite(Number(meta.changes))) { _providerMeter.rowsWritten += Number(meta.changes); saw = true; }
  if (saw) _providerMeter.metaStatements++;
}
export async function all(db, sql, ...binds) {
  const res = await db.prepare(sql).bind(...binds).all();
  _noteStatement(res?.meta, false);
  return res.results;
}
export async function one(db, sql, ...binds) {
  _providerMeter.statements++;
  return db.prepare(sql).bind(...binds).first();
}
export async function run(db, sql, ...binds) {
  const res = await db.prepare(sql).bind(...binds).run();
  _noteStatement(res?.meta, true);
  return res;
}
// Diagnostic helpers: same as above but also return the D1 `meta` object
// (rows_read, rows_written, duration, size_after) so callers can track
// database consumption without changing existing call sites.
export async function allWithMeta(db, sql, ...binds) {
  const res = await db.prepare(sql).bind(...binds).all();
  return { results: res.results ?? [], meta: res.meta ?? null };
}
export async function oneWithMeta(db, sql, ...binds) {
  const stmt = db.prepare(sql).bind(...binds);
  const first = await stmt.first();
  // D1 .first() does not expose meta; run a parallel .all() is wasteful, so
  // callers needing meta should prefer allWithMeta() for diagnostics.
  return { result: first, meta: null };
}
export async function runWithMeta(db, sql, ...binds) {
  const res = await db.prepare(sql).bind(...binds).run();
  return { result: res, meta: res?.meta ?? null };
}

// =====================================================================
// validation
// =====================================================================
export function validateSchoolIdFormat(value) {
  const v = String(value || '').trim();
  return /^[A-Z]{2,6}-\d{4}-\d{4,6}$/i.test(v) || /^\d+$/.test(v);
}
export function validateNameFormat(value) {
  return /^[a-zA-Z\s\-\.']+$/.test(String(value || '').trim());
}
export function normalizeEnrollmentType(value) {
  const v = String(value || '').toLowerCase().trim();
  return ['transfer', 'transfer in', 'transferred', 'transferred in', 'ti'].includes(v) ? 'transfer' : 'new';
}
export function convertBirthdate(v) {
  if (!v) return null;
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  let m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(s);
  if (m) {
    let [, mo, da, ye] = m; let y = +ye;
    if (ye.length === 2) y = y > new Date().getUTCFullYear() % 100 ? 1900 + y : 2000 + y;
    if (isValidDate(`${String(y).padStart(4, '0')}-${mo.padStart(2, '0')}-${da.padStart(2, '0')}`)) {
      return `${String(y).padStart(4, '0')}-${mo.padStart(2, '0')}-${da.padStart(2, '0')}`;
    }
  }
  m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(s);
  if (m) {
    const [, ye, mo, da] = m;
    const iso = `${ye}-${mo.padStart(2, '0')}-${da.padStart(2, '0')}`;
    if (isValidDate(iso)) return iso;
  }
  m = /^(\d{1,2})-(\d{1,2})-(\d{2,4})$/.exec(s);
  if (m) {
    let [, da, mo, ye] = m; let y = +ye;
    if (ye.length === 2) y = y > new Date().getUTCFullYear() % 100 ? 1900 + y : 2000 + y;
    const iso = `${String(y).padStart(4, '0')}-${mo.padStart(2, '0')}-${da.padStart(2, '0')}`;
    if (isValidDate(iso)) return iso;
  }
  return null;
}
export function normalizePhoneNumber(v) {
  let s = String(v || '').replace(/[\s\-()]/g, '');
  if (!s) return '';
  if (s.startsWith('+63')) s = '0' + s.slice(3);
  if (/^9\d{9}$/.test(s)) s = '0' + s;
  return s;
}
export function isValidPhone(v) {
  const cleaned = String(v || '').replace(/[\s\-()]/g, '');
  return /^\+?\d{10,13}$/.test(cleaned);
}

export function validateStudentInput(b, { partial = false, teacher = false } = {}) {
  const errs = [];
  const need = (k, label) => { if (!String((b || {})[k] ?? '').trim()) errs.push(`${label} is required.`); };
  need('school_id', 'School ID'); need('first_name', 'First name'); need('last_name', 'Last name');
  need('gender', 'Gender'); need('guardian_name', 'Guardian name'); need('guardian_contact', 'Guardian contact');
  if (!teacher) { need('grade', 'Grade'); need('section', 'Section'); }
  if (b?.school_id && !validateSchoolIdFormat(b.school_id)) errs.push('Invalid School ID format.');
  if (b?.gender && !['Male', 'Female', 'Other'].includes(String(b.gender))) errs.push('Invalid gender.');
  if (!teacher && b?.grade && !['7', '8', '9', '10', '11', '12'].includes(String(b.grade))) errs.push('Invalid grade.');
  for (const f of ['first_name', 'last_name', 'guardian_name']) {
    if (b?.[f] && !validateNameFormat(b[f])) errs.push(`${f.replace(/_/g, ' ')} contains invalid characters.`);
  }
  if (b?.guardian_contact && !isValidPhone(b.guardian_contact)) errs.push('Invalid phone number format.');
  return errs;
}

// =====================================================================
// audit
// =====================================================================
export async function writeAudit(db, { studentId = 0, attendanceId = null, userId = null, source = 'worker', date = null, session = null, status = null, result = null }) {
  try {
    await run(db,
      `INSERT INTO scan_audit (student_id, attendance_id, scanned_by_user_id, scanner_source, attendance_date, session, status, result)
       VALUES (?,?,?,?,?,?,?,?)`,
      studentId, attendanceId, userId, source, date, session, status, result);
  } catch (e) { console.error('[audit]', e?.message); }
}

// =====================================================================
// CSV (with spreadsheet-formula-injection protection)
// =====================================================================
export function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  // Prevent CSV/formula injection in Excel/Sheets
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}
export function toCsv(rows) {
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
