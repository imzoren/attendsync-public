import test from 'node:test';
import assert from 'node:assert/strict';
import { usersList } from '../src/handlers/academic.js';

test('usersList reports online/offline presence from server last_seen_at', async () => {
  const now = Date.now();
  const recent = new Date(now - 10_000).toISOString().slice(0, 19).replace('T', ' ');
  const old = new Date(now - 5 * 60_000).toISOString().slice(0, 19).replace('T', ' ');
  const rows = [
    { id: 1, username: 'teacher1', first_name: 'A', last_name: 'T', role: 'Teacher', grade: '7', section: 'A', last_seen_at: recent, created_at: '' },
    { id: 2, username: 'guard1', first_name: 'B', last_name: 'G', role: 'Guard', last_seen_at: old, created_at: '' },
    { id: 3, username: 'teacher2', first_name: 'C', last_name: 'T', role: 'Teacher', grade: '8', section: 'A', last_seen_at: null, created_at: '' },
  ];
  const env = {
    DB: {
      prepare() {
        return {
          bind() {
            return { all: async () => ({ results: rows }) };
          },
        };
      },
    },
  };
  const res = await usersList(env, { role: 'Administrator' }, { url: new URL('http://x/api/users') });
  const body = await res.json();
  const online = body.data.find((u) => u.username === 'teacher1');
  const offline = body.data.find((u) => u.username === 'guard1');
  const never = body.data.find((u) => u.username === 'teacher2');
  assert.equal(online.is_online, true); assert.equal(online.presence, 'Online');
  assert.equal(offline.is_online, false); assert.equal(offline.presence, 'Offline');
  assert.equal(never.is_online, false); assert.equal(never.presence, 'Offline');
  // sensitive fields not added
  assert.equal(online.password, undefined);
});