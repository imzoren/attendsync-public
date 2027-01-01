/**
 * Regression: durable handover state is D1-primary (zero-cost architecture).
 * kvPutJson/kvGetJson/kvDel/kvList must persist to D1 handover_state, report
 * failure honestly (no false success), and only fall back to KV when enabled.
 * No network — env.DB and env.APP_KV are mocked.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kvPutJson, kvGetJson, kvDel, kvList } from '../src/handlers/handover.js';

function makeDB({ table, failWrites, settings }) {
  const stmt = (sql, args = []) => ({
    async run() {
      if (/CREATE TABLE/i.test(sql)) return { meta: {} };
      if (/INSERT INTO handover_state/i.test(sql)) {
        if (failWrites) throw new Error('D1 write failed');
        table.set(args[0], args[1]); return { meta: {} };
      }
      if (/DELETE FROM handover_state/i.test(sql)) { table.delete(args[0]); return { meta: {} }; }
      return { meta: {} };
    },
    async first() {
      if (/SELECT value FROM handover_state/i.test(sql)) { const v = table.get(args[0]); return v != null ? { value: v } : null; }
      if (/SELECT key FROM handover_state WHERE key = /i.test(sql)) { return table.has(args[0]) ? { key: args[0] } : null; }
      if (/SELECT COUNT/i.test(sql)) return { c: table.size };
      return null;
    },
    async all() {
      if (/FROM settings/i.test(sql)) return { results: Object.entries(settings).map(([k, v]) => ({ setting_key: k, setting_value: v })) };
      if (/SELECT key FROM handover_state WHERE key LIKE/i.test(sql)) {
        const prefix = String(args[0]).replace(/%$/, '');
        return { results: [...table.keys()].filter((k) => k.startsWith(prefix)).map((k) => ({ key: k })) };
      }
      return { results: [] };
    },
  });
  return { prepare(sql) { const base = stmt(sql, []); return { ...base, bind: (...a) => stmt(sql, a) }; } };
}

function d1Env({ failWrites = false, kvFallback = '0', kvSeed = {} } = {}) {
  const table = new Map();
  const kvStore = new Map(Object.entries(kvSeed));
  return {
    table, kvStore,
    DB: makeDB({ table, failWrites, settings: { handover_kv_fallback: kvFallback } }),
    APP_KV: {
      async get(k) { return kvStore.has(k) ? kvStore.get(k) : null; },
      async put(k, v) { kvStore.set(k, v); },
      async delete(k) { kvStore.delete(k); },
      async list({ prefix }) { return { keys: [...kvStore.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })) }; },
    },
  };
}

test('kvPutJson persists to D1 handover_state and returns true', async () => {
  const env = d1Env();
  assert.equal(await kvPutJson(env, 'handover:checklist:manual', { a: 1 }), true);
  assert.ok(env.table.has('handover:checklist:manual'));
  assert.equal(JSON.parse(env.table.get('handover:checklist:manual')).a, 1);
  assert.equal(env.kvStore.size, 0, 'durable write must NOT go to KV');
});

test('kvGetJson reads back the exact value from D1', async () => {
  const env = d1Env();
  await kvPutJson(env, 'handover:handed_over', { state: 'handed_over', by: 107 });
  assert.deepEqual(await kvGetJson(env, 'handover:handed_over'), { state: 'handed_over', by: 107 });
});

test('kvPutJson returns false when the D1 write fails (no false success)', async () => {
  const env = d1Env({ failWrites: true });
  assert.equal(await kvPutJson(env, 'handover:audit:x', { v: 1 }), false);
  assert.equal(env.table.size, 0);
});

test('kvDel removes the record from D1', async () => {
  const env = d1Env();
  await kvPutJson(env, 'handover:last_reset', { run_id: 'r1' });
  await kvDel(env, 'handover:last_reset');
  assert.equal(await kvGetJson(env, 'handover:last_reset'), null);
});

test('kvList returns D1 keys matching the prefix', async () => {
  const env = d1Env();
  await kvPutJson(env, 'handover:audit:1', { a: 1 });
  await kvPutJson(env, 'handover:audit:2', { a: 2 });
  await kvPutJson(env, 'handover:checklist:manual', {});
  const keys = (await kvList(env, 'handover:audit:')).map((k) => k.name).sort();
  assert.deepEqual(keys, ['handover:audit:1', 'handover:audit:2']);
});

test('KV read-fallback works only when handover_kv_fallback=1', async () => {
  const seeded = { 'handover:legacy:only': JSON.stringify({ legacy: true }) };
  const on = d1Env({ kvFallback: '1', kvSeed: seeded });
  assert.deepEqual(await kvGetJson(on, 'handover:legacy:only'), { legacy: true });
  const off = d1Env({ kvFallback: '0', kvSeed: seeded });
  assert.equal(await kvGetJson(off, 'handover:legacy:only'), null);
});
