# 10 — Backup and Restore Guide

## What must be backed up
1. **D1 database** (all school data + photo blobs) — primary backup.
2. **Worker code + config** — git repository + wrangler configs/secrets
   inventory (document 09). Secrets themselves are re-created in
   Cloudflare, never exported into files.
3. **KV** (`APP_KV`) — daily markers (absence done-flags, attendance
   version, cron heartbeat). KV is *reconstructible*: markers regenerate
   on use; a KV loss does not lose attendance records. Do not hand-restore
   KV except via the Handover migrate tool.

## Creating a database backup (Administrator, developer-assisted)
```
npx wrangler@4 d1 export attendsync-db --remote --output=attendsync-backup-YYYY-MM-DD.sql
```
Store the file **encrypted, off the dev machine** (school safe/storage),
never in git. Verify: file opens, contains `CREATE TABLE` for all tables,
and ends cleanly. In-app alternatives (no wrangler needed):
Settings → Backup (ZIP download) and Handover backup artifacts
(create → verify → download). Prefer wrangler export for full fidelity.

**Known limitation (measured in drill, Dec 2026):** very large photo BLOB
inserts (>~1 MB single statements) can exceed local import statement
limits. For restore, import in parts or migrate photos to R2 first
(planned). Non-photo data restores cleanly (drill-verified).

## Restore drill (done Dec 2026 on an isolated local copy — repeat per term)
1. Export production D1 (above).
2. Import into an **isolated** target (local D1 or a scratch staging DB):
   `wrangler d1 execute <db> --local --persist-to=<dir> --file=<dump>`
   (exclude oversized `files` BLOB inserts locally if needed; count them).
3. Verify: table count (29 + sqlite_sequence), users/students/guardians/
   calendar/settings counts, `PRAGMA foreign_key_check` = 0 violations.
4. Boot the Worker against the restored DB (`wrangler dev --local`) and
   confirm `/api/health` → `d1:true`, then sign in and spot-check.

## Restoring production (owner-approved only — destructive)
1. Announce downtime; stop gate scanning reliance (paper log).
2. Export a fresh pre-restore backup of current production.
3. Import the chosen dump into production D1 (`--remote --file=...`).
4. Re-apply schema migrations newer than the dump (document 09), if any.
5. Verify counts + FK check + health + login + one scan on a test card.
6. Re-verify school calendar if the dump predates verification.

## Worker rollback
Cloudflare dashboard → Workers → `attendsync-api` → Deployments → roll
back to previous version (keeps data; only code/assets revert). Data
rollback = database restore above.

## Schedule recommendation
Weekly export (first school day) + month-end export retained per school
records policy (document 12). RPO target ≤ 1 school day; RTO target ≤ 1
school day with developer assistance (document 13).
