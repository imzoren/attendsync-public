/**
 * Tests for the narrow settings readers (cronGateRead / attendanceSettingsMap).
 * Mock db captures the IN-list binds and the SQL shape.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cronGateRead, attendanceSettingsMap, attendanceSettingsFragment, chunkArray } from '../src/core.js';

function captureDb(rows) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return {
        bind(...binds) {
          calls.push({ sql, binds });
          return { all: async () => ({ results: rows }) };
        },
        all: async () => ({ results: rows }),
      };
    },
  };
}

test('cronGateRead binds only cron-relevant keys (no full settings scan)', async () => {
  const db = captureDb([{ setting_key: 'enable_afternoon', setting_value: '0' }]);
  const map = await cronGateRead(db);
  assert.equal(map.enable_afternoon, '0');
  assert.equal(db.calls.length, 1);
  const { sql, binds } = db.calls[0];
  assert.ok(sql.includes('WHERE setting_key IN ('));
  assert.ok(binds.includes('absence_automation_enabled'));
  assert.ok(binds.includes('absence_notifications_enabled'));
  assert.ok(binds.includes('handover_reset_active'));
  assert.ok(binds.includes('enable_afternoon'));
  assert.ok(binds.includes('time_in_start'));
  assert.ok(binds.includes('time_out_warning') || binds.includes('afternoon_time_out_warning'));
  assert.ok(!binds.includes('telegram_bot_token'));
  assert.ok(!binds.includes('school_name'));
});

test('attendanceSettingsMap returns exactly the attendance-hot-path keys', async () => {
  const db = captureDb([{ setting_key: 'time_in_start', setting_value: '06:00' }]);
  const map = await attendanceSettingsMap(db);
  assert.equal(map.time_in_start, '06:00');
  const { binds } = db.calls[0];
  assert.equal(binds.length, 13);
  assert.ok(binds.includes('reports_exclude_unverified_automarks'));
  assert.ok(binds.includes('late_threshold'));
  assert.ok(binds.includes('school_calendar_status'));
});

test('attendanceSettingsFragment fingerprints attendance-relevant settings deterministically', async () => {
  const rows = [
    { setting_key: 'time_in_end', setting_value: '08:00' },
    { setting_key: 'enable_afternoon', setting_value: '0' },
  ];
  const db = captureDb(rows);
  const frag1 = await attendanceSettingsFragment(db);
  const frag2 = await attendanceSettingsFragment(db);
  assert.equal(frag1, frag2);
  assert.ok(frag1.includes('time_in_end=08:00'));
  assert.ok(frag1.includes('enable_afternoon=0'));
  // extra-key fragment (sf4Data uses school_year too)
  const db2 = captureDb(rows.concat([{ setting_key: 'school_year', setting_value: '2026-2027' }]));
  const frag3 = await attendanceSettingsFragment(db2, ['school_year']);
  assert.ok(frag3.includes('school_year=2026-2027'));
});

test('chunkArray splits into bounded groups', () => {
  const ids = Array.from({ length: 205 }, (_, i) => i + 1);
  const chunks = chunkArray(ids, 90);
  assert.equal(chunks.length, 3);
  assert.equal(chunks[0].length, 90);
  assert.equal(chunks[1].length, 90);
  assert.equal(chunks[2].length, 25);
  assert.deepEqual(chunks.flat(), ids);
});

console.log('narrow-reader tests loaded');
