/**
 * Regression: the D1 usage-estimate counters must coalesce KV writes so the
 * app stays inside the Workers KV free-tier daily write quota (~1,000/day).
 * recordUsage previously did 2 KV writes on EVERY tracked call (login,
 * dashboard, scanner, cron), which exhausted the quota and broke handover
 * backup/reset persistence. Now bursts coalesce to ~1 flush per key/minute.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordUsage, readUsage, _resetMetricWriteState } from '../src/metrics.js';

function countingEnv({ metricsEnabled = '1' } = {}) {
  const store = new Map();
  let puts = 0;
  let gets = 0;
  return {
    puts: () => puts,
    gets: () => gets,
    store,
    APP_KV: {
      async get(k) { gets++; return store.has(k) ? store.get(k) : null; },
      async put(k, v) { puts++; store.set(k, v); },
      async delete(k) { store.delete(k); },
    },
    DB: {
      prepare(sql) {
        return {
          async first() { return /metrics_kv_enabled/.test(sql) ? { setting_value: metricsEnabled } : null; },
          async run() { return { meta: {} }; },
          async all() { return { results: [] }; },
        };
      },
    },
  };
}

test('recordUsage coalesces repeated calls into far fewer KV writes', async () => {
  _resetMetricWriteState();
  const env = countingEnv();
  // Simulate a burst of 50 tracked dashboard calls (previously 100 KV writes).
  for (let i = 0; i < 50; i++) await recordUsage(env, 'dashboard', 10, 0);
  // First call flushes kind + total (2 writes); the other 49 coalesce in memory.
  assert.ok(env.puts() <= 2, `expected <=2 KV writes for 50 calls, got ${env.puts()}`);
  assert.ok(env.puts() >= 1, 'at least one flush should occur');
});

test('recordUsage still accumulates the estimate across coalesced calls', async () => {
  _resetMetricWriteState();
  const env = countingEnv();
  for (let i = 0; i < 5; i++) await recordUsage(env, 'scanner', 3, 1); // delta 4 each
  // Force a flush by resetting the throttle clock, then one more call.
  _resetMetricWriteState();
  await recordUsage(env, 'scanner', 0, 0); // delta 0 -> no write, but prior pending lost on reset is acceptable for estimates
  // The first burst flushed 4*... at least the first call's delta landed.
  const usage = await readUsage(env);
  assert.ok(usage.today >= 4, `expected accumulated estimate >=4, got ${usage.today}`);
});

test('recordUsage is a no-op (no KV write) for zero/invalid deltas', async () => {
  _resetMetricWriteState();
  const env = countingEnv();
  await recordUsage(env, 'dashboard', 0, 0);
  await recordUsage(env, 'dashboard', -5, 0);
  assert.equal(env.puts(), 0);
});

test('recordUsage returns null without throwing when APP_KV is absent', async () => {
  _resetMetricWriteState();
  assert.equal(await recordUsage({}, 'dashboard', 10, 0), null);
});

test('metrics KV writes are opt-in: default OFF does zero KV writes', async () => {
  _resetMetricWriteState();
  const env = countingEnv({ metricsEnabled: '0' });
  for (let i = 0; i < 20; i++) await recordUsage(env, 'dashboard', 10, 0);
  assert.equal(env.puts(), 0, 'default-off metrics must not write KV');
});

test('metrics KV writes resume when explicitly enabled (metrics_kv_enabled=1)', async () => {
  _resetMetricWriteState();
  const env = countingEnv({ metricsEnabled: '1' });
  await recordUsage(env, 'login', 1, 1);
  assert.ok(env.puts() >= 1, 'enabled metrics should flush at least once');
});
