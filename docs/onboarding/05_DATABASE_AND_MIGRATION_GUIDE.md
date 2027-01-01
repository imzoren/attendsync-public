# 05 — Database & Migration Guide

One D1 (SQLite) database per environment is the **only** persistent store
(plus KV for ephemeral state, §5). Canonical schema:
`cloudflare/d1/schema.sql` (29 `CREATE TABLE`s). Two tables are created
lazily at runtime and are not in `schema.sql`, following the repo precedent:
`automation_lock` (live) and — on PR #1's branch — `student_id_counters`.
Live production currently has 30 tables (29 + `automation_lock`).

---

## 1. Table inventory by domain

| Domain | Tables | Purpose / key constraints |
|---|---|---|
| Identity | `users` | Accounts. `username UNIQUE`, bcrypt `password` (`$2y$…` hashes verify via bcryptjs), `role` ∈ Administrator/Teacher/Guard, teacher `grade`+`section` scoping, `last_login`, `last_seen_at` |
| Identity | `guardians` | Guardian directory (deduped by phone/token). `telegram_token`/`telegram_chat_id` unique, `telegram_status` Pending/Linked |
| Identity | `students` | Learner registry. `student_id UNIQUE` (`STU-YYYY-NNNNNN`), `school_id UNIQUE` (LRN-style), `qr_code UNIQUE` (`QR-YYYY-NNNNNN`), grade/section, guardian snapshot fields, `telegram_*`, `photo` (files-table key), `status`, `enrollment_type` |
| Identity | `student_guardians` | M:N links with `relationship`, `is_primary`, `notifications_enabled`; `UNIQUE(student_id, guardian_id)` |
| Identity | `guardian_registration_tokens` | Signed one-time linking tokens (used/revoked/expiry tracked) |
| Attendance | `attendance` | Canonical record per student/day/session: `UNIQUE(student_id, attendance_date, session)`; status, time_in/out, scan source, excuse-proof refs, `updated_by` |
| Attendance | `attendance_notification_logs` | Send ledger; `UNIQUE(student_id, notification_type, attendance_date)` — the dedupe backbone (§06/02 flows) |
| Attendance | `scan_audit` | Every scan attempt (accepted/refused/manual) with actor + result |
| Calendar/settings | `school_calendar` | Per-date `day_type` (school_day/weekend/holiday…), import source/review flags |
| Calendar/settings | `settings` | Key/value config (`time_in_*`, `late_threshold`, toggles, `telegram_*_message` templates, `school_year`…) upserted by `setting_key` |
| Workflow | `approval_requests` | Teacher registration/edit/drop requests (`request_data` JSON), batch ids, review trail |
| Workflow | `request_logs` | Append-only request audit (`created/approved/…` actions) |
| Workflow | `notifications` | In-app notifications per user (approvals etc.), read state |
| Workflow | `learner_status` | Per-student/school-year status rows read by SF4 paths |
| Imports | `import_history` / `import_errors` | Import sessions (totals, status incl. `Pending Approval`) + per-row errors for fix-ups |
| Messaging | `message_log` | Guardian↔admin chat history (`direction` in/out, Telegram ids, unsend fields) |
| Messaging | `message_unsend_audit` | Unsend audit trail (renamed by 20261215 migration) |
| Risk | `risk_alerts`, `risk_interventions`, `student_risk_cache` | Computed risk levels/alerts/interventions + per-student metric cache |
| Reports | `sf4_snapshots` | Finalized SF4 monthly snapshots (generator/adviser, registered M/F, NLPA…) |
| Files | `files` | Uploaded blobs (`key`, content_type, size cap 1.5 MB on D1 path) — photos, excuse proofs, attachments |
| Ops | `handover_state` | Handover/reset state machine rows (D1 side; KV holds artifacts) |
| Ops | `session_revocations` | Revocation store in schema (runtime checks use KV keys — doc 06) |
| Legacy/dead | `abc`, `webrtc_participants`, `webrtc_sessions`, `webrtc_signals` | Historical tables (empty in prod; `abc` is a stub). Do not build on them; removal would be a reviewed migration |

Indexes exist on hot paths (students grade/section/status; attendance
date/student lookups added by `20261106_attendance_lookup_indexes`).

**Relationships (simplified):** `users (teacher) → approval_requests → students`;
`students ↔ student_guardians ↔ guardians`; `students → attendance →
attendance_notification_logs`; `students → scan_audit`; `guardians →
message_log`; `students → student_risk_cache → risk_alerts/interventions`.

## 2. Canonical-data rules the code relies on

- One attendance row per (student, date, session) — the UNIQUE triple is the
  idempotency backbone for scans **and** cron sweeps. Never insert duplicates;
  upsert by the triple.
- `mergeDailyStatus` semantics: missing ≠ Absent until the session is
  finalized (time-in window closed on a verified school day). Morning/
  afternoon columns (`morning_status`/`afternoon_status`) feed SF2/SF4 merges.
- Notification ledger: claim-then-send (`INSERT … ON CONFLICT` upgrades
  failed→sent; sent rows are never downgraded/re-stamped; `resend_count`
  tracks retries; marker retention pruned by cron).
- `settings.school_calendar_status = verified` gates absence automation —
  an unverified calendar means **no auto-absent marking** (by design).
- Timestamps: D1 stores UTC text; Manila wall-clock is computed in code
  (`manilaNow`, fixed +08:00 session semantics ported from PHP). Dates are
  `YYYY-MM-DD` Manila dates in attendance/calendar rows.

## 3. Migrations — conventions (follow exactly)

Location: `cloudflare/d1/migrations/` — **dated, append-only, idempotent**
files named `YYYYMMDD_<snake_name>.sql`, each with a header block:
WHY / SCOPE / SAFETY / RUN command (template: any Dec-2026 file).

```sql
-- header … WHY (bug/feature), SCOPE (tables touched), SAFETY (idempotent?),
-- RUN: npx wrangler d1 execute <db> --remote --file=...
CREATE TABLE IF NOT EXISTS …;
INSERT … ON CONFLICT … DO UPDATE …;   -- backfills must never lower correct values
```

Rules:

1. **Never edit an applied migration.** Add a new dated file instead.
2. Apply **local first** (`--local`), validate, then staging, then production
   (owner-approved, after backup — doc 08). Production application is an
   owner operation; PRs carry the file only.
3. Keep statements small: Wrangler/`d1 execute --file` rejects oversized
   single statements (`SQLITE_TOOBIG` seen on bulk exports). Chunk data
   backfills if needed.
4. Runtime-only tables (`automation_lock`, PR#1 `student_id_counters`) are
   *also* lazily created by code (`CREATE TABLE IF NOT EXISTS` on first use),
   so a database built purely from `schema.sql` still boots; the migration
   file remains the explicit, reviewable path for existing databases.
5. `schema.sql` is the fresh-install baseline — update it **only** for base
   schema changes meant for new databases, and mirror them in a migration
   for existing ones. (Current precedent: `automation_lock` exists only as
   migration + runtime-create, not in `schema.sql`.)

**Migration history (applied, in order):**
`004-calendar-import-source` · `005-calendar-review-required` ·
`20261105_quota_optimization` · `20261106_attendance_lookup_indexes` ·
`20261106_guardian_registration_tokens` · `20261108_approval_requests_transfer` ·
`20261109_approval_requests_transfer_d1` · `20261109_request_logs_fk_repair` ·
`20261124_handover_state_d1` · `20261124_message_log_parity` ·
`20261128_import_history_status_check_repair` ·
`20261129_risk_insufficient_data_check` · `20261201_user_last_seen_at` ·
`20261215_automation_lock` · `20261215_message_unsend_audit_rename` ·
`20261220_guardian_notification_link_repair` ·
`20270101_student_id_counter` (**PR #1 — applied to staging only, NOT production**)

## 4. Seed data (`cloudflare/d1/seed.sql`) — TEST ONLY

Seeds 3 test users (Admin/Teacher/Guard with the published test-seed hash),
default attendance settings, and a Sep–Nov 2026 `school_day` calendar marked
verified for dev/tests. Used by the local-suite runner and disposable local
DBs. **Never apply to production**: production login explicitly refuses
accounts still carrying the seed hash (doc 06). Production/staging databases
have evolved well beyond the seed (real joins/imports) — treat `seed.sql` as
a fixture definition, not a restore source for them.

## 5. KV (`APP_KV`) — what lives there and why

KV is for **ephemeral coordination**, never the system of record:

| Key pattern | Purpose | TTL/behavior |
|---|---|---|
| `cron:heartbeat` | Last cron firing proof (written every 5th minute) | 1 day |
| `cron:last_run` | Last meaningful/periodic automation result snapshot | 1 day |
| `cron:last_error` | Last automation failure summary | 1 day |
| `cron:automation:lock` | Legacy lock *read* by status endpoint (`running` flag) | lease in D1 is authoritative |
| `attendance:ver` (+ automation sweep markers) | Cache/version + already-swept markers per roster/config version | versioned keys |
| `rl:login:<ip>:<username>` | Login failure counter (throttle) | window seconds |
| `sess:revoked:<uid>[:<jti>]` | Session revocation epoch/per-token | session TTL |
| `tg:seen:<update_id>` | Telegram update dedupe | 24 h |
| `tg:link_attempts` | Guardian linking attempt log (debug/status) | — |
| `metrics:d1:…` | Row-read/write meters by day/kind/provider | 35 days |
| `diag:msg:…` | Messenger diagnostics (best-effort, 10 min) | 600 s |
| `handover:*` | Backup artifacts/audit/run/checklist/reset lock/test-data approvals | artifact-dependent; backup JSON in KV (see handover limits) |
| SF2-reset lock key | Single-flight reset lock | 900 s |

Staging KV (`APP_KV_STAGING`) holds the same key families in isolation —
including stale November `handover:*` test artifacts (cleanup candidate,
doc 09). The deleted legacy bridge namespace is gone; nothing references it.

## 6. Working with D1 safely

- Always use prepared statements (`.prepare().bind()`) — no string-built SQL
  with user values (identifier interpolation only for generated placeholder
  lists / fixed column sets).
- Respect subrequest/query budgets: batch reads/writes (`db.batch`,
  chunked IN-lists ~40–90), avoid per-row loops over large sets
  (importer/risk paths are the reference implementations).
- Read-only inspection: Cloudflare MCP `d1_query` (SELECTs), or
  `wrangler d1 execute <db> --remote --command "SELECT …"` (owner session).
- Writes to staging/production D1 require the approvals in doc 11; local
  `--local` experiments need none.
