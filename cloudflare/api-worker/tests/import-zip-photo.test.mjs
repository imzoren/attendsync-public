/**
 * ZIP photo import tests (stabilization 2026-12-15).
 * Builds real archives with the project's own zipCreate and runs the
 * production extractZipPhotos() intake: valid matching, traversal names,
 * duplicates (first kept), corrupt bytes, unsupported types, oversize archive.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipCreate } from '../src/xlsx.js';
import { extractZipPhotos } from '../src/handlers/reports.js';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
const NOTIMG = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x25, 0x25]); // "%PDF%%"-ish

function zipFile(entries, name = 'photos.zip') {
  const bytes = zipCreate(entries.map(([n, d]) => ({ name: n, data: d })));
  return { name, size: bytes.length, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
}
const ENV = {}; // no FILES binding => D1 caps (storage.js)

test('ZIP: valid photos match by <school_id>.<ext>, folders stripped', async () => {
  const { hits, errors } = await extractZipPhotos(ENV, zipFile([
    ['ASNHS-2026-001.png', PNG],
    ['photos/sub/ASNHS-2026-002.jpg', JPG],
  ]));
  assert.equal(errors.length, 0);
  assert.equal(hits.size, 2);
  assert.ok(hits.has('asnhs-2026-001.png'));
  assert.equal(hits.get('asnhs-2026-002.jpg').contentType, 'image/jpeg');
  assert.deepEqual(hits.get('asnhs-2026-001.png').bytes, PNG);
});

test('ZIP: path-traversal entry names never escape (basename only)', async () => {
  const { hits, errors } = await extractZipPhotos(ENV, zipFile([
    ['../../ASNHS-2026-003.png', PNG],
    ['..\\..\\ASNHS-2026-004.png', PNG],
  ]));
  assert.equal(errors.length, 0);
  assert.deepEqual([...hits.keys()].sort(), ['asnhs-2026-003.png', 'asnhs-2026-004.png']);
  for (const hit of hits.values()) assert.ok(!hit.name.includes('..') && !hit.name.includes('/'));
});

test('ZIP: duplicate student ID keeps FIRST entry and reports the rest', async () => {
  const other = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9]);
  const { hits, errors } = await extractZipPhotos(ENV, zipFile([
    ['ASNHS-2026-005.png', PNG],
    ['ASNHS-2026-005.png', other],
  ]));
  assert.equal(hits.size, 1);
  assert.deepEqual(hits.get('asnhs-2026-005.png').bytes, PNG);
  assert.equal(errors.length, 1);
  assert.match(errors[0].reason, /Duplicate/);
});

test('ZIP: corrupt bytes and unsupported types are rejected with reasons', async () => {
  const { hits, errors } = await extractZipPhotos(ENV, zipFile([
    ['ASNHS-2026-006.png', NOTIMG],
    ['ASNHS-2026-007.txt', PNG],
    ['ASNHS-2026-008.jpg', NOTIMG],
  ]));
  assert.equal(hits.size, 0);
  assert.equal(errors.length, 3);
});

test('ZIP: oversize archive is rejected before extraction', async () => {
  const big = { name: 'huge.zip', size: 11 * 1024 * 1024, arrayBuffer: async () => { throw new Error('must not be read'); } };
  const { hits, errors } = await extractZipPhotos(ENV, big);
  assert.equal(hits.size, 0);
  assert.equal(errors.length, 1);
  assert.match(errors[0].reason, /too large/);
});

test('ZIP: not-a-zip input yields a readable error, no crash', async () => {
  const junk = { name: 'junk.zip', size: 4, arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer };
  const { hits, errors } = await extractZipPhotos(ENV, junk);
  assert.equal(hits.size, 0);
  assert.equal(errors.length, 1);
  assert.match(errors[0].reason, /Could not read ZIP/);
});

test('ZIP: folder-duplicate against existing map is reported, ZIP hit skipped', async () => {
  const existing = new Map([['asnhs-2026-009.png', { name: 'ASNHS-2026-009.png' }]]);
  const { hits, errors } = await extractZipPhotos(ENV, zipFile([['ASNHS-2026-009.png', PNG]]), existing);
  assert.equal(hits.size, 0);
  assert.equal(errors.length, 1);
  assert.match(errors[0].reason, /Duplicate/);
});
