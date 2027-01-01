/**
 * AttendSync — Cloudflare API Worker (entrypoint)
 * =====================================================================
 * Cloudflare-native implementation of the AttendSync backend, backed by D1.
 *   - /api/*          → JSON API (src/router.js)
 *   - everything else → static SPA assets via the ASSETS binding
 *   - scheduled()     → attendance automation (src/handlers/integrations.js)
 *
 * SECURITY MODEL (Cloudflare-compatible replacement for PHP sessions):
 *   - Session = stateless HMAC-SHA256-signed, HttpOnly, SameSite=Lax cookie.
 *   - CSRF = per-session random token echoed via X-CSRF-Token on mutations.
 *   - Passwords = bcryptjs, verifying existing PHP password_hash values.
 *   - RBAC = Administrator / Teacher / Guard; Teacher is class-scoped,
 *     fail-closed.
 *   - All SQL uses prepared statements (D1 .bind()).
 *
 * Endpoints that are deliberately not implemented return 501 — never a fake
 * success. See audit-output/PRODUCTION_DEPLOYMENT_REPORT.md for the full
 * endpoint migration matrix.
 */
import { handleApi } from './src/router.js';
// exported for unit tests (stable surface preserved from the previous build)
export {
  manilaNow, hhmmToMinutes, timingSafeEqual, parseCookies, validateStudentInput,
  createSession, readSession, convertBirthdate, validateSchoolIdFormat, validateNameFormat,
  normalizePhoneNumber, isValidPhone, normalizeEnrollmentType, csvCell, toCsv,
  addDays, isoDow, isValidDate, parseDate, fmtDate, revokeUserSessions,
} from './src/core.js';
import { runAutomation, telegramPollBridge } from './src/handlers/integrations.js';
import { withAutomationLease } from './src/automation-lock.js';
import { handleLegacy } from './src/legacy.js';

/**
 * Baseline security headers.
 *
 * The legacy Apache deployment set only `Cache-Control` (see the root
 * .htaccess). CSP/HSTS/Permissions-Policy were added 2026-12-15
 * (stabilization) in a frontend-compatible form — see CSP below.
 * `X-Frame-Options: SAMEORIGIN` still allows the app's own same-origin framing.
 */
// Content-Security-Policy COMPATIBLE with the shipped frontend (inline
// handlers/scripts + jsDelivr Bootstrap + Google Fonts + camera scanning).
// 'unsafe-inline' is currently required by inline onclick handlers and bare
// <script> blocks; the policy still blocks object/plugin content, base-tag
// hijacking, foreign framing, and arbitrary connect-src exfiltration, and
// pins scripts/styles/fonts to self + the two CDNs actually used.
// Tighten 'unsafe-inline' away only when inline handlers are migrated
// (tracked in the stabilization report). QR images are same-origin
// (/api/qr, serve_qr.php) — no third-party QR service is allowed (privacy).
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
  "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com",
  "font-src 'self' https://cdn.jsdelivr.net https://fonts.gstatic.com data:",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');
const PERMISSIONS_POLICY = 'camera=(self), microphone=(), geolocation=(), payment=(), interest-cohort=()';

function harden(res, request) {
  try {
    const out = new Response(res.body, res);
    out.headers.set('X-Content-Type-Options', 'nosniff');
    out.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    out.headers.set('X-Frame-Options', 'SAMEORIGIN');
    out.headers.set('Content-Security-Policy', CSP);
    out.headers.set('Permissions-Policy', PERMISSIONS_POLICY);
    // HSTS only over HTTPS (workers.dev/production). No includeSubDomains:
    // on the *.workers.dev public suffix that directive is ignored anyway;
    // revisit when a custom domain is attached.
    let isHttps = false;
    try { isHttps = request && new URL(request.url).protocol === 'https:'; } catch { /* ignore */ }
    if (isHttps) out.headers.set('Strict-Transport-Security', 'max-age=31536000');
    // Authenticated HTML and every API/legacy response must never be stored by
    // the browser or a shared cache: otherwise a Back/Forward restore or a
    // shared proxy could show a logged-out dashboard. Static JS/CSS/images stay
    // cacheable; only documents and data responses are marked no-store.
    let isApi = false;
    try {
      const p = new URL(request.url).pathname;
      isApi = p.startsWith('/api/') || p.startsWith('/backend/');
    } catch { /* ignore */ }
    const contentType = out.headers.get('Content-Type') || '';
    if (isApi || /text\/html/i.test(contentType)) {
      out.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      out.headers.set('Pragma', 'no-cache');
      out.headers.set('Expires', '0');
    }
    return out;
  } catch {
    return res;
  }
}

export default {
  async fetch(request, env) {
    return harden(await route(request, env), request);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(automationTick(event, env));
  },
};

// D1 quota / availability failures must not surface as generic HTTP 500s.
// The client shows a safe, actionable message and the operator can see the
// real reason in the Worker logs. No SQL, credentials, or student data leaks.
//
// IMPORTANT: Cloudflare D1 wraps EVERY failure as `D1_ERROR: <underlying>`.
// A bare `D1_ERROR` token therefore says nothing about *why* a statement
// failed. Only genuine transient conditions — quota / daily limit, capacity,
// locking / busy, too many requests/queries, transport — are "temporarily
// unavailable". SQL or data errors in OUR OWN statement (no such table or
// column, syntax error, constraint violation, datatype mismatch, wrong
// parameter-binding count, SQLITE_ERROR, ...) are application bugs, not an
// outage; reporting them as "the database is temporarily unavailable" yields a
// persistent, misleading toast. Those surface as 500 and are logged. See
// audit-output/dashboard-503-root-cause-20261117.md and
// audit-output/phase-9-unified-guardian-notification-fix.md.
const DB_UNAVAILABLE_RE = /\b7500\b|SQLITE_BUSY|SQLITE_LOCKED|database is (locked|busy)|daily.*(limit|quota)|(limit|quota).*exceeded|too many (requests|queries)/i;

// Concrete SQL / data / programmer errors (often wrapped inside D1_ERROR or
// thrown directly by SQLite). These are NOT transient availability problems.
const SQL_DATA_ERROR_RE = /no such (table|column|index|view|rowid)|syntax error|near\s+.+:\s*syntax|(unique|not null|check|foreign key|primary key|exclusion)\s+constraint|datatype mismatch|malformed|ambiguous column|no (such )?(parameter|column name)|wrong number of (parameter bindings|bindings|parameters)|too many (terms|columns|bindings)|\bSQLITE_(ERROR|CONSTRAINT|SCHEMA|MISMATCH|CORRUPT|RANGE|FORMAT)\b/i;

export function isDbUnavailable(err) {
  const msg = String((err && err.message) || err || '');
  if (!msg) return false;
  // A concrete SQL/data error inside a D1_ERROR wrapper is an app bug, not an outage.
  if (SQL_DATA_ERROR_RE.test(msg)) return false;
  return DB_UNAVAILABLE_RE.test(msg);
}
function dbUnavailable() {
  return new Response(JSON.stringify({
    success: false,
    message: 'The database is temporarily unavailable. Please try again in a few minutes.',
    code: 'DB_TEMPORARILY_UNAVAILABLE',
  }), {
    status: 503,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Retry-After': '300' },
  });
}

async function route(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env);
      } catch (err) {
        console.error('[api] unhandled error:', (err && err.stack) || (err && err.message) || err);
        if (isDbUnavailable(err)) return dbUnavailable();
        return new Response(JSON.stringify({ success: false, message: 'An unexpected error occurred. Please try again.' }), {
          status: 500, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        });
      }
    }
    // Legacy PHP compatibility surface: the shipped frontend calls
    // backend/<file>.php?action=... — served by src/legacy.js.
    if (url.pathname.startsWith('/backend/')) {
      try {
        const res = await handleLegacy(request, env);
        if (res) return res;
        // Unknown /backend/* endpoint: never fall through to the SPA (which
        // would answer 200 with index.html and hide the mistake).
        return new Response(JSON.stringify({ success: false, message: 'Not found.' }), {
          status: 404, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        });
      } catch (err) {
        console.error('[legacy] unhandled error:', (err && err.stack) || (err && err.message) || err);
        if (isDbUnavailable(err)) return dbUnavailable();
        return new Response(JSON.stringify({ success: false, message: 'An unexpected error occurred. Please try again.' }), {
          status: 500, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        });
      }
    }
    // static assets (SPA) — everything not under /api/
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response('Not found', { status: 404 });
}

async function automationTick(event, env) {
  const stamp = new Date().toISOString();
  try {
    // Heartbeat fires so invocation is observable even if the job fails.
    // Written TIME-BASED (every 5th minute) rather than via a counter read,
    // because the counter could never persist (it was only written on exact
    // multiples of 5 starting from a non-existent key). Manila and UTC share
    // the same wall-clock minute. TTL 86400 keeps the value fresh but not
    // immortal. ~288 writes/day stays well within the KV free tier.
    if (env.APP_KV) {
      try {
        const minute = new Date(stamp).getMinutes();
        if (minute % 5 === 0) {
          await env.APP_KV.put('cron:heartbeat', JSON.stringify({ at: stamp, cron: event?.cron || null }), { expirationTtl: 86400 });
        }
      } catch (e) {
        console.error('[scheduler] heartbeat KV write failed (non-fatal):', (e && e.message) || e);
      }
    }
    // Concurrency guard (critical-findings remediation Phase 1): a cross-
    // isolate D1 lease serializes ticks. The previous assumption ("ticks are
    // ~100ms, overlap extremely unlikely") is false at scale — a 5,000-student
    // tick measured 84.9s locally vs the 60s cron interval. If the lease is
    // held we skip this firing entirely (the next minute retries; work is
    // window-gated and idempotent). See src/automation-lock.js.
    const leased = await withAutomationLease(env, async () => {
      const r = await runAutomation(env, {});
      // Best-effort drain of the Telegram bridge (no-op if BRIDGE_SECRET missing).
      if (env.BRIDGE_SECRET) {
        try {
          const poll = await telegramPollBridge(env);
          console.log('[scheduler] telegram poll', JSON.stringify(poll));
        } catch (e) {
          console.error('[scheduler] telegram poll failed (non-fatal):', (e && e.message) || e);
        }
      }
      return r;
    });
    if (!leased.acquired) {
      console.log('[scheduler] skipped: automation lease held by another tick');
      return;
    }
    const result = leased.result;
    console.log('[scheduler] automation result', JSON.stringify(result));
    // Persist last_run when something meaningful changed, and otherwise at
    // least every 5th minute so the admin monitoring view always shows a
    // fresh ≤5-minute-old snapshot. ~288 writes/day worst case.
    const changed = (result.marked_absent || 0) > 0 || (result.half_day || 0) > 0
      || (result.notifications?.sent || 0) > 0 || (result.notifications?.failed || 0) > 0;
    const minute = new Date(stamp).getMinutes();
    if (env.APP_KV && (changed || minute % 5 === 0)) {
      try {
        await env.APP_KV.put('cron:last_run', JSON.stringify({ cron: event?.cron, at: new Date().toISOString(), result }), { expirationTtl: 86400 });
      } catch (e) {
        console.error('[scheduler] last_run KV write failed (non-fatal):', (e && e.message) || e);
      }
    }
    // Surface partial failures honestly: runAutomation captures per-session
    // statement errors in `result.errors` instead of throwing. Record the
    // first failing session so the admin monitoring view can show it.
    if (env.APP_KV && result && (result.errors || 0) > 0) {
      try {
        const failing = Object.entries(result.sessions || {}).filter(([, v]) => v && v.error).map(([k, v]) => ({ session: k, error: v.error }));
        await env.APP_KV.put('cron:last_error', JSON.stringify({ at: new Date().toISOString(), date: result.date, errors: result.errors, failing_sessions: failing }), { expirationTtl: 86400 });
      } catch (e) {
        console.error('[scheduler] last_error KV write failed (non-fatal):', (e && e.message) || e);
      }
    }
  } catch (e) {
    console.error('[scheduler]', (e && e.stack) || (e && e.message));
    if (env.APP_KV) { try { await env.APP_KV.put('cron:last_error', String((e && e.message) || e), { expirationTtl: 86400 }); } catch {} }
  } finally {
    // Lock is no longer written by the cron path (see above), so no delete needed.
  }
}
