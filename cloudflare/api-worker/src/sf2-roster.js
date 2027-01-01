/**
 * Canonical SF2 / Attendance Matrix roster ordering (deterministic).
 *
 * Must stay aligned with:
 *   - handlers/attendance.js attendanceMatrix ORDER BY
 *   - handlers/reports.js buildSf2 ORDER BY
 *   - template-xlsx.js renderSf2 / reportSf2 grouping (Male, Female, others)
 *   - site/js/attendance/sheet.js (groups by gender, preserves backend order)
 *
 * Order: Male, Female, others (gender not Male/Female, including missing/Other).
 * Within each group: last_name, first_name, middle_name (case-insensitive),
 * then stable tiebreakers student_id, id. Students table has no suffix column;
 * missing middle names/duplicates are handled by stable ID tiebreakers.
 */

const GENDER_RANK = { male: 0, female: 1 };

export function sf2GenderRank(gender) {
  const g = String(gender ?? '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(GENDER_RANK, g) ? GENDER_RANK[g] : 2;
}

function nfc(v) {
  return String(v ?? '').trim().toLocaleLowerCase();
}
function idKey(v) {
  return String(v ?? '').trim();
}

export function compareSf2Roster(a, b) {
  let d = sf2GenderRank(a.gender) - sf2GenderRank(b.gender);
  if (d) return d;
  d = nfc(a.last_name).localeCompare(nfc(b.last_name));
  if (d) return d;
  d = nfc(a.first_name).localeCompare(nfc(b.first_name));
  if (d) return d;
  d = nfc(a.middle_name).localeCompare(nfc(b.middle_name));
  if (d) return d;
  d = idKey(a.student_id).localeCompare(idKey(b.student_id));
  if (d) return d;
  return (Number(a.id) || 0) - (Number(b.id) || 0);
}

/** Returns a new array in canonical SF2 roster order. */
export function canonicalSf2RosterOrder(students) {
  return [...(students || [])].sort(compareSf2Roster);
}

/**
 * Groups an (ideally canonically ordered) roster into SF2 blocks preserving order.
 * Mirrors template-xlsx.js renderSf2 / reportSf2 and the UI matrix.
 */
export function groupSf2Roster(students) {
  const list = students || [];
  const isG = (s, g) => String(s?.gender ?? '').toLowerCase() === g;
  return {
    male: list.filter((s) => isG(s, 'male')),
    female: list.filter((s) => isG(s, 'female')),
    others: list.filter((s) => !isG(s, 'male') && !isG(s, 'female')),
    sequence: [
      ...list.filter((s) => isG(s, 'male')),
      ...list.filter((s) => isG(s, 'female')),
      ...list.filter((s) => !isG(s, 'male') && !isG(s, 'female')),
    ],
  };
}

/** UI-equivalent grouping (sheet.js): filter by gender, preserve input order, NO re-sort. */
export function groupMatrixRosterLikeUi(students) {
  const list = students || [];
  const isG = (s, g) => s.gender && String(s.gender).toLowerCase() === g;
  const male = list.filter((s) => isG(s, 'male'));
  const female = list.filter((s) => isG(s, 'female'));
  const others = list.filter((s) => !s.gender || (!isG(s, 'male') && !isG(s, 'female')));
  return { male, female, others, sequence: [...male, ...female, ...others] };
}
