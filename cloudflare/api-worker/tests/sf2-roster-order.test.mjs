/**
 * Automated evidence: Attendance Matrix roster order == SF2 roster order.
 *
 * Canonical SF2 order (deterministic, DepEd grouping): Male, then Female, then others.
 * Within each group: last_name, first_name, middle_name (case-insensitive), then
 * stable tiebreakers student_id, id. Handles duplicate names, middle names present/
 * missing, and missing gender. (Students table has no suffix column; stable IDs break ties.)
 *
 * Proves:
 *  1. Canonical ordering is deterministic for controlled fixtures.
 *  2. UI-equivalent grouping (sheet.js: filter by gender, preserve backend order, NO re-sort)
 *     produces the same student sequence as SF2 grouping.
 *  3. The actual SF2 renderer (renderSf2/template-xlsx) outputs rows in that same sequence.
 *
 * Run: node --test tests/sf2-roster-order.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderSf2 } from '../src/template-xlsx.js';
import { xlsxRead } from '../src/xlsx.js';
import {
  canonicalSf2RosterOrder,
  groupSf2Roster,
  groupMatrixRosterLikeUi,
} from '../src/sf2-roster.js';

function weekdays(year, month) {
  const dim = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const out = [];
  for (let d = 1; d <= dim; d++) {
    const date = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const dow = new Date(Date.UTC(year, month - 1, d)).getUTCDay();
    if (dow !== 0 && dow !== 6) out.push(date);
  }
  return out;
}
const FEB24 = weekdays(2024, 2);
function cellsFor(dates) { const c = {}; for (const d of dates) c[d] = 'Present'; return c; }

// Controlled fixtures (NOT real student data): duplicates, missing middle, case, stable IDs.
const FIXTURES = [
  { id: 10, student_id: 'S010', first_name: 'Juan',   last_name: 'dela Cruz', middle_name: '',    gender: 'Male'   },
  { id: 11, student_id: 'S011', first_name: 'Juan',   last_name: 'Dela Cruz', middle_name: 'Reyes', gender: 'Male'   }, // dup name, has middle
  { id: 12, student_id: 'S012', first_name: 'Juan',   last_name: 'Dela Cruz', middle_name: 'Reyes', gender: 'Male'   }, // dup name+middle, diff ID
  { id: 20, student_id: 'S020', first_name: 'Ana',    last_name: 'Santos',    middle_name: 'B',     gender: 'Female' },
  { id: 21, student_id: 'S021', first_name: 'Bea',    last_name: 'Santos',    middle_name: '',      gender: 'Female' }, // missing middle
  { id: 30, student_id: 'S030', first_name: 'Alex',   last_name: 'Tan',       middle_name: 'Cruz',  gender: 'Other'  },
  { id: 31, student_id: 'S031', first_name: 'Chris',  last_name: 'Uy',        middle_name: null,    gender: ''        }, // missing gender -> others
  { id: 13, student_id: 'S009', first_name: 'Pedro',  last_name: 'Abad',      middle_name: 'M',     gender: 'male'    }, // case + earlier by name
];

function ids(list) { return list.map((s) => s.student_id); }

test('canonical SF2 roster order is deterministic (duplicates/missing middle/gender/IDs)', () => {
  const ordered = canonicalSf2RosterOrder(FIXTURES);
  // Male block (by name, then middle, then student_id): Abad(S009), Dela Cruz no-middle(S010),
  // Dela Cruz Reyes(S011), Dela Cruz Reyes(S012, id tie after student_id)
  assert.deepEqual(ids(ordered.filter(s => String(s.gender).toLowerCase()==='male')),
    ['S009','S010','S011','S012']);
  // Female block
  assert.deepEqual(ids(ordered.filter(s => String(s.gender).toLowerCase()==='female')),
    ['S020','S021']);
  // Others (Other + missing gender)
  assert.deepEqual(ids(ordered.filter(s => !['male','female'].includes(String(s.gender||'').toLowerCase()))),
    ['S030','S031']);
  // Full canonical sequence = male + female + others
  assert.deepEqual(ids(ordered), ['S009','S010','S011','S012','S020','S021','S030','S031']);
  // Deterministic: re-ordering input produces same result
  const shuffled = [...FIXTURES].reverse();
  assert.deepEqual(ids(canonicalSf2RosterOrder(shuffled)), ids(ordered));
});

test('UI roster grouping (sheet.js: preserve backend order, no re-sort) matches SF2 grouping', () => {
  // Backend returns canonical order; UI must not re-sort by display name.
  const canonical = canonicalSf2RosterOrder(FIXTURES);
  const ui = groupMatrixRosterLikeUi(canonical);
  const sf2 = groupSf2Roster(canonical);
  assert.deepEqual(ids(ui.male), ids(sf2.male), 'male block sequence must match SF2');
  assert.deepEqual(ids(ui.female), ids(sf2.female), 'female block sequence must match SF2');
  assert.deepEqual(ids(ui.others), ids(sf2.others), 'others block sequence must match SF2');
  assert.deepEqual(ids(ui.sequence), ids(sf2.sequence), 'full UI roster sequence must match SF2');
});

test('actual SF2 renderer (renderSf2/XLSX) outputs rows in canonical roster sequence', async () => {
  const canonical = canonicalSf2RosterOrder(FIXTURES);
  const sf2Seq = groupSf2Roster(canonical).sequence;
  // renderSf2 expects { student, cells } and groups Male/Female/others preserving input order.
  const students = canonical.map((s) => ({ student: s, cells: cellsFor(FEB24) }));
  const bytes = await renderSf2({
    month: 2, year: 2024, grade: '7', section: 'Z', schoolYear: '2023 - 2024', monthName: 'February',
    dates: FEB24, students, schoolName: 'Test NHS', schoolId: '304704', adviser: 'Adviser', principal: 'Head',
  });
  const rows = (await xlsxRead(bytes))[0].rows.map((r) => (r || []).map((v) => (v === undefined ? '' : v)));
  const findRow = (needle) => rows.findIndex((r) => r.includes(needle));
  const maleTotal = findRow('MALE TOTAL Per Day');
  const femaleTotal = findRow('FEMALE TOTAL Per Day');
  const combined = findRow('COMBINED TOTAL Per Day');
  assert.ok(maleTotal > 0 && femaleTotal > maleTotal && combined > femaleTotal, 'SF2 block order present');
  const namesIn = (a, b) => rows.slice(a, b).map((r) => String(r[2] || '')).filter(Boolean);
  // Expected SF2 display names in canonical sequence. Match renderSf2/template-xlsx name
  // composition exactly: "Last, First Middle" (full middle value as stored/trimmed; no forced initial/period).
  const sf2Name = (s) => `${s.last_name}, ${s.first_name}${s.middle_name ? ' ' + String(s.middle_name).trim() : ''}`.trim();
  const expectedMale = sf2Seq.filter(s=>String(s.gender).toLowerCase()==='male').map(sf2Name);
  const expectedFemale = sf2Seq.filter(s=>String(s.gender).toLowerCase()==='female').map(sf2Name);
  const expectedOthers = sf2Seq.filter(s=>!['male','female'].includes(String(s.gender||'').toLowerCase())).map(sf2Name);
  // Male data rows appear immediately before MALE TOTAL Per Day (4 males)
  const maleNames = namesIn(maleTotal - expectedMale.length, maleTotal);
  assert.deepEqual(maleNames, expectedMale, 'SF2 XLSX male row sequence matches canonical order');
  // Female data rows appear after MALE TOTAL Per Day and before FEMALE TOTAL Per Day
  const femaleNames = namesIn(maleTotal + 1, femaleTotal);
  assert.deepEqual(femaleNames, expectedFemale, 'SF2 XLSX female row sequence matches canonical order');
  // Others appear before COMBINED (OTHERS block label varies) - collect non-empty names between female total and combined excluding the others label
  const between = namesIn(femaleTotal + 1, combined).filter(n => !/TOTAL/i.test(n));
  assert.deepEqual(between, expectedOthers, 'SF2 XLSX others row sequence matches canonical order');

  // Full rendered student sequence (all data rows, in order) == canonical SF2 grouped sequence
  const allRendered = [...maleNames, ...femaleNames, ...between];
  assert.deepEqual(allRendered, sf2Seq.map(sf2Name), 'full rendered SF2 student sequence matches canonical UI/SF2 order');
});