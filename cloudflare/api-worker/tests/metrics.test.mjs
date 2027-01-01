/**
 * Tests for metrics.js: counters increment, per-kind breakdown is reported,
 * and provider-side figures stay segregated from application estimates.
 * Runs against an in-memory KV mock (no D1, no network).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  incrMetric, recordUsage, readUsage, recordProviderUsage, METRICS_PREFIX, ROW_LIMIT_WARNING, D1_KINDS,
} from '../src/metrics.js';

function mockKv() {
  const store = new Map();
  return {
    async get(k) { return store.get(k) ?? null; },
    async put(k, v) { store.set(k, v); },
    _dump() { return [...store.entries()]; },
  };
}

test('incrMetric increments and readUsage returns the total', async () => {
  const env = { APP_KV: mockKv() };
  const value = await incrMetric(env, 100, 0);
  assert.equal(value, 100);
  const value2 = await incrMetric(env, 25, 5);
  assert.equal(value2, 130);
  const usage = await readUsage(env);
  assert.equal(usage.today, 130);
  assert.equal(usage.bound, true);
});

test('recordUsage tracks per-kind counters separately', async () => {
  const env = { APP_KV: mockKv() };
  await recordUsage(env, 'cron', 40, 10);
  await recordUsage(env, 'dashboard', 600, 0);
  await recordUsage(env, 'login', 2, 0);
  const usage = await readUsage(env);
  assert.equal(usage.today, 652);
  assert.equal(usage.byKind.cron, 50);
  assert.equal(usage.byKind.dashboard, 600);
  assert.equal(usage.byKind.login, 2);
  assert.equal(usage.byKind.scanner, 0);
  assert.equal(usage.source, 'application-estimate');
});

test('recordProviderUsage keeps provider figures separate from estimates', async () => {
  const env = { APP_KV: mockKv() };
  await recordProviderUsage(env, 'cron', 900, 3);
  const usage = await readUsage(env);
  assert.equal(usage.byKind.cron, 0);          // estimate counter untouched
  assert.equal(usage.providerByKind.cron, 903); // provider counter carries it
});

test('recordUsage rejects unknown kinds as other; invalid counts are dropped', async () => {
  const env = { APP_KV: mockKv() };
  await recordUsage(env, 'nonsense-kind', 7, 0);
  const usage = await readUsage(env);
  assert.equal(usage.byKind.other, 7);
  assert.equal(await recordUsage(env, 'cron', 'abc', null), null);
  assert.equal(await recordUsage(env, 'cron', -5, 0), null);
  assert.deepEqual([...D1_KINDS].sort(), ['cron', 'dashboard', 'handover', 'login', 'other', 'report', 'scanner'].sort());
});

test('incrMetric is a no-op with no KV', async () => {
  assert.equal(await incrMetric({}, 100, 0), null);
  const usage = await readUsage({});
  assert.equal(usage.bound, false);
});

test('ROW_LIMIT_WARNING is reasonable', () => {
  assert.ok(ROW_LIMIT_WARNING >= 4_000_000);
  assert.ok(ROW_LIMIT_WARNING < 5_000_000);
});

console.log('metrics tests loaded');
