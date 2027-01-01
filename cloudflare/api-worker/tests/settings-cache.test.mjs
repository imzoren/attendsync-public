/**
 * Regression tests for the per-isolate school-calendar cache, and for the
 * deliberate ABSENCE of a settings cache.
 *
 * Background: an earlier revision cached the whole settings table per isolate
 * for 60 s to cut D1 row reads. That broke correctness: an admin saving new
 * class time windows could have the next scan routed to a different isolate
 * which still served the old windows for up to a minute (the live integration
 * suite caught it). Settings must therefore always be read fresh.
 *
 *   1. settingsMap() performs a DB read on EVERY call (no isolate cache).
 *   2. loadSchoolCalendar() caches within the TTL and does not re-query.
 *   3. invalidateSchoolCalendarCache() forces a refresh.
 *   4. A failed calendar refresh serves the last good map instead of failing.
 *
 * No network, no real D1.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settingsMap } from '../src/core.js';
import {
  loadSchoolCalendar, invalidateSchoolCalendarCache,
} from '../src/attendance.js';
import { isDbUnavailable } from '../index.js';

const SETTING_ROWS = [
  { setting_key: 'school_name', setting_value: 'Test School' },
  { setting_key: 'time_in_start', setting_value: '07:30' },
  { setting_key: 'enable_afternoon', setting_value: '1' },
];

const CAL_ROWS = [
  { calendar_date: '2026-11-05', day_type: 'school_day' },
  { calendar_date: '2026-11-06', day_type: 'non_school_day' },
];

function fakeDb(rows, { failAfter = Infinity } = {}) {
  const state = { queries: 0 };
  const db = {
    prepare() {
      return {
        bind() { return { all: async () => exec() }; },
        all: async () => exec(),
      };
      function exec() {
        state.queries++;
        if (state.queries > failAfter) throw new Error('D1 daily row-read limit exceeded');
        return { results: rows };
      }
    },
  };
  return { db, state };
}

test('settingsMap reads the DB on every call (settings must never be stale)', async () => {
  const { db, state } = fakeDb(SETTING_ROWS);
  const a = await settingsMap(db);
  const b = await settingsMap(db);
  assert.equal(state.queries, 2, 'each settings read must reach D1');
  assert.equal(a.time_in_start, '07:30');
  assert.deepEqual(a, b);
});

test('settingsMap(like) also always queries D1', async () => {
  const { db, state } = fakeDb(SETTING_ROWS);
  await settingsMap(db, 'risk_%');
  await settingsMap(db, 'risk_%');
  assert.equal(state.queries, 2);
});

test('loadSchoolCalendar caches within the TTL and invalidates on demand', async () => {
  invalidateSchoolCalendarCache();
  const { db, state } = fakeDb(CAL_ROWS);
  const m1 = await loadSchoolCalendar(db);
  const m2 = await loadSchoolCalendar(db);
  assert.equal(state.queries, 1, 'second call must be served from the isolate cache');
  assert.equal(m1.get('2026-11-05'), 'school_day');
  assert.equal(m2.get('2026-11-06'), 'non_school_day');
  invalidateSchoolCalendarCache();
  await loadSchoolCalendar(db);
  assert.equal(state.queries, 2);
});

test('loadSchoolCalendar serves the last good map when a refresh fails', async () => {
  invalidateSchoolCalendarCache();
  const realNow = Date.now.bind(Date);
  const realDateNow = Date.now;
  // Seed the cache with a timestamp 61 s in the past, then restore the clock so
  // the entry is stale and the next call must attempt a refresh.
  Date.now = () => realNow() - 61_000;
  const good = fakeDb(CAL_ROWS);
  await loadSchoolCalendar(good.db);
  Date.now = realDateNow;
  const bad = { prepare() { return { all() { throw new Error('D1 daily row-read limit exceeded'); } }; } };
  const m = await loadSchoolCalendar(bad);
  assert.equal(m.get('2026-11-05'), 'school_day');
});

test('D1 quota/availability failures are classified for a safe 503 response', () => {
  for (const msg of [
    'D1_ERROR: too many requests',
    'D1_ERROR: too many queries',
    'Exceeded your daily limit of 5000000 rows read',
    'Error 7500: daily row-read quota exceeded',
    'D1 daily row-read limit exceeded',
    'D1_ERROR: daily row-read quota exceeded',
    'SQLITE_BUSY: database is locked',
    'D1_ERROR: SQLITE_BUSY: database is locked',
    'database is busy',
  ]) assert.equal(isDbUnavailable(new Error(msg)), true, msg);
  for (const msg of ['Invalid username or password', 'NOT NULL constraint failed: students.last_name', '']) {
    assert.equal(isDbUnavailable(new Error(msg)), false, msg);
  }
  assert.equal(isDbUnavailable(null), false);
});

// Regression: Cloudflare D1 wraps EVERY failure as `D1_ERROR: <underlying>`.
// A bare D1_ERROR or a D1_ERROR-wrapped SQL/data error is an application bug,
// NOT temporary database unavailability. Previously `isDbUnavailable` matched
// a bare `D1_ERROR`, so e.g. `D1_ERROR: Wrong number of parameter bindings`
// or `D1_ERROR: no such table` produced the persistent user-facing
// "The database is temporarily unavailable..." message (503 DB_TEMPORARILY_UNAVAILABLE).
// See audit-output/phase-9-unified-guardian-notification-fix.md and
// audit-output/dashboard-503-root-cause-20261117.md.
test('D1_ERROR-wrapped SQL/data errors are NOT misclassified as database unavailability', () => {
  for (const msg of [
    'D1_ERROR',                                   // bare wrapper, no underlying info
    'D1_ERROR: no such table: scan_audit',        // missing table in our schema
    'D1_ERROR: no such column: students.foo',     // missing column in our query
    'D1_ERROR: syntax error near "SELECT"',       // SQL syntax bug
    'D1_ERROR: near "FORM": syntax error',
    'D1_ERROR: UNIQUE constraint failed: students.school_id',
    'D1_ERROR: NOT NULL constraint failed: students.last_name',
    'D1_ERROR: FOREIGN KEY constraint failed',
    'D1_ERROR: CHECK constraint failed: students.grade',
    'D1_ERROR: datatype mismatch',
    'D1_ERROR: SQLITE_ERROR: no such table: message_log',
    'D1_ERROR: SQLITE_CONSTRAINT_UNIQUE',
    'D1_ERROR: Wrong number of parameter bindings for SQL query', // see phase-9 audit
    'D1_ERROR: no parameter with name :student_id',
    'D1_ERROR: too many terms in compound SELECT',
  ]) assert.equal(isDbUnavailable(new Error(msg)), false, msg);
});
