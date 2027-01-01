/**
 * Tests for cache.js: versioned, short-lived dashboard cache.
 * In-memory KV mock; no network, no D1.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  attendanceVersion, bumpAttendanceVersion, cachedRead, dashCacheKey, dashCacheGet,
} from '../src/cache.js';

function mockKv() {
  const store = new Map();
  return {
    async get(k) { return store.get(k) ?? null; },
    async put(k, v) { store.set(k, v); },
    async delete(k) { store.delete(k); },
    _store: store,
  };
}

test('cachedRead computes once per version, recomputes after a bump', async () => {
  const env = { APP_KV: mockKv() };
  let calls = 0;
  const compute = async () => { calls++; return { n: calls }; };

  const a = await cachedRead(env, 'daily', ['2026-11-16', '7', 'A', '0'], compute);
  const b = await cachedRead(env, 'daily', ['2026-11-16', '7', 'A', '0'], compute);
  assert.deepEqual(a, b);
  assert.equal(calls, 1);

  await bumpAttendanceVersion(env);
  const c = await cachedRead(env, 'daily', ['2026-11-16', '7', 'A', '0'], compute);
  assert.equal(c.n, 2); // recomputed under the new version
  assert.equal(calls, 2);
});

test('cache keys differ per scope/date', async () => {
  const env = { APP_KV: mockKv() };
  let calls = 0;
  const compute = async () => ({ calls: ++calls });
  await cachedRead(env, 'daily', ['2026-11-16', '7', 'A', '0'], compute);
  await cachedRead(env, 'daily', ['2026-11-16', '8', 'B', '0'], compute);
  assert.equal(calls, 2);
});

test('helpers fail soft with no KV or broken KV', async () => {
  assert.equal(await attendanceVersion({}), '0');
  const broken = { APP_KV: { async get() { throw new Error('kv down'); }, async put() { throw new Error('kv down'); } } };
  assert.equal(await attendanceVersion(broken), '0');
  let calls = 0;
  const v = await cachedRead(broken, 'daily', ['d'], async () => ({ calls: ++calls }));
  assert.equal(v.calls, 1);
  assert.doesNotThrow(() => dashCacheGet(broken, 'x'));
});

test('dashCacheKey embeds the version', () => {
  assert.equal(dashCacheKey('42', 'daily', ['2026-11-16', '7']), 'dash:daily:v42:2026-11-16|7');
});

console.log('cache tests loaded');
