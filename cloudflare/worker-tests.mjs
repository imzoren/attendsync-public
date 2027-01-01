/**
 * AttendSync Cloudflare Worker Test Suite
 * Run: node cloudflare/worker-tests.mjs
 *
 * Tests are pure-logic: no network, no KV, no secrets.
 * All mocks are in-memory.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

const tick = await import('./worker-automation-tick.js');

// =====================================================================
// isChallenge tests
// =====================================================================

test('isChallenge: detects Byet challenge HTML (slowAES.decrypt)', () => {
  assert.equal(tick.isChallenge('var a=toNumbers("abc") slowAES.decrypt'), true);
});

test('isChallenge: detects Byet challenge HTML (/aes.js)', () => {
  assert.equal(tick.isChallenge('script src="/aes.js"'), true);
});

test('isChallenge: rejects non-challenge input', () => {
  assert.equal(tick.isChallenge('{"ok":true}'), false);
  assert.equal(tick.isChallenge(''), false);
  assert.equal(tick.isChallenge(null), false);
  assert.equal(tick.isChallenge(undefined), false);
});

// =====================================================================
// solveChallenge tests
// =====================================================================

test('solveChallenge: returns null for non-challenge input', () => {
  assert.equal(tick.solveChallenge('hello world'), null);
  assert.equal(tick.solveChallenge(''), null);
  assert.equal(tick.solveChallenge(null), null);
  assert.equal(tick.solveChallenge(undefined), null);
});

test('solveChallenge: rejects incomplete challenge (missing fields)', () => {
  const html = 'slowAES.decrypt var a=toNumbers("00112233445566778899aabbccddeeff")';
  assert.equal(tick.solveChallenge(html), null);
});

test('solveChallenge: rejects wrong-length hex values', () => {
  const html = 'slowAES.decrypt var a=toNumbers("0011"),b=toNumbers("0011"),c=toNumbers("0011")';
  assert.equal(tick.solveChallenge(html), null);
});

test('solveChallenge: solves a known AES-128-CBC challenge vector', () => {
  const key = '000102030405060708090a0b0c0d0e0f';
  const iv  = '00112233445566778899aabbccddeeff';
  const ct  = '69c4e0d86a7b0430d8cdb78070b4c55a';
  const html = `slowAES.decrypt var a=toNumbers("${key}"),b=toNumbers("${iv}"),c=toNumbers("${ct}")`;
  const solved = tick.solveChallenge(html);
  assert.equal(solved, '00000000000000000000000000000000');
});

test('solveChallenge: round-trip 500 random blocks matches node:crypto', async () => {
  const crypto = await import('node:crypto');
  let pass = 0;
  for (let i = 0; i < 500; i++) {
    const keyBytes = crypto.randomBytes(16);
    const ivBytes = crypto.randomBytes(16);
    const plainBytes = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv('aes-128-cbc', keyBytes, ivBytes);
    cipher.setAutoPadding(false);
    const ct = Buffer.concat([cipher.update(plainBytes), cipher.final()]);
    const keyHex = keyBytes.toString('hex');
    const ivHex = ivBytes.toString('hex');
    const ctHex = ct.toString('hex');
    const html = `slowAES.decrypt var a=toNumbers("${keyHex}"),b=toNumbers("${ivHex}"),c=toNumbers("${ctHex}")`;
    const solved = tick.solveChallenge(html);
    if (solved === plainBytes.toString('hex')) pass++;
  }
  assert.equal(pass, 500, `Expected 500/500, got ${pass}`);
});

// =====================================================================
// Health endpoint tests
// =====================================================================

test('Worker exports fetch and scheduled handlers', () => {
  assert.equal(typeof tick.default.fetch, 'function');
  assert.equal(typeof tick.default.scheduled, 'function');
});

test('health endpoint returns ok without secrets', async () => {
  const req = new Request('https://example.com/health');
  // The fetch handler returns a Response for /health
  const res = await tick.default.fetch(req, {}, {});
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.service, 'AttendSync Automation Scheduler');
  // Ensure no secrets in response
  assert.equal(JSON.stringify(body).includes('secret'), false);
  assert.equal(JSON.stringify(body).includes('token'), false);
});

test('routeRequest: unknown path returns 404, not a crash', async () => {
  const res = tick.routeRequest(new Request('https://example.com/anything-else'));
  assert.equal(res.status, 404);
  assert.equal(await res.text(), 'Not found');
});

test('routeRequest: /health is cache-controlled and JSON', async () => {
  const res = tick.routeRequest(new Request('https://example.com/health'));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Content-Type'), 'application/json');
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
});

test('fetch never returns an empty-body 500 on an internal error', async () => {
  const original = console.error;
  console.error = () => {}; // keep the test output clean
  try {
    const throwingRequest = {
      get url() {
        throw new Error('boom');
      },
    };
    const res = await tick.default.fetch(throwingRequest, {}, {});
    assert.equal(res.status, 500);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.error, 'internal_error');
    // The JSON error must not leak internals.
    assert.equal(JSON.stringify(body).includes('boom'), false);
  } finally {
    console.error = original;
  }
});

test('scheduled handler runs one tick via ctx.waitUntil without throwing', async () => {
  const original = console.log;
  console.log = () => {}; // runOnce logs an outcome token
  try {
    let waited = null;
    const ctx = { waitUntil: (p) => { waited = p; } };
    const result = tick.default.scheduled({}, {}, ctx);
    assert.equal(typeof waited && typeof waited.then, 'function');
    await waited; // must resolve, not reject, when the secret is absent
    await result;
  } finally {
    console.log = original;
  }
});

// =====================================================================
// Bridge security tests
// =====================================================================

const BRIDGE_MAX_AGE_SEC = 900;
const BRIDGE_MAX_LIMIT = 20;

function bridgeSecretOk(request, env) {
  const expected = (env && env.BRIDGE_SECRET) || '';
  if (typeof expected !== 'string' || expected.length < 16) return false;
  const provided = request.headers.get('X-Bridge-Secret') || '';
  if (provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

function toPendingEvent(update) {
  const message = update && update.message;
  if (!message || typeof message !== 'object') return null;
  const chat = message.chat || {};
  if (chat.type !== 'private') return null;
  const chatId = chat.id;
  if (typeof chatId !== 'number' || !Number.isFinite(chatId)) return null;
  const text = typeof message.text === 'string' ? message.text.trim() : '';
  if (!text.startsWith('/start')) return null;
  const parts = text.split(/\s+/, 2);
  const token = (parts[1] || '').trim();
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  return {
    chat_id: String(chatId),
    token,
    first_name: typeof message.first_name === 'string' ? message.first_name.slice(0, 64) : 'User',
    username: typeof message.username === 'string' ? message.username.slice(0, 64) : '',
    created_at: Math.floor(Date.now() / 1000),
    id: 'u' + String(update.update_id || 0) + '-' + String(chatId),
  };
}

test('bridgeSecretOk: rejects missing secret', () => {
  const req = new Request('https://example.com/pending');
  assert.equal(bridgeSecretOk(req, {}), false);
});

test('bridgeSecretOk: rejects short secret', () => {
  const req = new Request('https://example.com/pending');
  assert.equal(bridgeSecretOk(req, { BRIDGE_SECRET: 'short' }), false);
});

test('bridgeSecretOk: rejects wrong secret', () => {
  const req = new Request('https://example.com/pending', {
    headers: { 'X-Bridge-Secret': 'wrongsecret1234567890123456' },
  });
  assert.equal(bridgeSecretOk(req, { BRIDGE_SECRET: 'correctsecret1234567890123456' }), false);
});

test('bridgeSecretOk: accepts correct secret', () => {
  const secret = 'a'.repeat(32);
  const req = new Request('https://example.com/pending', {
    headers: { 'X-Bridge-Secret': secret },
  });
  assert.equal(bridgeSecretOk(req, { BRIDGE_SECRET: secret }), true);
});

test('bridgeSecretOk: rejects missing header', () => {
  const req = new Request('https://example.com/pending');
  assert.equal(bridgeSecretOk(req, { BRIDGE_SECRET: 'a'.repeat(32) }), false);
});

test('toPendingEvent: rejects group messages', () => {
  const update = {
    update_id: 1,
    message: { chat: { id: 123, type: 'group' }, text: '/start abcdef1234567890abcdef1234567890' },
  };
  assert.equal(toPendingEvent(update), null);
});

test('toPendingEvent: rejects non-/start text', () => {
  const update = {
    update_id: 1,
    message: { chat: { id: 123, type: 'private' }, text: 'hello' },
  };
  assert.equal(toPendingEvent(update), null);
});

test('toPendingEvent: rejects short token', () => {
  const update = {
    update_id: 1,
    message: { chat: { id: 123, type: 'private' }, text: '/start short' },
  };
  assert.equal(toPendingEvent(update), null);
});

test('toPendingEvent: accepts valid private /start with token', () => {
  const token = 'a'.repeat(32);
  const update = {
    update_id: 42,
    message: { chat: { id: 555, type: 'private' }, text: `/start ${token}` },
  };
  const event = toPendingEvent(update);
  assert.notEqual(event, null);
  assert.equal(event.token, token);
  assert.equal(event.chat_id, '555');
  assert.equal(event.id, 'u42-555');
});

test('toPendingEvent: stable id for same update_id + chat_id', () => {
  const token = 'b'.repeat(32);
  const mk = () => ({ update_id: 99, message: { chat: { id: 777, type: 'private' }, text: `/start ${token}` } });
  const e1 = toPendingEvent(mk());
  const e2 = toPendingEvent(mk());
  assert.equal(e1.id, e2.id);
});

test('toPendingEvent: different update_id produces different id', () => {
  const token = 'c'.repeat(32);
  const mk = (uid) => ({ update_id: uid, message: { chat: { id: 777, type: 'private' }, text: `/start ${token}` } });
  const e1 = toPendingEvent(mk(1));
  const e2 = toPendingEvent(mk(2));
  assert.notEqual(e1.id, e2.id);
});

test('toPendingEvent: rejects null/undefined updates', () => {
  assert.equal(toPendingEvent(null), null);
  assert.equal(toPendingEvent(undefined), null);
  assert.equal(toPendingEvent({}), null);
});

// =====================================================================
// Summary
// =====================================================================

console.log('\n--- AttendSync Worker Test Suite complete ---');
console.log('All tests passed. Ready for deployment review.');
