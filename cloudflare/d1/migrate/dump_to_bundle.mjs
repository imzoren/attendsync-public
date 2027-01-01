#!/usr/bin/env node
/**
 * Convert a SQLite/D1 SQL dump (INSERT-format) into the JSON bundle expected by
 * build_d1_sql.mjs. Used for historical-compatibility rehearsal only.
 *
 * USAGE
 *   node dump_to_bundle.mjs --in=backup.sql --out=bundle.json [--persist=.d1tmp/dumpcheck]
 *
 * - Computes SHA-256 of the input file (recorded in meta).
 * - Loads the dump into a scratch local D1, reads all user tables, emits bundle.
 * - Never touches a remote database. Never invents data.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, dirname } from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = /^--([a-z-]+)(?:=(.*))?$/i.exec(a);
  return m ? [m[1].replace(/-/g, '_'), m[2] ?? true] : [a, true];
}));
const inPath = args.in;
const outPath = args.out || 'bundle.json';
const persist = args.persist || '.d1tmp/dumpcheck';
const config = args.config ? `--config=${args.config}` : '';
const db = args.db || 'attendsync-db';
if (!inPath) { console.error('usage: node dump_to_bundle.mjs --in=<dump.sql> [--out=bundle.json] [--persist=.d1tmp/dumpcheck] [--config=wrangler.toml] [--db=attendsync-db]'); process.exit(2); }

const WENV = { ...process.env, WRANGLER_SEND_METRICS: 'false' };
const buf = readFileSync(inPath);
const sha256 = createHash('sha256').update(buf).digest('hex');
console.log(`input: ${inPath}`);
console.log(`sha256: ${sha256}`);
console.log(`bytes: ${buf.length}`);

// Fresh scratch
try { rmSync(persist, { recursive: true, force: true }); } catch {}
mkdirSync(persist, { recursive: true });

function wrangler(cmdArgs, maxBuffer = 64 * 1024 * 1024) {
  const out = execFileSync(`npx --yes wrangler@4 ${cmdArgs}`, {
    encoding: 'utf8', shell: true, maxBuffer, env: WENV,
  });
  return out;
}
function q(sql) {
  const one = String(sql).replace(/\s*\n\s*/g, ' ').trim();
  const out = wrangler(`d1 execute ${db} --local --json ${config} --persist-to=${persist} --command "${one.replace(/"/g, '\\"')}"`);
  const i = out.indexOf('['); const j = out.lastIndexOf(']');
  if (i < 0 || j <= i) throw new Error(`unexpected wrangler output: ${out.slice(0, 300)}`);
  return JSON.parse(out.slice(i, j + 1))[0]?.results || [];
}

console.log('loading dump into scratch D1...');
wrangler(`d1 execute ${db} --local ${config} --persist-to=${persist} --file=${resolve(inPath)}`);
console.log('dump loaded');

const tables = q("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name").map(r => r.name);
console.log(`tables: ${tables.length}`);

const data = {};
const counts = {};
for (const t of tables) {
  const rows = q(`SELECT * FROM "${t}"`);
  data[t] = rows;
  counts[t] = rows.length;
  console.log(`  ${t}: ${rows.length}`);
}

const bundle = {
  meta: {
    source_engine: 'sqlite-d1-dump (historical compatibility test)',
    source_time_zone: 'utc',
    source_utc_offset: '+00:00',
    source_file: inPath,
    source_sha256: sha256,
    source_bytes: buf.length,
    generated_at_utc: new Date().toISOString(),
    note: 'Converted from a historical D1/SQLite dump for compatibility rehearsal. NOT a fresh MariaDB export. NOT authoritative for production migration. Datetime shift skipped (source_tz=utc).',
  },
  data,
};
mkdirSync(dirname(resolve(outPath)), { recursive: true });
writeFileSync(outPath, JSON.stringify(bundle));
console.log(`wrote ${outPath}`);
console.log(`total rows: ${Object.values(counts).reduce((a,b)=>a+b,0)}`);

// cleanup scratch
try { rmSync(persist, { recursive: true, force: true }); } catch {}
console.log('scratch cleaned');