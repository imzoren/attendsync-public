#!/usr/bin/env python3
"""
Full D1 dump restore INCLUDING photo/file BLOBs (stabilization 2026-12-15).

Why: `wrangler d1 execute --local --file=<dump>` fails on dumps whose
`files.data` BLOB inserts are single huge statements (SQLITE_TOOBIG).
This script restores in two phases against a plain SQLite database file:
  1. executescript() every non-`files` line of the wrangler dump;
  2. inserts `files` rows with PARAMETERIZED byte values parsed from the
     X'<hex>' literals (no statement-length limit, no string escaping).
Then verifies: per-table counts, foreign_key_check, blob sha256 + size vs
the dump hex, and student photo reference integrity.

Usage:
  python restore-dump-with-photos.py <dump.sql> <out.sqlite>
Prints a JSON verification summary. The output .sqlite can be copied into a
Miniflare persist dir (v3/d1/<db>/…/*.sqlite) or attached with sqlite3.
"""
import hashlib, json, re, sqlite3, sys

FILES_RE = re.compile(
    r"^INSERT INTO \"files\" \([^)]*\) VALUES\('([^']*)','([^']*)',(\d+),X'([0-9a-fA-F]+)',(NULL|\d+),'([^']*)'\);?\s*$"
)

def main():
    if len(sys.argv) != 3:
        print(__doc__); return 2
    dump_path, out_path = sys.argv[1], sys.argv[2]
    lines = open(dump_path, encoding="utf-8", errors="ignore").read().splitlines()
    file_rows, sql_lines, unparsed = [], [], 0
    for ln in lines:
        if ln.startswith('INSERT INTO "files"'):
            m = FILES_RE.match(ln)
            if not m:
                unparsed += 1
                continue
            key, ct, size, hexdata, uploaded_by, created = m.groups()
            file_rows.append((key, ct, int(size),
                              bytes.fromhex(hexdata),
                              None if uploaded_by == "NULL" else int(uploaded_by),
                              created))
        else:
            sql_lines.append(ln)
    db = sqlite3.connect(out_path)
    db.executescript("\n".join(sql_lines))
    db.executemany(
        'INSERT INTO "files" ("key","content_type","size","data","uploaded_by","created_at") VALUES (?,?,?,?,?,?)',
        file_rows)
    db.commit()

    def q(sql):
        return db.execute(sql).fetchone()[0]

    tables = [r[0] for r in db.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]
    counts = {t: q(f'SELECT COUNT(*) FROM "{t}"') for t in tables}
    fk = q("SELECT COUNT(*) FROM pragma_foreign_key_check")
    broken = q("SELECT COUNT(*) FROM students s WHERE s.photo IS NOT NULL AND s.photo<>'' "
               "AND NOT EXISTS (SELECT 1 FROM files f WHERE f.key = s.photo)")
    # blob integrity: size column matches actual bytes, sha per row recorded
    bad_size = 0
    hashes = {}
    for key, size, data in db.execute('SELECT "key", size, data FROM "files"'):
        if len(data) != size:
            bad_size += 1
        hashes[key] = hashlib.sha256(data).hexdigest()
    # source-side hashes from the dump hex (independent recompute)
    src_hashes = {k: hashlib.sha256(b).hexdigest()
                  for (k, _c, _s, b, _u, _cr) in file_rows}
    mismatched = [k for k in src_hashes if hashes.get(k) != src_hashes[k]]
    summary = {
        "tables": len(tables),
        "counts": counts,
        "fk_violations": fk,
        "broken_photo_refs": broken,
        "files_rows": len(file_rows),
        "files_unparsed_lines": unparsed,
        "files_bad_size": bad_size,
        "files_hash_mismatches": mismatched,
        "ok": fk == 0 and broken == 0 and bad_size == 0 and not mismatched and unparsed == 0,
    }
    print(json.dumps(summary, indent=2))
    return 0 if summary["ok"] else 1

if __name__ == "__main__":
    sys.exit(main())
