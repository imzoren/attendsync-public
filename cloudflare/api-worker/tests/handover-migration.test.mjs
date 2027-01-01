/**
 * Regression: KV→D1 handover migration must be idempotent, paginate KV lists,
 * and NEVER report success when any record fails to migrate.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handoverMigrateKvToD1 } from '../src/handlers/handover.js';

const admin = { role: 'Administrator', uid: 107, username: 'admin' };

function makeEnv({ kvKeys = {}, failGetKeys = new Set(), pageSize = 1000 } = {}) {
  const table = new Map();
  const kv = new Map(Object.entries(kvKeys));
  const stmt = (sql, args = []) => ({
    async run() {
      if (/CREATE TABLE/i.test(sql)) return { meta: {} };
      if (/INSERT OR IGNORE INTO handover_state/i.test(sql)) { if (table.has(args[0])) return { meta: { changes: 0 } }; table.set(args[0], args[1]); return { meta: { changes: 1 } }; }
      if (/INSERT INTO handover_state/i.test(sql)) { table.set(args[0], args[1]); return { meta: { changes: 1 } }; }
      return { meta: {} };
    },
    async first() {
      if (/SELECT key FROM handover_state WHERE key = /i.test(sql)) return table.has(args[0]) ? { key: args[0] } : null;
      if (/SELECT COUNT/i.test(sql)) return { c: table.size };
      return null;
    },
    async all() {
      if (/FROM settings/i.test(sql)) return { results: [{ setting_key: 'handover_super_admin', setting_value: '107' }] };
      return { results: [] };
    },
  });
  return {
    _table: table,
    DB: { prepare(sql) { const b = stmt(sql, []); return { ...b, bind: (...a) => stmt(sql, a) }; } },
    APP_KV: {
      async get(k) { if (failGetKeys.has(k)) throw new Error('KV get failed'); return kv.has(k) ? kv.get(k) : null; },
      async list({ prefix, cursor }) {
        const names = [...kv.keys()].filter((k) => k.startsWith(prefix)).sort();
        const start = cursor ? Number(cursor) : 0;
        const page = names.slice(start, start + pageSize);
        const next = start + pageSize;
        return { keys: page.map((name) => ({ name })), list_complete: next >= names.length, cursor: next >= names.length ? undefined : String(next) };
      },
      async put() {}, async delete() {},
    },
  };
}

test('migration copies KV records to D1 and reports success', async () => {
  const env = makeEnv({ kvKeys: { 'handover:audit:a': JSON.stringify({ x: 1 }), 'handover:backup_artifact:b': JSON.stringify({ meta: {}, rows: {} }) } });
  const res = await handoverMigrateKvToD1(env, admin);
  assert.equal(res.status, 200);
  const b = await res.json();
  assert.equal(b.success, true);
  assert.equal(b.data.copied, 2);
  assert.equal(b.data.failed, 0);
  assert.equal(env._table.size, 2);
});

test('migration is idempotent (second run skips, copies nothing)', async () => {
  const env = makeEnv({ kvKeys: { 'handover:audit:a': JSON.stringify({ x: 1 }) } });
  await handoverMigrateKvToD1(env, admin);
  const res = await handoverMigrateKvToD1(env, admin);
  const b = await res.json();
  assert.equal(b.data.copied, 0);
  assert.equal(b.data.skipped, 1);
  assert.equal(env._table.size, 1);
});

test('migration paginates KV lists beyond one page', async () => {
  const kvKeys = {};
  for (let i = 0; i < 5; i++) kvKeys[`handover:audit:k${i}`] = JSON.stringify({ i });
  const env = makeEnv({ kvKeys, pageSize: 2 }); // force 3 pages
  const res = await handoverMigrateKvToD1(env, admin);
  const b = await res.json();
  assert.equal(b.data.copied, 5, 'all pages must be migrated');
  assert.equal(env._table.size, 5);
});

test('migration reports NON-success when a record fails (no silent completion)', async () => {
  const env = makeEnv({ kvKeys: { 'handover:audit:good': JSON.stringify({ ok: 1 }), 'handover:audit:bad': JSON.stringify({ ok: 2 }) }, failGetKeys: new Set(['handover:audit:bad']) });
  const res = await handoverMigrateKvToD1(env, admin);
  assert.equal(res.status, 500);
  const b = await res.json();
  assert.equal(b.success, false);
  assert.equal(b.failed, 1);
  assert.equal(b.copied, 1);
});

test('migration rejects invalid JSON values as failures', async () => {
  const env = makeEnv({ kvKeys: { 'handover:audit:badjson': 'not-json{' } });
  const res = await handoverMigrateKvToD1(env, admin);
  assert.equal(res.status, 500);
  const b = await res.json();
  assert.equal(b.failed, 1);
  assert.equal(env._table.size, 0);
});
