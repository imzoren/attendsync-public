import test from 'node:test';
import assert from 'node:assert/strict';
import { studentDelete } from '../src/handlers/academic.js';

test('studentDelete invalidates dashboard caches after deleting a student', async () => {
  const calls = { deleted: false, kvGets: [], kvPuts: [] };
  const env = {
    DB: {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              first: async () => ({ id: args[0] }),
              run: async () => { calls.deleted = true; return { meta: {} }; },
            };
          },
        };
      },
    },
    APP_KV: {
      get: async (k) => { calls.kvGets.push(k); return '5'; },
      put: async (k, v) => { calls.kvPuts.push([k, v]); },
    },
  };

  const res = await studentDelete(env, { role: 'Administrator' }, { params: { id: '1' } });
  assert.equal(res.status, 200);
  assert.equal(calls.deleted, true);
  assert.deepEqual(calls.kvGets, ['attendance:ver']);
  assert.deepEqual(calls.kvPuts, [['attendance:ver', '6']]);
});