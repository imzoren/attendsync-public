/**
 * School calendar verification — the single switch that authorizes (or stops)
 * automatic attendance processing (absence marking).
 *
 * The seeded production calendar marks every day `school_day` with notes
 * "Seed day". That is seed data, not a school authority. Automatic marking
 * must therefore require an EXPLICIT verification step taken by an admin with
 * a note saying "this is the official calendar".
 *
 * State is kept in the settings table (no schema change):
 *   school_calendar_status      = 'verified' | 'unverified' (default unverified)
 *   school_calendar_verified_at = ISO-8601 instant
 *   school_calendar_verified_by = numeric user id
 *   school_calendar_verified_note = operator note (required for verify)
 *
 * Any direct calendar mutation (save/delete/import) resets the status to
 * 'unverified'. Verification is then a deliberate, auditable step.
 */
import { all, one, run } from './core.js';
import { invalidateSchoolCalendarCache } from './attendance.js';

const STATUS_KEY = 'school_calendar_status';
const AT_KEY     = 'school_calendar_verified_at';
const BY_KEY     = 'school_calendar_verified_by';
const NOTE_KEY   = 'school_calendar_verified_note';

const nowIso = () => new Date().toISOString();

async function upsertSetting(db, key, value) {
  return run(db,
    `INSERT INTO settings (setting_key, setting_value, setting_group) VALUES (?,?, 'general')
     ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value, updated_at=CURRENT_TIMESTAMP`,
    key, value);
}

export async function calendarVerification(db) {
  try {
    const rows = await all(db,
      `SELECT setting_key, setting_value FROM settings WHERE setting_key IN (?,?,?,?)`,
      STATUS_KEY, AT_KEY, BY_KEY, NOTE_KEY);
    const map = {};
    for (const r of rows) map[r.setting_key] = r.setting_value;
    const status = map[STATUS_KEY] === 'verified' ? 'verified' : 'unverified';
    return {
      verified: status === 'verified',
      status,
      verified_at: map[AT_KEY] || null,
      verified_by: map[BY_KEY] || null,
      note: map[NOTE_KEY] || null,
      reason: status === 'verified' ? 'verified' : 'calendar_unverified',
    };
  } catch (e) {
    // Fail closed: an unreadable verification state never authorizes marking.
    return { verified: false, status: 'unverified', verified_at: null, verified_by: null, note: null, reason: 'calendar_unavailable' };
  }
}

export async function markCalendarVerified(db, { by, note }) {
  const noteText = String(note || '').trim();
  if (!noteText) return { ok: false, reason: 'note_required' };
  if (noteText.length > 300) return { ok: false, reason: 'note_too_long' };
  await upsertSetting(db, STATUS_KEY, 'verified');
  await upsertSetting(db, AT_KEY, nowIso());
  await upsertSetting(db, BY_KEY, String(by ?? 'unknown'));
  await upsertSetting(db, NOTE_KEY, noteText);
  invalidateSchoolCalendarCache();
  return { ok: true };
}

export async function markCalendarUnverified(db, { note } = {}) {
  await upsertSetting(db, STATUS_KEY, 'unverified');
  await upsertSetting(db, AT_KEY, '');
  await upsertSetting(db, BY_KEY, '');
  await upsertSetting(db, NOTE_KEY, String(note || 'calendar changed — verification cleared'));
  invalidateSchoolCalendarCache();
  return { ok: true };
}

const DAY_TYPES = ['school_day', 'makeup_class', 'weekend', 'holiday', 'suspended', 'no_classes'];

/** Aggregate counts by day_type plus one authoritative read of "today". */
export async function calendarSummary(db, date) {
  const rows = await all(db, `SELECT day_type, COUNT(*) AS n FROM school_calendar GROUP BY day_type`);
  const counts = {};
  for (const t of DAY_TYPES) counts[t] = 0;
  for (const r of rows) counts[r.day_type] = Number(r.n);
  const today = await one(db, `SELECT calendar_date, day_type, notes FROM school_calendar WHERE calendar_date = ?`, date);
  return { counts, today: today || null };
}
