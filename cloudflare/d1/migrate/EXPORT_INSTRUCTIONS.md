# Production data migration â€” MariaDB â†’ Cloudflare D1

This is the **exact, tested** procedure for moving real AttendSync data from the
production MariaDB instance into the Cloudflare D1 database `attendsync-db`.

> **Status of this migration in this environment:** the pipeline was executed and
> verified end-to-end against the local MariaDB test instance
> (`attendsync_test`, MariaDB 12.3.2) â€” 177 rows across 23 tables exported,
> converted, imported into a clean scratch D1, and reconciled
> **23/23 table counts match, 177/177 rows, 0 foreign-key violations,
> 0 NOT NULL / UNIQUE / CHECK violations, time-zone shift spot-check OK**
> (see `out-test2/import_report.json` and `out-test2/import_verification.txt`).
>
> **It has NOT been run against production** because the production MariaDB is not
> reachable from this environment and no production export has been supplied.
> Until that is done, `attendsync-db` contains **synthetic seed data only** and
> must not be treated as production. No record was ever fabricated to make counts
> match, and the production database was never written to.

---

## 0. Preconditions

* [ ] A verified backup of the production MariaDB database exists (independent of this migration).
* [ ] Cloudflare API token with `D1:Edit` (already available in this environment).
* [ ] The D1 database `attendsync-db` exists (`<production-d1-database-id>`).
* [ ] Node 18+ and (for the exporter) PHP CLI.
* [ ] **Decide the destination.** The deployed `attendsync-db` currently holds the
      synthetic seed set (20 students, 3 users, â€¦). Importing real data with
      `INSERT OR REPLACE` **replaces matching primary keys but leaves every seed
      row behind**, which would mix phantom seed students with real students.
      Choose one:
      * **Preferred â€” a dedicated database:** create `attendsync-prod`, apply
        `schema.sql` + `import.sql`, then repoint the `DB` binding in
        `cloudflare/api-worker/wrangler.toml` and redeploy. The seed database
        stays intact as a rollback target.
      * **In place:** first remove the seed data (Section 4a), then import.

---

## 1. Freeze writes and export the source (read-only)

The migration is a **copy**: nothing here writes to, or deletes from, the source.

```bash
cd cloudflare/d1/migrate

# Option A â€” the provided read-only exporter (preferred)
mkdir -p out
php export_source.php \
    --host=<prod-db-host> --port=3306 --user=<user> --pass=<pass> --db=<dbname> \
    --out=out/attendsync_export.json
```

The exporter prints per-table row counts to stderr, writes the bundle to `--out`,
and issues **only** `SELECT` statements. It reports
`WROTE â€¦ (177 rows across 23 tables)` at the end.

**Option B â€” no PHP CLI:** use phpMyAdmin â†’ *Export* â†’ *JSON* per table and
assemble a bundle with the same shape:

```json
{ "meta": { "source_engine": "â€¦", "source_time_zone": "â€¦", "source_utc_offset": "+08:00" },
  "data": { "users": [ { "id": 1, "username": "â€¦", "created_at": "2026-01-01 08:00:00" } ] } }
```

> **The bundle contains personal data** (names, guardian phone numbers, bcrypt
> password hashes). Transfer it over TLS/SSH, never commit it, and delete it after
> a verified import (the previous run's bundle was deleted immediately).

---

## 2. Convert to D1 SQL + verify

```bash
node build_d1_sql.mjs --in=out/attendsync_export.json --out-dir=./out
```

| Output | Purpose |
|---|---|
| `out/import.sql` | Idempotent `INSERT OR REPLACE` script (`PRAGMA foreign_keys=OFF` guarded) |
| `out/import_report.json` | Row counts, normalization counters, FK / NOT NULL / UNIQUE / CHECK violations |

The converter **exits non-zero if any FK, NOT NULL, UNIQUE or CHECK violation
exists** â€” do not proceed past a non-zero exit. Review `import_report.json`
instead of assuming.

### Conversions applied (and why)

| Source (MariaDB) | Target (D1/SQLite) | Reason |
|---|---|---|
| `datetime` columns (`created_at`, `updated_at`, `last_login`, `scanned_at`, `sent_at`, â€¦) | shifted **âˆ’08:00** to UTC | The legacy app records Manila wall-clock time; D1/SQLite `CURRENT_TIMESTAMP` is UTC. Without this, "today" is off by 8 hours. |
| `date` columns (`attendance_date`, `birthdate`, `calendar_date`, `effective_date`) | unchanged | Date-only values carry no time-zone. |
| `0000-00-00` / `0000-00-00 00:00:00` | `NULL` | MySQL "zero date" is invalid in SQLite. |
| `attendance.scanner_source` `auto_check` | `system` | Canonical Worker value; the QR filter uses `scanner_source <> 'system'`, so the legacy value would mis-flag auto-marked absences. |
| `attendance_notification_logs.notification_type` `absent_notification` | `absent` | Canonical value used by the cron's "already sent?" check; the legacy value would cause duplicate guardian messages. |
| enum-derived text with different casing (`'pending'`) | canonical casing (`'Pending'`) | MySQL ENUM comparisons are case-insensitive, SQLite `CHECK`s are not â€” without this the import aborts mid-file. |
| `enum('a','b')` | `TEXT` + `CHECK` | Converted in `cloudflare/d1/schema.sql`. |
| `decimal(p,s)` | `REAL` | SQLite has no fixed-point type. |
| `int AUTO_INCREMENT` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Schema-side; **explicit ids are preserved** so relationships hold. |
| `ON UPDATE CURRENT_TIMESTAMP` | `AFTER UPDATE` trigger | SQLite has no column-level equivalent. |
| `GET_LOCK()` | KV lock in the Worker's `scheduled()` handler | D1 has no advisory locks. |

The UNIQUE pre-flight covers the two `attendance_notification_logs` indexes as
well as every table-level constraint, because `INSERT OR REPLACE` *silently
collapses* a unique clash â€” a clash is therefore reported as a blocking error,
never a warning.

---

## 3. Clean staging import (mandatory gate)

**Run from `cloudflare/api-worker`** (that is where `wrangler.toml` and the D1
binding live). This applies the schema and `import.sql` to a throwaway **local**
D1 and reconciles it â€” it never touches a remote database.

```bash
cd cloudflare/api-worker
node ../d1/migrate/verify_import.mjs \
  --report=../d1/migrate/out/import_report.json \
  --sql=../d1/migrate/out/import.sql \
  --schema=../d1/schema.sql \
  --bundle=../d1/migrate/out/attendsync_export.json \
  --persist=./.d1tmp/importcheck
```

Expected output (from the verified run):

```
count reconciliation: 23/23 tables match
rows: expected 177, imported 177
PRAGMA foreign_key_check violations: 0
shift spot-check attendance.created_at id=38121: source 2026-10-17 10:17:59 -> D1 2026-10-17 02:17:59 (expected 2026-10-17 02:17:59) OK

STAGING IMPORT VERIFIED
```

The script exits non-zero on any count mismatch, FK violation, or shift mismatch.
Delete `./.d1tmp/importcheck` afterwards.

> This scratch import is also what proves the CHECK pre-flight list is complete:
> SQLite enforces every real `CHECK` during this run.

---

## 4. Apply to the deployed D1

Only after Section 3 prints `STAGING IMPORT VERIFIED`.

```bash
cd cloudflare/api-worker

# 4a. Only if importing IN PLACE over the synthetic seed set: remove the seed
#     rows first (order: children before parents). Confirm the target really is
#     seed data before running this â€” it is destructive.
#     Prefer the dedicated-database option in Section 0 instead.

# Fresh/dedicated target: schema, then data
npx --yes wrangler@4 d1 execute attendsync-db --remote --file=../d1/schema.sql -y
npx --yes wrangler@4 d1 execute attendsync-db --remote --file=../d1/migrate/out/import.sql -y
```

`import.sql` upserts by primary key, so it is safe to re-run. **Never** run
`schema.sql` against a database holding data you intend to keep â€” it drops tables.

---

## 5. Reconcile the deployed target (mandatory)

```bash
# Per-table counts â€” replicate the single-row query emitted by verify_import.mjs
# against --remote and diff against import_report.json.

# Referential integrity â€” must be empty
npx --yes wrangler@4 d1 execute attendsync-db --remote --command="PRAGMA foreign_key_check" --json

# Spot-check the shift on a row you can independently verify
npx --yes wrangler@4 d1 execute attendsync-db --remote \
  --command="SELECT id, attendance_date, created_at FROM attendance ORDER BY id LIMIT 3" --json

# Canonical value census â€” must show only system/qr/manual/laptop/fingerprint,
# and only the canonical notification types
npx --yes wrangler@4 d1 execute attendsync-db --remote \
  --command="SELECT scanner_source, COUNT(*) n FROM attendance GROUP BY scanner_source" --json
npx --yes wrangler@4 d1 execute attendsync-db --remote \
  --command="SELECT notification_type, status, COUNT(*) n FROM attendance_notification_logs GROUP BY notification_type, status" --json
```

Sign-off checklist:

* [ ] Every table's D1 count equals `import_report.json`'s `emitted_rows`.
* [ ] `PRAGMA foreign_key_check;` returns nothing.
* [ ] `import_report.json` shows 0 FK / 0 NOT NULL / 0 UNIQUE / 0 CHECK violations.
* [ ] `normalizations` in the report is understood (each rewrite is listed).
* [ ] A spot-checked `created_at` equals its source value minus 8 hours.
* [ ] A spot-checked `attendance_date` is byte-identical to the source.
* [ ] No `scanner_source = 'auto_check'` and no
      `notification_type = 'absent_notification'` rows exist.
* [ ] `students.student_id`, `students.qr_code` and `attendance` relationships match the source.
* [ ] Password hashes are byte-identical (bcrypt `$2y$â€¦` â€” verified compatible by `bcryptjs`).
* [ ] The export bundle (and `import.sql`, which also contains personal data) has been securely deleted.

---

## 6. Rollback

Nothing in production was modified by this procedure, so rollback is simply:
do not switch traffic (or repoint the `DB` binding back to the previous
database). To discard the migration target entirely:

```bash
npx --yes wrangler@4 delete --name attendsync-api
npx --yes wrangler@4 d1 delete attendsync-db
```

---

## Known blockers to completing this migration

| Blocker | Impact | Owner action |
|---|---|---|
| Production MariaDB not reachable from this environment | Real data not migrated; D1 holds seed data only | Provide a production export (Section 1) |
| R2 not enabled (Cloudflare error 10042) | Uploads fall back to a size-capped D1 BLOB store | Enable R2 on the account |
| No Cloudflare zone on the account / token has `zone:read` only | Cannot attach a custom domain or switch traffic | Add the domain as a zone and grant `zone:edit` |
