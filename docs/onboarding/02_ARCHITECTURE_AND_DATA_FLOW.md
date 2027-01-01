# 02 — Architecture & Data Flow

How a request, a scan, an automation tick, and a Telegram message move through
the system. For file-level detail see the frontend (doc 03), backend (doc 04),
and database (doc 05) guides.

---

## 1. System diagram

```
                         ┌──────────────────────── CLOUDFLARE ────────────────────────┐
                         │                                                            │
  Admin/Teacher browser ─┼─▶ Worker attendsync-api ──▶ /api/*        → router.js     │
  Guard kiosk browser  ──┤        │                       /backend/*  → legacy.js   │
  Guardian (Telegram)  ──┼─▶      │                       /* (static) → Assets      │
                         │        ├── D1 attendsync-db (30 tables)                   │
                         │        ├── KV attendsync-api-state                        │
  Cron */1 ──────────────┼─▶      │   scheduled() → automation lease → runAutomation │
                         │        └── Outbound ──▶ Telegram Bot API (api.telegram.org)│
                         └────────────────────────────────────────────────────────────┘
```

One Worker, one database, one KV namespace. Staging is a structurally identical
second Worker (`attendsync-api-staging`) with its own D1/KV and **no cron**.

## 2. Request lifecycle (HTTP)

Entry: `cloudflare/api-worker/index.js` → `route()`:

1. **`/api/*`** → `src/router.js#handleApi` — auth modes per route
   (`public`, `login`, `logout`, `session-me`, `presence-heartbeat`, default
   session-required), CSRF enforced on mutations, handler dispatch by segment
   matching (`:id` params). Unknown API route → JSON 404; wrong method → 405.
2. **`/backend/*`** → `src/legacy.js#handleLegacy` — dispatches
   `<file>.php?action=…` to the same domain handlers, re-wrapping results in
   PHP-compatible envelopes. Unauthenticated endpoints are only `login.php`,
   `telegram_webhook.php`/`telegram_bridge.php` (webhook core), and
   `school_config_public.php` (branding only). Everything else requires a
   session; mutations require CSRF; GET on mutating actions → 405; Guard
   sessions are allow-listed to scanning/gate views.
3. **Everything else** → Workers Assets (`site/`, SPA fallback), except that
   `run_worker_first = true` in `wrangler.toml` guarantees `/api/*` and
   `/backend/*` hit the Worker before the SPA fallback can swallow them.

Every response passes through `harden()`: `nosniff`, `Referrer-Policy`,
`X-Frame-Options: SAMEORIGIN`, the frontend-compatible CSP,
`Permissions-Policy` (camera self-only), HSTS (HTTPS), and `no-store` on
HTML/API responses. `_headers` mirrors these for asset-served responses.

**Error model:** handlers return `{success:false, message}` via `fail()`;
uncaught handler errors are classified in `index.js` — genuine D1
quota/busy conditions → **503** `DB_TEMPORARILY_UNAVAILABLE` (+`Retry-After`),
SQL/programming errors → logged **500** with a generic message (no SQL or
data leakage). Unimplemented legacy actions return an honest **501**.

## 3. Frontend ↔ backend interaction

- The SPA (`site/index.html` + hash router) keeps the session cookie opaque;
  `sessionStorage.currentUser` is a UI cache revalidated via `/api/session`.
- `js/core/utils.js` patches `window.fetch` globally: it attaches
  `X-CSRF-Token` to mutations and self-heals a missing token once via
  `csrf_token.php`. Feature code just calls `fetch(..., {credentials:'include'})`.
- Most screens use the **legacy envelope** (`backend/*.php?action=…`); newer
  modules (handover, presence, guardian registration, messages internals)
  call `/api/*` directly. Both surfaces share handlers and auth — see doc 04.
- Presence: logged-in pages heartbeat (`POST /api/presence/heartbeat`) so the
  Users screen can show online/offline from `users.last_seen_at`.

## 4. Scheduled automation (cron)

```
Cron */1 (prod only) → index.js scheduled() → withAutomationLease (D1 lease)
  → integrations.runAutomation(env)
      ├─ morning/afternoon absent sweep (only after time-in window closes,
      │   only on verified school days, marker-versioned to avoid re-sweeps)
      ├─ half-day conversion (one-session attendance at day end)
      ├─ time-out reminders / missing-time-out alerts (staged windows)
      ├─ guardian notifications (Telegram, ledger-deduped, batched)
      └─ risk recomputation hooks (see risk.js)
  → KV cron:last_run recorded (changed runs + every 5th minute)
  → KV cron:heartbeat written every 5th minute (TTL 1 day)
```

Key invariants (all in `src/handlers/integrations.js` + `src/automation-lock.js`):

- **Single-flight:** a D1 lease row serializes ticks across isolates; a
  contended tick skips cleanly (next minute retries). The HTTP tick endpoint
  (`POST /api/automation/tick`, secret-gated) shares the lease.
- **Idempotent:** attendance has `UNIQUE(student_id, attendance_date, session)`;
  notification sends claim ledger rows (`INSERT … ON CONFLICT` upgrades
  failed→sent, never re-sends); repeated ticks are safe by design.
- **Time-gated:** outside configured windows a tick is a no-op
  (`skipped: not_due / non_school_day`) — calling every minute is intended.
- **Versioned markers:** absence sweeps are keyed to roster/config versions
  (`bumpAutomationVersions` in `src/cache.js`) so edits reopen the right sweeps
  without re-notifying.
- Settings driving all of it live in D1 `settings` (windows, thresholds,
  enable switches, calendar-verified flag) — see doc 05.

## 5. Attendance & QR data flow

1. Student card QR encodes a **signed** student identifier (see doc 06 —
   `signAttendanceQr`); scanner screens (Admin/Teacher SPA scanner, Guard
   dashboard, USB wedge) POST it to `/api/attendance/scan` (or the legacy
   `attendance_api.php` default POST, which accepts the signed payload and,
   during transition, legacy unsigned `student_id` — logged as a warning).
2. The scan handler resolves the student, checks the active session window
   from settings, and records time-in or time-out on the canonical daily
   record (`attendance` row per student/date/session), writing `scan_audit`.
   Duplicate scans are refused with typed messages; time-out closes the day.
3. Manual marks/edits (`attendanceMark`, legacy actions) update the same
   canonical rows and emit manual-change notifications (ledger-keyed per
   transition).
4. At window close the cron sweep marks un-scanned present-expected students
   **Absent**; at day end single-session records become **Half-Day**;
   missing time-outs produce reminders/alerts in their configured stages.
5. `mergeDailyStatus` (ported from the PHP logic) merges morning+afternoon
   into the daily status used by SF2/SF4/exports — session-finalized Absent
   visibility follows the Dec-2026 fix (see git history `e3e3523`).

## 6. Telegram & notification flow

```
Guardian phone ──▶ Telegram ──POST /api/telegram/webhook──▶ integrations.telegramWebhook
                                                              ├─ /start <token> → linkGuardian (kind: link token → guardian chat id)
                                                              ├─ inbound msg → message_log (+ messages thread)
                                                              └─ dedupe via KV tg:seen:<update_id> (24h)
Worker ──▶ api.telegram.org (notify.js) ──▶ guardian chats
```

- Outbound sends go through `src/notify.js`: per-type templates from
  `settings` (`telegram_*_message`, placeholders substituted, HTML-escaped),
  recipient resolution via `student_guardians` links, batched claiming to
  respect D1 query caps (`batchClaimNotifications` etc.).
- Every send lands in `attendance_notification_logs` (dedup ledger) and
  guardian↔admin chat history panes read/write `message_log`.
- The retired bridge Worker is **not** in this path (its drain code in
  `telegramPollBridge` is a no-op in production because `BRIDGE_SECRET` is unset).
- SMS: `sendSms` + Semaphore provider config exist but is **unconfigured**
  (no provider keys) — parents must not be promised SMS.

## 7. Reports & exports flow

- SF2/SF4 screens read canonical attendance (`attendanceMatrix`, `reportSf2`,
  `reportSf4`) and render **official DepEd workbooks** generated in-Worker
  from embedded templates (`src/xlsx-templates.js` base64 templates +
  `src/template-xlsx.js` renderers on a dependency-free XLSX/ZIP engine in
  `src/xlsx.js`). SF4 snapshots persist to `sf4_snapshots`.
- CSV exports use the same `csvCell` formula-injection neutralization for
  legacy and `/api` export paths.
- Imports (students/users/calendar/photos) validate in-memory, then batch
  insert (40/chunk) with `import_history`/`import_errors` bookkeeping;
  teacher imports become approval requests instead of direct inserts.

## 8. Caching & versioning

- **Settings:** `settingsMap` caches per-isolate (invalidated on save);
  scheduled/automation reads use fragment caches (`attendanceSettingsMap`).
- **Dashboard/cache versions:** KV `attendance:ver` is bumped on roster/
  attendance changes so cached aggregates invalidate (`src/cache.js`).
- **Assets:** JS/CSS are cacheable at the edge — hence manual `?v=` busting
  in `index.html` (doc 03). HTML/API responses are `no-store`.
- **School config (public):** `/api/school-config` and
  `school_config_public.php` return branding only (`Cache-Control:
  public, max-age=300` on the legacy public path).

## 9. Observability & quotas

- Workers Observability is enabled (logs persisted). Handlers log
  `[scheduler]`, `[api]`, `[legacy]`, `[auth]` prefixed lines.
- D1 row-read/write consumption is metered in-isolate (`src/metrics.js`,
  KV keys `metrics:d1:…`, 35-day TTL) with a 4.5M-row warning threshold;
  the automation status endpoint surfaces heartbeat/last-run/last-error.
- Free-tier discipline is a design constraint: batched queries, bounded
  selects, 50-query-per-request awareness in cron/import paths. Check
  `metrics`/`providerMeterPeek` before adding chatty queries.
