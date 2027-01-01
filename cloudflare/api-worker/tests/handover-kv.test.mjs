/**
 * Regression tests: Handover KV writes must not report false success.
 * Covers kvPutJson return semantics and the checklist mark/unmark handlers
 * returning a non-success response when the KV write fails to persist.
 * No network, no D1 — env.APP_KV is mocked.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  kvPutJson, kvGetJson, handoverChecklistMark, handoverChecklistUnmark,
} from '../src/handlers/handover.js';

const adminSession = { role: 'Administrator', uid: 107 };
const jsonReq = (body) => ({ json: async () => body });
const body = (res) => res.json();

// D1-backed mock (handover state is D1-primary). putThrows simulates a D1 write
// failure; the helpers must then report failure, never a fake success.
function kvEnv({ putThrows = false, store = new Map() } = {}) {
  const table = new Map();
  const stmt = (sql, args = []) => ({
    async run() {
      if (/CREATE TABLE/i.test(sql)) return { meta: {} };
      if (/INSERT INTO handover_state/i.test(sql)) {
        if (putThrows) throw new Error('D1 write failed');
        table.set(args[0], args[1]); return { meta: {} };
      }
      if (/DELETE FROM handover_state/i.test(sql)) { table.delete(args[0]); return { meta: {} }; }
      return { meta: {} };
    },
    async first() {
      if (/SELECT value FROM handover_state/i.test(sql)) { const v = table.get(args[0]); return v != null ? { value: v } : null; }
      return null;
    },
    async all() {
      if (/FROM settings/i.test(sql)) return { results: [{ setting_key: 'handover_kv_fallback', setting_value: '0' }] };
      return { results: [] };
    },
  });
  return {
    _table: table,
    DB: { prepare(sql) { const base = stmt(sql, []); return { ...base, bind: (...a) => stmt(sql, a) }; } },
    APP_KV: {
      async get(k) { return store.has(k) ? store.get(k) : null; },
      async put(k, v) { store.set(k, v); },
      async delete(k) { store.delete(k); },
      async list() { return { keys: [] }; },
    },
  };
}

test('kvPutJson returns true on a successful put', async () => {
  const env = kvEnv();
  assert.equal(await kvPutJson(env, 'k', { a: 1 }), true);
});

test('kvPutJson returns false when the put throws (does not swallow into success)', async () => {
  const env = kvEnv({ putThrows: true });
  assert.equal(await kvPutJson(env, 'k', { a: 1 }), false);
});

test('kvPutJson returns false when D1 is unavailable (no false success)', async () => {
  assert.equal(await kvPutJson({}, 'k', { a: 1 }), false);
});

test('kvGetJson returns null when storage is unavailable', async () => {
  assert.equal(await kvGetJson({}, 'k'), null);
});

test('checklist mark returns NON-success when the KV write fails (no false recorded:true)', async () => {
  const env = kvEnv({ putThrows: true });
  const res = await handoverChecklistMark(env, adminSession, {
    request: jsonReq({ item: 'teacher_accounts', evidence: 'checked the roster' }),
  });
  assert.equal(res.status, 500);
  const b = await body(res);
  assert.equal(b.success, false);
  assert.notEqual(b.recorded, true);
  assert.match(b.message, /KV/i);
});

test('checklist mark returns success only when the KV write persists', async () => {
  const env = kvEnv();
  const res = await handoverChecklistMark(env, adminSession, {
    request: jsonReq({ item: 'teacher_accounts', evidence: 'checked the roster' }),
  });
  assert.equal(res.status, 200);
  const b = await body(res);
  assert.equal(b.success, true);
  assert.equal(b.data.recorded, true);
  // the manual checklist entry actually landed in the mocked KV store
  const stored = await kvGetJson(env, 'handover:checklist:manual');
  assert.ok(stored && stored.teacher_accounts && stored.teacher_accounts.evidence === 'checked the roster');
});

test('checklist unmark returns NON-success when the KV write fails (no false cleared:true)', async () => {
  const env = kvEnv({ putThrows: true });
  const res = await handoverChecklistUnmark(env, adminSession, {
    request: jsonReq({ item: 'teacher_accounts' }),
  });
  assert.equal(res.status, 500);
  const b = await body(res);
  assert.equal(b.success, false);
  assert.notEqual(b.cleared, true);
});

test('checklist mark rejects non-manual / unknown items before any write', async () => {
  const env = kvEnv();
  const res = await handoverChecklistMark(env, adminSession, {
    request: jsonReq({ item: 'backup_verified', evidence: 'x y z' }),
  });
  assert.equal(res.status, 422);
  assert.equal((await body(res)).success, false);
});
