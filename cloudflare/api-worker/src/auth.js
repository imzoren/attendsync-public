/**
 * Authentication handlers: login, logout, session introspection.
 * Preserves the PHP/original behaviour: bcrypt verification of existing
 * password_hash values, uniform failure message (no user enumeration),
 * stateless signed session cookie, per-session CSRF token.
 */
import bcrypt from 'bcryptjs';
import {
  json, ok, fail, createSession, readSession, readSessionValue, sessionCookieHeader,
  sessionCookieName, sessionCookieNames, SESSION_COOKIE, SESSION_COOKIE_HOST, SESSION_TTL_SEC,
  requireAdmin, revokeUserSessions, requireSession, parseCookies,
} from './core.js';
import { recordUsage, manilaDateKey } from './metrics.js';

/**
 * Count D1/DB-availability failures on the login path (admin/operator
 * visibility). Best-effort; never affects the response.
 */
async function bumpLoginD1Error(env) {
  if (!env?.APP_KV) return;
  try {
    const key = `metrics:login:d1_errors:${manilaDateKey()}`;
    const n = Number((await env.APP_KV.get(key)) || '0') || 0;
    await env.APP_KV.put(key, String(n + 1), { expirationTtl: 60 * 60 * 24 * 35 });
  } catch { /* best-effort */ }
}

/**
 * Best-effort login throttling via KV, backed by a bounded in-isolate counter.
 *
 * Failure policy (security remediation Phase 2):
 *  - KV READ failure      -> the caller answers 503 + Retry-After (fail CLOSED,
 *    bounded and self-recovering) instead of granting unlimited attempts.
 *  - KV WRITE failure     -> the attempt is not counted durably; the in-isolate
 *    counter still bounds repeats and the caller stops after the local cap.
 *  - Concurrency          -> KV read-modify-write can lose updates, so the
 *    effective count is max(KV, in-isolate counter) - a lost KV update can
 *    never hand out unlimited attempts to one isolate.
 * The local map is per isolate (ephemeral by nature), so it is a mitigation,
 * not a durable store; it resets after the window.
 *
 * Policy: only *failed* attempts consume the budget, and any successful login
 * clears the counter. This is the standard brute-force model: a legitimate user
 * is never locked out by their own successful sign-ins, while password guessing
 * is still capped at `max` failures per `windowSec`.
 */
const LOCAL_ATTEMPT_CAP = 3;
const _localAttempts = new Map(); // bucket -> { count, resetAt }

function localAttemptState(bucket, windowSec) {
  const now = Date.now();
  const e = _localAttempts.get(bucket);
  if (!e || e.resetAt <= now) return { count: 0, resetAt: now + windowSec * 1000 };
  return e;
}

function localAttemptIncrement(bucket, windowSec) {
  const e = localAttemptState(bucket, windowSec);
  e.count += 1;
  _localAttempts.set(bucket, e);
  if (_localAttempts.size > 5000) {
    const now = Date.now();
    for (const [k, v] of _localAttempts) if (v.resetAt <= now) _localAttempts.delete(k);
  }
  return e.count;
}

async function failedAttempts(env, bucket) {
  // No KV binding at all is a deployment shape (e.g. unit fixtures). It is not
  // a storage *failure*: the bounded in-isolate counter still applies. A KV
  // error, by contrast, is reported as null so the caller fails closed.
  if (!env.APP_KV) return 0;
  try {
    return parseInt((await env.APP_KV.get(bucket)) || '0', 10) || 0;
  } catch (e) {
    console.error('[auth] failedAttempts KV read failed (failing closed):', (e && e.message) || e);
    return null;
  }
}

/** Returns true only when the failure was durably counted. */
async function recordFailure(env, bucket, windowSec) {
  if (!env.APP_KV) return false;
  try {
    const cur = parseInt((await env.APP_KV.get(bucket)) || '0', 10) || 0;
    await env.APP_KV.put(bucket, String(cur + 1), { expirationTtl: windowSec });
    return true;
  } catch (e) {
    // KV daily write limit exceeded or other transient error: never lock a
    // legitimate user out, but do not pretend the attempt was counted.
    console.error('[auth] recordFailure KV write failed:', (e && e.message) || e);
    return false;
  }
}

async function clearFailures(env, bucket) {
  if (!env.APP_KV) return;
  try { await env.APP_KV.delete(bucket); } catch { /* best effort */ }
}

// Stabilization 2026-12-15: bcrypt hash of the well-known TEST-SEED password
// (published in cloudflare/d1/seed.sql for disposable test DBs). In production
// mode (ENVIRONMENT=production) an account still carrying this hash can NEVER
// sign in: the owner must rotate it out-of-band first. The hash is already
// public in the test seed; no secret is added here.
const SEED_TEST_HASH = '$2y$10$mLStDshzdv61Zkhe8KpWaujkjKnSAkp3Qv2HEVCtt1f0n3mSzfttG';

export async function handleLogin(env, request) {
  let body;
  try { body = await request.json(); } catch { return fail('Invalid JSON body.'); }
  const username = String(body?.username || '').trim();
  const password = String(body?.password || '');
  if (!username || !password) return fail('Username and password are required.');

  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  // Production-sane defaults; LOGIN_RATE_MAX/WINDOW remain env-overridable for
  // operators, but are NOT set in the shipped wrangler.toml (fail-closed).
  const max = Math.max(1, parseInt(env.LOGIN_RATE_MAX || '15', 10) || 15);
  const windowSec = Math.max(30, parseInt(env.LOGIN_RATE_WINDOW || '300', 10) || 300);
/**
 * Login throttle via KV (see failure policy above), with an in-isolate bound.
 *
 * Bucket is `${ip}:${username}` (lowercased), NOT just `ip`. A shared/NAT
 * address (one school router, one kiosk) must not let one person's failed
 * password lock out every staff member behind the same egress IP. The cap is
 * still 15 failures per 5 minutes per account from this address.
 */
  const rlBucket = `rl:login:${ip}:${String(username).trim().toLowerCase() || '-'}`;
  const kvFails = await failedAttempts(env, rlBucket);
  if (kvFails === null) {
    // Storage unavailable: fail closed rather than allow unlimited guesses.
    // Bounded and self-recovering - the next attempt succeeds once KV returns.
    return json(
      { success: false, message: 'Sign-in is temporarily unavailable. Please try again shortly.' },
      503,
      { 'Retry-After': '60' }
    );
  }
  const localFails = localAttemptState(rlBucket, windowSec).count;
  if (Math.max(kvFails, localFails) >= max) {
    return json(
      { success: false, message: 'Too many failed login attempts. Try again later.' },
      429,
      { 'Retry-After': String(windowSec) }
    );
  }

  /**
   * Count one failed attempt. Returns a 429 response when the bounded local
   * counter is exhausted and the durable counter could not be written, else null.
   */
  const countFailure = async () => {
    const localCount = localAttemptIncrement(rlBucket, windowSec);
    const counted = await recordFailure(env, rlBucket, windowSec);
    // A "successful" KV write can still have lost a concurrent update. Read it
    // back; if the durable count is behind this isolate, apply the bounded local
    // cap instead of trusting the stale value.
    let stale = false;
    if (counted && env.APP_KV) {
      try {
        const durable = parseInt((await env.APP_KV.get(rlBucket)) || '0', 10) || 0;
        stale = durable < localCount;
      } catch { stale = true; }
    }
    if ((!counted || stale) && localCount >= LOCAL_ATTEMPT_CAP) {
      return json(
        { success: false, message: 'Too many failed login attempts. Try again later.' },
        429,
        { 'Retry-After': String(windowSec) }
      );
    }
    return null;
  };

  let user = null;
  try {
    user = await env.DB.prepare(
      'SELECT id, username, first_name, last_name, password, role, grade, section FROM users WHERE username = ?'
    ).bind(username).first();
  } catch (e) {
    // D1/DB failure (quota, connectivity, transient). Do not expose internals;
    // return a safe, retryable error instead of an unhandled 500.
    console.error('[auth] user lookup failed:', (e && e.message) || e);
    await bumpLoginD1Error(env);
    return fail('Unable to sign in right now. Please try again.', 503);
  }

  // Uniform failure message (no user enumeration); failures consume the budget.
  const invalid = fail('Invalid username or password.', 401);
  if (!user || !user.password) { const limited = await countFailure(); try { await recordUsage(env, 'login', 1, 0); } catch { /* metrics best-effort */ } return limited || invalid; }

  // bcryptjs throws on a null/undefined/non-string hash (e.g. a migrated row
  // without a password). Treat that as an ordinary credential failure instead of
  // letting it escape as an unhandled 500 "Internal server error." (matches
  // PHP password_verify(), which simply returns false).
  let okPw = false;
  try {
    okPw = await bcrypt.compare(password, String(user.password));
  } catch (e) {
    console.error('[auth] bcrypt.compare threw (treated as invalid):', (e && e.message) || e);
    okPw = false;
  }
  if (!okPw) { const limited = await countFailure(); try { await recordUsage(env, 'login', 1, 0); } catch { /* metrics best-effort */ } return limited || invalid; }

  // Production-mode guard: accounts still on the published test-seed hash
  // are refused even with the correct password (uniform 401; logged server-side).
  if (env.ENVIRONMENT === 'production' && String(user.password) === SEED_TEST_HASH) {
    console.error('[auth] refused production login: account still uses the published test-seed password (rotation required):', username);
    const limited = await countFailure();
    return limited || invalid;
  }

  // Successful sign-in clears the durable and in-isolate counters.
  _localAttempts.delete(rlBucket);
  await clearFailures(env, rlBucket);
  const { cookie, payload } = await createSession(env, user);
  // Non-critical: a failed write here must NOT block a successful login (mirrors
  // the PHP backend, which wraps last_login in try/catch). Previously an
  // unguarded D1 write failure surfaced as an unhandled 500. The write is also
  // skipped when the user signed in within the last 10 minutes (log-in bursts
  // from the same staff member don't spend the write budget).
  try {
    await env.DB.prepare(
      `UPDATE users SET last_login = CURRENT_TIMESTAMP, last_seen_at = CURRENT_TIMESTAMP
        WHERE id = ? AND (last_login IS NULL OR last_login < datetime('now', '-10 minutes'))`
    ).bind(user.id).run();
  } catch (e) {
    console.error('[auth] last_login UPDATE failed (non-fatal):', (e && e.message) || e);
  }
  try { await recordUsage(env, 'login', 1, 1); } catch { /* metrics best-effort */ }

  const url = new URL(request.url);
  const res = json(
    {
      success: true,
      data: {
        user: {
          id: user.id, username: user.username, first_name: user.first_name, last_name: user.last_name,
          role: user.role, grade: user.grade, section: user.section,
        },
        csrf_token: payload.csrf,
      },
    },
    200
  );
  // Issue the hardened __Host- cookie on HTTPS and expire any legacy cookie so
  // two valid sessions can never coexist; on HTTP (local tests) use the legacy
  // name because __Host- requires Secure.
  const active = sessionCookieName(url);
  for (const name of sessionCookieNames(url)) {
    res.headers.append('Set-Cookie', name === active
      ? sessionCookieHeader(cookie, url, SESSION_TTL_SEC, name)
      : sessionCookieHeader('', url, 0, name));
  }
  return res;
}

export async function handlePresenceHeartbeat(env, request) {
  const a = await requireSession(env, request);
  if (a.error) return a.error;
  const s = a.session;
  // Only update the authenticated user's own presence; never trust a user id
  // from the request body. Throttle DB writes server-side to once per 15s.
  try {
    const user = await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(s.uid).first();
    if (!user) return fail('Unauthorized.', 401);
    await env.DB.prepare(
      `UPDATE users SET last_seen_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND (last_seen_at IS NULL OR datetime(last_seen_at) <= datetime('now', '-15 seconds'))`
    ).bind(s.uid).run();
    const row = await env.DB.prepare('SELECT last_seen_at FROM users WHERE id = ?').bind(s.uid).first();
    return ok({ online: true, last_seen_at: row?.last_seen_at ?? null });
  } catch (e) {
    console.error('[auth] presence heartbeat failed:', (e && e.message) || e);
    return fail('Unable to update presence.', 503);
  }
}

export async function handleLogout(env, request) {
  const url = new URL(request.url);
  const cookies = parseCookies(request.headers.get('Cookie'));
  // Both cookie names can be present during the __Host- transition. Revoke
  // EVERY distinct valid session, not just the one readSession would pick,
  // otherwise the second cookie would survive logout.
  const raws = [...new Set([cookies[SESSION_COOKIE_HOST], cookies[SESSION_COOKIE]].filter(Boolean))];
  const revokedUids = new Set();
  for (const raw of raws) {
    try {
      const s = await readSessionValue(env, raw);
      if (!s) continue;
      await revokeUserSessions(env, s);
      if (s.uid) revokedUids.add(s.uid);
    } catch (e) {
      console.error('[auth] logout revocation failed for one cookie:', (e && e.message) || e);
    }
  }
  // Stop presence immediately; heartbeats also stop after logout.
  for (const uid of revokedUids) {
    try { await env.DB.prepare('UPDATE users SET last_seen_at = NULL WHERE id = ?').bind(uid).run(); } catch { /* best-effort */ }
  }
  const res = json({ success: true }, 200, {
    // Ask the browser to drop cached responses for this origin. "cache" does
    // not clear storage or cookies; the session cookies are expired below.
    'Clear-Site-Data': '"cache"',
  });
  // Clear every name with attributes matching how it was set (Secure on HTTPS,
  // Path=/, no Domain). __Host- is only used on HTTPS.
  for (const name of sessionCookieNames(url)) {
    res.headers.append('Set-Cookie', sessionCookieHeader('', url, 0, name));
  }
  return res;
}

export async function handleSessionMe(env, request) {
  const s = await readSession(env, request);
  if (!s) return fail('Unauthorized.', 401);
  let user = null;
  try {
    user = await env.DB.prepare(
      'SELECT id, username, first_name, middle_name, last_name, suffix, role, grade, section FROM users WHERE id = ?'
    ).bind(s.uid).first();
  } catch (e) {
    // D1 unavailable/quota: fail closed with a service-unavailable error.
    // The session cookie itself is never invalidated by a D1 outage (HMAC-verified).
    console.error('[auth] session-me lookup failed:', (e && e.message) || e);
    await bumpLoginD1Error(env);
    return fail('Service temporarily unavailable. Please try again.', 503);
  }
  if (!user) return fail('Unauthorized.', 401);
  return ok({ user, csrf_token: s.csrf });
}

export { requireAdmin };
