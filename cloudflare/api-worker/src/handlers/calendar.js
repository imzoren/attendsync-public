/**
 * School calendar management + verification (Administrator only).
 *
 * Nothing in this file invents the official calendar. It only:
 *   - shows the school the current verification state and today's authorization,
 *   - accepts an explicitly-submitted official calendar (CSV-derived JSON), and
 *   - verifies/unverifies the calendar with a mandatory operator note.
 *
 * Verification is the switch that arms automatic absence marking. Without it,
 * the scheduler fails closed and marks nobody.
 */
import { all, ok, fail, json, requireAdmin, isValidDate, manilaToday } from '../core.js';
import { calendarAuthorization, makeCalCache, invalidateSchoolCalendarCache } from '../attendance.js';
import { calendarVerification, markCalendarVerified, markCalendarUnverified, calendarSummary } from '../calendar-control.js';
import { readJson } from './academic.js';

const ALLOWED_DAY_TYPES = new Set(['school_day', 'makeup_class', 'weekend', 'holiday', 'suspended', 'no_classes']);
const MAX_IMPORT_ROWS = 400;
const MAX_NOTE = 300;

// =====================================================================
// GET /api/calendar/status
// Admin-facing truth: is attendance processing authorized today, why or why
// not, and how the calendar is currently classified.
// =====================================================================
export async function calendarStatus(env, session) {
  const denied = requireAdmin(session); if (denied) return denied;
  const today = manilaToday();
  const verification = await calendarVerification(env.DB);
  const todayAuth = await calendarAuthorization(env.DB, today, makeCalCache());
  const { counts, today: row } = await calendarSummary(env.DB, today);
  return ok({
    status: verification.status,
    verified: verification.verified,
    verified_at: verification.verified_at,
    verified_by: verification.verified_by,
    note: verification.note,
    reason: verification.reason,
    today: {
      date: today,
      day_type: row ? row.day_type : null,
      notes: row ? (row.notes ?? null) : null,
      authorized: todayAuth.allowed,
      authorization_reason: todayAuth.reason,
    },
    counts,
    absence_processing: {
      enabled: verification.verified && todayAuth.allowed,
      reason: !verification.verified
        ? verification.reason
        : (todayAuth.allowed ? 'calendar_verified_and_open' : todayAuth.reason),
    },
    pending_required_action: verification.verified ? null : 'import_or_verify_official_calendar',
  });
}

// =====================================================================
// POST /api/calendar/import
// Body: { rows: [{ date|calendar_date, day_type, notes? }, ...], verified?: boolean, note?: string }
// Upsert only — nothing is ever deleted implicitly. Requires Administrator.
// `verified: true` is a deliberate operator assertion that the submitted
// calendar is the school's official one; anything else keeps processing off.
// =====================================================================
export async function calendarImport(env, session, { request }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const b = await readJson(request);
  if (!b || typeof b !== 'object' || !Array.isArray(b.rows)) return fail('Body must be { rows: [...] }.');
  if (b.rows.length === 0) return fail('rows must not be empty.');
  if (b.rows.length > MAX_IMPORT_ROWS) return fail(`rows exceeds the ${MAX_IMPORT_ROWS}-row limit per import.`);

  // ---- validate everything before writing anything
  const seen = new Map();
  for (const [i, raw] of b.rows.entries()) {
    const date = String(raw?.date ?? raw?.calendar_date ?? '').trim();
    const dayType = String(raw?.day_type ?? '').trim();
    const notes = raw?.notes == null ? null : String(raw.notes).trim();
    if (!isValidDate(date)) return fail(`rows[${i}]: invalid date '${date}' (expected YYYY-MM-DD).`);
    if (!ALLOWED_DAY_TYPES.has(dayType)) return fail(`rows[${i}]: invalid day_type '${dayType}'. Allowed: ${[...ALLOWED_DAY_TYPES].join(', ')}.`);
    if (notes !== null && notes.length > MAX_NOTE) return fail(`rows[${i}]: notes exceeds ${MAX_NOTE} chars.`);
    seen.set(date, { date, dayType, notes });
  }
  const rows = [...seen.values()].sort((a, b2) => a.date.localeCompare(b2.date));

  const verify = b.verified === true;
  const note = String(b.note ?? '').trim();
  if (verify && !note) return fail('note is required when verified=true (state the official source, e.g. "ASNHS FY2026-2027 calendar, DepEd Memo ...").');
  if (note.length > MAX_NOTE) return fail(`note exceeds ${MAX_NOTE} chars.`);

  // ---- write: single batch, chunked; if any statement fails, nothing imports
  const stmts = rows.map((r) => env.DB.prepare(
    `INSERT INTO school_calendar (calendar_date, day_type, notes) VALUES (?,?,?)
     ON CONFLICT(calendar_date) DO UPDATE SET day_type=excluded.day_type, notes=excluded.notes, updated_at=CURRENT_TIMESTAMP`,
  ).bind(r.date, r.dayType, r.notes));
  await markCalendarUnverified(env.DB, { note: `calendar import by user ${session?.uid ?? '?'} (${rows.length} rows) — verification cleared pending review` });
  for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
  invalidateSchoolCalendarCache();

  if (verify) {
    const vres = await markCalendarVerified(env.DB, { by: session?.uid ?? 'unknown', note });
    if (!vres.ok) return ok({ imported: rows.length, verified: false, verify_error: vres.reason });
    return ok({ imported: rows.length, verified: true, note });
  }
  return ok({ imported: rows.length, verified: false, verification_cleared: true });
}

// =====================================================================
// POST /api/calendar/verify   { note }
// Explicit, auditable assertion that the CURRENT calendar is official.
// =====================================================================
export async function calendarVerify(env, session, { request }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const b = await readJson(request);
  const note = String(b?.note ?? '').trim();
  const res = await markCalendarVerified(env.DB, { by: session?.uid ?? 'unknown', note });
  if (!res.ok) return fail(res.reason === 'note_too_long' ? `note exceeds ${MAX_NOTE} chars.` : 'note is required and states the official calendar source.');
  const verification = await calendarVerification(env.DB);
  return ok({ verified: true, verified_at: verification.verified_at, note: verification.note });
}

// =====================================================================
// POST /api/calendar/unverify
// Immediately stops attendance processing (fail closed) without touching rows.
// =====================================================================
export async function calendarUnverify(env, session, { request }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const b = await readJson(request);
  const note = String(b?.note ?? '').trim() || `intentionally paused by user ${session?.uid ?? '?'}`;
  await markCalendarUnverified(env.DB, { note });
  return ok({ verified: false, note });
}
