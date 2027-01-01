/**
 * Extract the exact (backend file, action) pairs the shipped frontend calls.
 * Prints only pairs, so it can be diffed against the coverage prober.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SITE = process.env.SITE_DIR || join(process.cwd(), 'site');
const BACKEND = process.env.BACKEND_DIR || join(process.cwd(), '..', '..', 'backend');
const php = new Set(readdirSync(BACKEND).filter((f) => f.endsWith('.php')));

function walk(dir, acc = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'vendor') walk(p, acc); }
    else if (/\.(php|js|html)$/i.test(e.name)) acc.push(p);
  }
  return acc;
}

const pairs = new Map();   // "file|action" -> [locations]
const files = new Set();
for (const f of walk(SITE)) {
  const txt = readFileSync(f, 'utf8');
  const rel = f.replace(SITE, '').replace(/\\/g, '/');
  // Match a backend filename, then look ahead up to 120 chars for action=.
  const re = /([A-Za-z0-9_]+\.php)([^'"`\n]{0,120})/g;
  for (const m of txt.matchAll(re)) {
    const file = m[1];
    if (!php.has(file)) continue;
    files.add(file);
    const tail = m[2] || '';
    const a = /[?&]action=([A-Za-z0-9_]+)/.exec(tail);
    const key = `${file}|${a ? a[1] : '(no action)'}`;
    if (!pairs.has(key)) pairs.set(key, []);
    if (pairs.get(key).length < 3) pairs.get(key).push(rel);
  }
}

console.log('== (file | action) pairs called by the shipped frontend ==');
for (const [k, locs] of [...pairs].sort()) {
  console.log(`  ${k.padEnd(52)} ${locs.join(', ')}`);
}
console.log(`\n${pairs.size} pairs across ${files.size} files`);
console.log([...files].sort().join(', '));
