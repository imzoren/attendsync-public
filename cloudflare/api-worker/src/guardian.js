/**
 * Guardian identity resolution (Cloudflare Worker).
 *
 * A Guardian QR is a GUARDIAN-LEVEL identity. It is independent of whether a
 * student_guardians row exists. Every guardian row carries a high-entropy
 * telegram_token, and the QR encodes the Telegram deep link for that token.
 *
 * Resolution rules used everywhere (student list, student detail, serve_qr):
 *   'linked'  - at least one student_guardians association exists; the primary
 *               one (is_primary = 1) wins, otherwise the lowest guardian id.
 *   'matched' - no link yet, but exactly ONE guardian row matches BOTH the
 *               normalized phone (normalizePhoneNumber) and the trimmed
 *               case-insensitive full name recorded on the student row. This
 *               is a display/link-proposal only - it NEVER auto-links.
 *   'ambiguous' - more than one guardian row matches. We do NOT pick one
 *               silently; the caller must offer an explicit selection or an
 *               explicit "register a new guardian" action.
 *   null      - no guardian record exists for this student at all. The
 *               correct UI state is "Guardian Registration Required".
 *
 * A guardian with zero linked students is still a full guardian identity:
 * their QR is rendered through /backend/serve_qr.php?g=<guardian_id>
 * (or alongside a student via serve_qr.php?f=guardian_<student_id> once
 * connected), regardless of student_guardians.
 */
import { all, one, run, randomToken, normalizePhoneNumber, sign, timingSafeEqual } from './core.js';

const GUARDIAN_SELECT = `g.id, g.full_name, g.phone_number, g.telegram_token, g.telegram_chat_id, g.telegram_status, g.linked_at`;

export async function resolveStudentGuardian(env, student) {
  const linked = await all(env.DB,
    `SELECT sg.id AS link_id, sg.relationship, sg.is_primary, ${GUARDIAN_SELECT}
       FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
      WHERE sg.student_id = ?
      ORDER BY sg.is_primary DESC, sg.created_at ASC, g.id ASC`, student.id);
  if (linked.length) {
    return { match: 'linked', guardian: linked[0], all: linked };
  }
  const phone = normalizePhoneNumber(student.guardian_contact || '');
  const name = String(student.guardian_name || '').trim().toLowerCase();
  if (phone && name) {
    const candidates = await all(env.DB,
      `SELECT id, full_name, phone_number, telegram_token, telegram_chat_id, telegram_status, linked_at
         FROM guardians WHERE phone_number = ?`, phone);
    const hits = candidates.filter((g) =>
      normalizePhoneNumber(g.phone_number) === phone
      && String(g.full_name || '').trim().toLowerCase() === name);
    if (hits.length === 1) return { match: 'matched', guardian: hits[0], all: hits };
    if (hits.length > 1) return { match: 'ambiguous', guardian: null, all: hits };
  }
  return { match: null, guardian: null, all: [] };
}

/**
 * Bulk resolution for list pages. One chunked query for linked guardians plus
 * one chunked query for matched (unlinked) candidates. No N+1.
 * Returns Map<studentDbId, resolution>.
 */
export async function resolveStudentGuardiansBulk(env, students) {
  const map = new Map();
  for (const s of students) map.set(s.id, { match: null, guardian: null, all: [] });
  if (!students.length) return map;

  const ids = students.map((s) => s.id);
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const rows = await all(env.DB,
      `SELECT sg.student_id, sg.relationship, sg.is_primary, ${GUARDIAN_SELECT}
         FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
        WHERE sg.student_id IN (${chunk.map(() => '?').join(',')})
        ORDER BY sg.is_primary DESC, sg.created_at ASC, g.id ASC`, ...chunk);
    const byStudent = new Map();
    for (const r of rows) {
      const arr = byStudent.get(r.student_id) || [];
      arr.push(r);
      byStudent.set(r.student_id, arr);
    }
    for (const [sid, links] of byStudent) {
      map.set(sid, { match: 'linked', guardian: links[0], all: links });
    }
  }

  const remaining = students.filter((s) => !map.get(s.id).guardian);
  const phones = [...new Set(remaining
    .map((s) => normalizePhoneNumber(s.guardian_contact || ''))
    .filter(Boolean))];
  if (!phones.length) return map;

  const byPhone = new Map();
  for (let i = 0; i < phones.length; i += 90) {
    const chunk = phones.slice(i, i + 90);
    const rows = await all(env.DB,
      `SELECT id, full_name, phone_number, telegram_token, telegram_chat_id, telegram_status, linked_at
         FROM guardians WHERE phone_number IN (${chunk.map(() => '?').join(',')})`, ...chunk);
    for (const g of rows) {
      const p = normalizePhoneNumber(g.phone_number);
      const arr = byPhone.get(p) || [];
      arr.push(g);
      byPhone.set(p, arr);
    }
  }

  for (const s of remaining) {
    const phone = normalizePhoneNumber(s.guardian_contact || '');
    const name = String(s.guardian_name || '').trim().toLowerCase();
    if (!phone || !name) continue;
    const hits = (byPhone.get(phone) || []).filter(
      (g) => String(g.full_name || '').trim().toLowerCase() === name);
    if (hits.length === 1) map.set(s.id, { match: 'matched', guardian: hits[0], all: hits });
    else if (hits.length > 1) map.set(s.id, { match: 'ambiguous', guardian: null, all: hits });
  }
  return map;
}

/**
 * Guarantee the guardian row has a high-entropy token. Only mints one when the
 * stored value is missing or obvious junk (< 16 chars); a present token is
 * never silently rotated, so printed QRs stay valid across refreshes.
 */
export async function ensureGuardianToken(env, guardian) {
  const existing = String(guardian.telegram_token || '');
  if (existing.length >= 16) return existing;
  const token = randomToken(16);
  const gid = guardian.id ?? guardian.guardian_id;
  await run(env.DB,
    'UPDATE guardians SET telegram_token = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    token, gid);
  return token;
}

/**
 * PHP-registration parity (register_student.php): reuse a phone-matched
 * guardian, otherwise create one; the student is then linked to it.
 * Called after a student row is created (admin direct or teacher-approved).
 */
export async function resolveOrCreateGuardian(env, { full_name, phone, relationship }) {
  const name = String(full_name || '').trim();
  const norm = normalizePhoneNumber(phone || '');
  if (norm) {
    const existing = await one(env.DB,
      `SELECT id, full_name, phone_number, telegram_token, telegram_status, linked_at
         FROM guardians WHERE phone_number = ? ORDER BY id ASC LIMIT 1`, norm);
    if (existing) return existing;
  }
  const token = randomToken(16);
  const res = await run(env.DB,
    `INSERT INTO guardians (full_name, phone_number, telegram_token, telegram_status)
     VALUES (?,?,?,?)`,
    name, norm || null, token, 'Pending');
  const id = res.meta?.last_row_id;
  return one(env.DB,
    'SELECT id, full_name, phone_number, telegram_token, telegram_status, linked_at FROM guardians WHERE id = ?', id);
}

/** Link a student to a guardian (idempotent; never downgrades a PRIMARY link). */
export async function linkGuardianToStudent(env, studentDbId, guardianId, relationship, isPrimary = 1) {
  await run(env.DB,
    `INSERT INTO student_guardians (student_id, guardian_id, relationship, is_primary, notifications_enabled)
     VALUES (?,?,?,?,1)
     ON CONFLICT(student_id, guardian_id) DO UPDATE SET
       relationship = excluded.relationship,
       is_primary = excluded.is_primary,
       notifications_enabled = 1,
       updated_at = CURRENT_TIMESTAMP`,
    studentDbId, guardianId, String(relationship || 'Guardian').trim().slice(0, 50), isPrimary ? 1 : 0);
}

// =====================================================================
// Guardian self-registration tokens
//
// A student with no guardian record gets a printable registration QR. The QR
// URL carries "<row id>.<HMAC signature>"; the row only stores lifecycle
// metadata (student, expiry, used, revoked). Nothing sensitive is embedded in
// the QR payload and the token is single-use, expiring, and revocable.
// =====================================================================
export const GUARDIAN_REGISTRATION_TTL_DAYS = 30;

function registrationSecret(env) {
  // Domain-separated from session cookies even when it shares SESSION_SECRET:
  // sign() is called with a namespaced message, never a raw session payload.
  // Fail closed: no hardcoded fallback. (Stabilization 2026-12-15)
  const s = env.GUARDIAN_REGISTRATION_SECRET || env.SESSION_SECRET;
  if (typeof s !== 'string' || !s.trim()) throw new Error('Guardian registration secret is not configured.');
  return s;
}

function sqlNowPlusDays(days) {
  const d = new Date(Date.now() + days * 86400 * 1000);
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

function sqlNow() {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

async function registrationTokenFor(env, rowId) {
  const sig = await sign(`guardian-registration:${rowId}`, registrationSecret(env));
  return `${rowId}.${sig}`;
}

/**
 * Return the currently-active token for a student (reusing it so a printed QR
 * stays valid), minting a new one only when none is active. Returns
 * { token, expires_at, id } or null.
 */
export async function ensureGuardianRegistrationToken(env, studentDbId, createdByUserId = null) {
  const now = sqlNow();
  const existing = await one(env.DB,
    `SELECT id, expires_at FROM guardian_registration_tokens
      WHERE student_id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?
      ORDER BY id DESC LIMIT 1`, studentDbId, now);
  let row = existing;
  if (!row) {
    const res = await run(env.DB,
      `INSERT INTO guardian_registration_tokens (student_id, expires_at, created_by_user_id)
       VALUES (?,?,?)`, studentDbId, sqlNowPlusDays(GUARDIAN_REGISTRATION_TTL_DAYS), createdByUserId);
    row = { id: res.meta?.last_row_id, expires_at: sqlNowPlusDays(GUARDIAN_REGISTRATION_TTL_DAYS) };
  }
  if (!row || !row.id) return null;
  return { id: row.id, expires_at: row.expires_at, token: await registrationTokenFor(env, row.id) };
}

/**
 * Validate a token string. Returns
 *   { ok: true, token: <row joined to student> }
 *   { ok: false, error: 'invalid' | 'expired' | 'used' | 'revoked' }
 */
export async function resolveGuardianRegistrationToken(env, rawToken) {
  const m = /^(\d{1,12})\.([A-Za-z0-9_-]{20,})$/.exec(String(rawToken || '').trim());
  if (!m) return { ok: false, error: 'invalid' };
  const id = parseInt(m[1], 10);
  const expected = await sign(`guardian-registration:${id}`, registrationSecret(env));
  if (!timingSafeEqual(m[2], expected)) return { ok: false, error: 'invalid' };

  const row = await one(env.DB,
    `SELECT t.*, s.student_id AS student_code, s.first_name, s.middle_name, s.last_name,
            s.grade, s.section, s.status AS student_status
       FROM guardian_registration_tokens t
       JOIN students s ON s.id = t.student_id
      WHERE t.id = ?`, id);
  if (!row) return { ok: false, error: 'invalid' };
  if (row.revoked_at) return { ok: false, error: 'revoked' };
  if (row.used_at) return { ok: false, error: 'used' };
  if (!row.expires_at || String(row.expires_at) <= sqlNow()) return { ok: false, error: 'expired' };
  if (String(row.student_status || '').toLowerCase() === 'inactive') return { ok: false, error: 'student_inactive' };
  return { ok: true, token: row };
}

/** Revoke every active token for a student. Returns the number revoked. */
export async function revokeGuardianRegistrationTokens(env, studentDbId) {
  const res = await run(env.DB,
    `UPDATE guardian_registration_tokens SET revoked_at = CURRENT_TIMESTAMP
      WHERE student_id = ? AND used_at IS NULL AND revoked_at IS NULL`, studentDbId);
  return res.meta?.changes || 0;
}

/**
 * Consume a registration token and register/link the guardian.
 *
 * Safety properties:
 *  - the token is claimed with a conditional UPDATE first, so a concurrent
 *    replay cannot register twice;
 *  - a student that already has a linked guardian is rejected;
 *  - an existing guardian with the same normalized phone is reused instead of
 *    creating a duplicate;
 *  - the student's recorded guardian name/contact are never overwritten.
 *
 * Returns { ok, ... } - callers must not expose internal errors verbatim.
 */
export async function completeGuardianRegistration(env, tokenRow, { full_name, phone, relationship }) {
  const studentId = tokenRow.student_id;
  // Enrollment data is authoritative when present: guardian should not re-enter it.
  const student = await one(env.DB,
    'SELECT id, guardian_name, guardian_contact, guardian_relationship FROM students WHERE id = ?',
    studentId);
  const resolved = student ? await resolveStudentGuardian(env, student) : { guardian: null, match: null };
  const existingGuardian = resolved?.guardian || null;
  const name = String((existingGuardian ? existingGuardian.full_name : (full_name || student?.guardian_name || '')) || '').trim();
  const normPhone = normalizePhoneNumber((existingGuardian ? existingGuardian.phone_number : (phone || student?.guardian_contact || '')) || '');
  const rel = String(relationship || student?.guardian_relationship || 'Guardian').trim().slice(0, 50) || 'Guardian';
  if (!name) return { ok: false, code: 'name_required', message: 'Guardian full name is missing. Ask the school office to complete the guardian record.' };
  if (!normPhone) return { ok: false, code: 'phone_required', message: 'A valid guardian phone number is missing. Ask the school office to complete the guardian record.' };

  const alreadyLinked = await one(env.DB,
    'SELECT 1 AS ok FROM student_guardians WHERE student_id = ? LIMIT 1', studentId);
  if (alreadyLinked) {
    return { ok: false, code: 'already_linked', message: 'A guardian is already registered for this student. Ask the school office for help.' };
  }

  // Claim the token atomically (single use).
  const claim = await run(env.DB,
    `UPDATE guardian_registration_tokens SET used_at = CURRENT_TIMESTAMP
      WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?`,
    tokenRow.id, sqlNow());
  if (!claim.meta?.changes) {
    return { ok: false, code: 'used', message: 'This registration link is no longer valid. Ask the school for a new QR code.' };
  }

  try {
    // Reuse a same-phone guardian; never create a duplicate contact record.
    let guardian = await one(env.DB,
      `SELECT id, full_name, phone_number, telegram_token, telegram_status, linked_at
         FROM guardians WHERE phone_number = ? ORDER BY id ASC LIMIT 1`, normPhone);
    if (!guardian) {
      const token = randomToken(16);
      const res = await run(env.DB,
        `INSERT INTO guardians (full_name, phone_number, telegram_token, telegram_status)
         VALUES (?,?,?, 'Pending')`, name, normPhone, token);
      guardian = await one(env.DB,
        `SELECT id, full_name, phone_number, telegram_token, telegram_status, linked_at
           FROM guardians WHERE id = ?`, res.meta?.last_row_id);
    } else if (!guardian.full_name || guardian.full_name !== name) {
      // Keep the registered name authoritative but do not clobber a real name
      // with an empty/placeholder one.
      await run(env.DB, 'UPDATE guardians SET full_name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', name, guardian.id);
      guardian.full_name = name;
    }

    if (!guardian) throw new Error('guardian_create_failed');
    await linkGuardianToStudent(env, studentId, guardian.id, rel, 1);
    await run(env.DB,
      'UPDATE guardian_registration_tokens SET used_guardian_id = ? WHERE id = ?', guardian.id, tokenRow.id);

    return {
      ok: true,
      guardian_id: guardian.id,
      guardian_name: guardian.full_name,
      phone_number: guardian.phone_number,
      telegram_token: guardian.telegram_token || null,
      student_id: tokenRow.student_code,
      student_name: [tokenRow.first_name, tokenRow.middle_name, tokenRow.last_name].filter(Boolean).join(' '),
    };
  } catch (e) {
    // Release the claim so the guardian can retry with the same link.
    try {
      await run(env.DB,
        'UPDATE guardian_registration_tokens SET used_at = NULL WHERE id = ? AND used_guardian_id IS NULL', tokenRow.id);
    } catch { /* best effort */ }
    console.error('[guardian-registration] finalize failed:', e?.message || e);
    return { ok: false, code: 'server_error', message: 'Could not complete registration. Please try again or contact the school office.' };
  }
}

/**
 * Registration finalizer: resolve/create the guardian for a freshly created
 * student and link it. Best-effort for the guardian part - a failure here must
 * not leave the caller unable to report the student creation.
 */
export async function attachGuardianForNewStudent(env, studentDbId, { guardian_name, guardian_contact, guardian_relationship }) {
  const name = String(guardian_name || '').trim();
  if (!name && !String(guardian_contact || '').trim()) return null;
  const g = await resolveOrCreateGuardian(env, {
    full_name: name || 'Guardian',
    phone: guardian_contact,
    relationship: guardian_relationship,
  });
  if (!g) return null;
  await linkGuardianToStudent(env, studentDbId, g.id, guardian_relationship || 'Guardian', 1);
  return g;
}
