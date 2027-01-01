/**
 * Tests for the core.js provider statement meter: it counts statements and,
 * when D1 statement meta is present, accumulates the provider's own rows.
 * No D1 required: we mock db.prepare(...) chains.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  all, one, run, providerMeterPeek, providerMeterReset,
} from '../src/core.js';

function mockDb(meta) {
  const chain = {
    bind() { return this; },
    async all() { return { results: [{ x: 1 }], meta }; },
    async first() { return { x: 1 }; },
    async run() { return { success: true, meta }; },
  };
  return { prepare() { return chain; } };
}

test('providerMeter accrues rows_read/rows_written when meta is present', async () => {
  providerMeterReset();
  await all(mockDb({ rows_read: 1234, rows_written: 0, duration: 3 }), 'SELECT 1');
  await run(mockDb({ rows_read: 5, rows_written: 2, duration: 1 }), 'UPDATE t SET a=1');
  const m = providerMeterPeek();
  assert.equal(m.statements, 2);
  assert.equal(m.metaStatements, 2);
  assert.equal(m.rowsRead, 1239);
  assert.equal(m.rowsWritten, 2);
});

test('providerMeter still counts statements when meta is absent; one() never reports meta rows', async () => {
  providerMeterReset();
  await all(mockDb(undefined), 'SELECT 1');
  await one(mockDb(undefined), 'SELECT 1');
  await run(mockDb(undefined), 'UPDATE t SET a=1');
  const m = providerMeterPeek();
  assert.equal(m.statements, 3);
  assert.equal(m.metaStatements, 0);
  assert.equal(m.rowsRead, 0);
  assert.equal(m.rowsWritten, 0);
});

test('providerMeterReset zeroes the counters', async () => {
  await all(mockDb({ rows_read: 10 }), 'SELECT 1');
  providerMeterReset();
  assert.deepEqual(providerMeterPeek(), { rowsRead: 0, rowsWritten: 0, statements: 0, metaStatements: 0 });
});

console.log('provider-meter tests loaded');
