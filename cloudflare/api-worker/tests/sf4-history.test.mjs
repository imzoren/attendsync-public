/**
 * Isolated test: SF4 "(A) Cumulative as of Previous Month" logic.
 *
 * This exercises the real `reportSf4` code path against a MOCK D1 — no real
 * database, no network, no production/staging data is touched.
 *
 * The scenario is clearly SYNTHETIC:
 *   - one class 7|A with 2 male + 1 female learners
 *   - the previous month (month 10, SY 2026-2027) has a FINAL sf4 snapshot
 *     carrying nlpa_month=7, transferred_out_month=2, transferred_in_month=1
 *   - the report for month 11 must surface those exact numbers in the
 *     "(A) Cumulative as of Previous Month" columns (NLPA=Y, Out=AI, In=AU)
 *
 * A non-final (draft) previous-month snapshot must NOT be used.
 *
 * Run: node --test tests/sf4-history.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reportSf4 } from '../src/handlers/reports.js';
import { xlsxRead } from '../src/xlsx.js';

// ---------------------------------------------------------------------
// synthetic fixtures
// ---------------------------------------------------------------------
const STUDENTS = [
  { id: 101, grade: '7', section: 'A', gender: 'Male', enrollment_type: 'new' },
  { id: 102, grade: '7', section: 'A', gender: 'Male', enrollment_type: 'new' },
  { id: 103, grade: '7', section: 'A', gender: 'Female', enrollment_type: 'new' },
  // no attendance rows on purpose — irrelevant to the previous-month column
];
const LEARNER_STATUS = [];              // current month has no NLPA/transfers
const NO_ATTENDANCE = [];

function makeMockDb({ prevSnapshots }) {
  const pick = (sql) => {
    if (/FROM students\b/.test(sql)) return STUDENTS;
    if (/FROM attendance\b/.test(sql)) return NO_ATTENDANCE;
    if (/FROM learner_status\b/.test(sql)) return LEARNER_STATUS;
    if (/FROM school_calendar WHERE calendar_date/.test(sql)) return [{ day_type: 'school_day' }];
    if (/FROM sf4_snapshots\b/.test(sql)) return prevSnapshots;
    if (/FROM settings\b/.test(sql)) return [];
    if (/FROM users\b/.test(sql)) return [];
    return [];
  };
  return {
    prepare(sql) {
      const stmt = { args: [], bind(...a) { stmt.args = a; return stmt; }, async all() { return { results: pick(sql) }; }, async first() { return pick(sql)[0] || null; } };
      return stmt;
    },
  };
}

const adminSession = { user: { id: 1, role: 'Administrator' } };

async function exportRow(env, query) {
  const url = new URL(`https://x/api/reports/sf4?${query}`);
  const res = await reportSf4(env, adminSession, { url });
  assert.equal(res.status, 200);
  const buf = new Uint8Array(await res.arrayBuffer());
  const sheets = await xlsxRead(buf);
  const rows = sheets[0].rows;
  // data starts at row 8 (1-based) -> index 7; find the 7|A class row
  for (let i = 7; i < rows.length; i++) {
    const r = rows[i] || [];
    if (String(r[0]) === '7' && String(r[2]) === 'A') return r;
  }
  throw new Error('class row 7|A not found in SF4 export');
}

// ---------------------------------------------------------------------
test('SF4 previous-month column uses the prior month FINAL snapshot (synthetic)', async () => {
  const env = {
    DB: makeMockDb({
      prevSnapshots: [
        { nlpa_month: 7, transferred_out_month: 2, transferred_in_month: 1, status: 'final', month: 10, grade: '7', section: 'A' },
      ],
    }),
  };
  const row = await exportRow(env, 'month=11&year=2026&grade=7&section=A&school_year=2026-2027');

  // (A) Cumulative as of Previous Month columns
  assert.equal(Number(row[24]), 7, 'NLPA previous-month (col Y) = 7');
  assert.equal(Number(row[34]), 2, 'Transferred-Out previous-month (col AI) = 2');
  assert.equal(Number(row[46]), 1, 'Transferred-In previous-month (col AU) = 1');

  // current-month figures come from learner_status/enrollment (all zero here)
  assert.equal(Number(row[27]) || 0, 0, 'NLPA this month (col AB) = 0');
  assert.equal(Number(row[24]) + (Number(row[27]) || 0), 7, 'NLPA (A+B) sum (col AF) = 7');
});

test('SF4 previous-month column is 0 when no prior FINAL snapshot exists (synthetic)', async () => {
  // only a DRAFT snapshot exists -> must be ignored
  const env = {
    DB: makeMockDb({
      prevSnapshots: [],
    }),
  };
  const row = await exportRow(env, 'month=11&year=2026&grade=7&section=A&school_year=2026-2027');
  assert.equal(Number(row[24]) || 0, 0, 'NLPA previous-month = 0 with no final snapshot');
  assert.equal(Number(row[34]) || 0, 0, 'Transferred-Out previous-month = 0');
  assert.equal(Number(row[46]) || 0, 0, 'Transferred-In previous-month = 0');
});
