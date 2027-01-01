# 04 — Backend & API Guide

The backend is a single Cloudflare Worker (`cloudflare/api-worker/`, entry
`index.js`, ~15.4k LOC in `src/`). One deployment serves **four** surfaces:
modern JSON API, legacy PHP-shaped adapter, scheduled automation, and static
assets. This guide maps every module and route. **Current branch note:**
this repo's `fix/student-id-race` branch (PR #1, open) changes allocation in
`academic.js`/`workflow.js`/`reports.js` — described where relevant; `main`
behavior is noted as differing there.

---

## 1. Entry point (`index.js`)

- `fetch` → `route()` then `harden()` (security headers, §06):
  - `/api/*` → `handleApi` (`src/router.js`)
  - `/backend/*` → `handleLegacy` (`src/legacy.js`); unknown legacy file →
    JSON 404 (never SPA fallback)
  - else → `env.ASSETS.fetch` (SPA fallback; `run_worker_first` protects APIs)
- `scheduled(event)` → `automationTick` (lease-guarded `runAutomation` +
  optional bridge drain; heartbeat/last_run KV writes) — `src/automation-lock.js`,
  `src/handlers/integrations.js`.
- Unhandled errors: D1 quota/busy/lock classes → **503**
  `DB_TEMPORARILY_UNAVAILABLE` + `Retry-After: 300`; concrete SQL/programmer
  errors → logged **500** generic. (`isDbUnavailable` regexes — read before
  classifying new errors.)

## 2. Router (`src/router.js`) — modern `/api/*`

Route table: `route(method, path, handler, auth)` with `:param` segments.
Auth modes:

| Mode | Meaning |
|---|---|
| `'public'` | No session (health, school-config, address data, Telegram webhook, automation tick*, guardian-registration) |
| `'login'` / `'logout'` | `src/auth.js` handlers |
| `'session-me'` | `GET /api/session` |
| `'presence-heartbeat'` | `POST /api/presence/heartbeat` |
| default | Session required; mutations additionally require CSRF (enforced in `handleApi`) |

\* `POST /api/automation/tick` is public-transport but secret/lease-gated in
the handler; production currently has **no `CRON_SECRET` set**, so HTTP ticks
fail closed — the native cron is the supported trigger.

Conventions: handlers receive `(env, session, {params, url, request})`;
return `ok(data)` / `fail(message, status)` / `json(...)` from `core.js`;
unknown path → 404 JSON; wrong method → 405 with `Allow`.

## 3. Legacy adapter (`src/legacy.js`) — `/backend/*.php`

The shipped frontend was built against PHP endpoints; `handleLegacy`
re-implements them against D1/KV with PHP-compatible envelopes. Mechanics:

- Unauthenticated: `login.php` (reshaped to `{data:{user+full_name, csrf_token}}`,
  both session cookies forwarded), `telegram_webhook.php`/`telegram_bridge.php`
  (both route to the Telegram webhook core), `school_config_public.php`
  (GET-only branding, `public, max-age=300`).
- All other files: session required (401), CSRF on mutations (403),
  **mutating actions via GET → 405** (explicit `LEGACY_MUTATING_ACTIONS` set —
  a GET must never execute a state change), Guard allow-list
  (`guardLegacyAllowed`) → 403 outside scanning/gate views.
- Dispatches on `<file>` then `?action=`; unknown (file,action) → honest
  **501** via `notImplemented` (never fake success). 84 frontend-called
  (file,action) pairs covered, 0 gaps (`cloudflare/LEGACY_ENDPOINT_MATRIX.md`).
- Files implemented: `login`, `logout`, `csrf_token`, `students`,
  `student_stats`, `student_api`, `attendance_api`, `attendance_log`,
  `attendance_stats`, `notifications_api`, `risk_api`, `approval_api`,
  `settings_api`, `user_api`, `register_student`, `import_students`,
  `recent_imports`, `telegram_api`, `messaging_api`, `serve_photo`,
  `serve_qr`, `export_students`, `excel_export`, `school_config_public`,
  `sf2_excel_export`, `sf4_snapshot_api`, `sf4_config_api`, `attendance_auto_check`
  (compat shim — never schedule alongside canonical cron).

**Contract warning:** legacy response *shapes* (field names, nesting, CSV
headers, download filenames) are consumed by shipped JS and contract tests.
Change them only with paired frontend+test updates.

## 4. Module inventory (`src/`)

| File | Role |
|---|---|
| `core.js` | DB helpers (`all/one/run` + `*WithMeta`), envelope helpers, session sign/read/revoke, cookies (`as_session`/`__Host-as_session`, 8 h TTL), CSRF helpers, validation (school-id/name/phone/enrollment), time (Manila), settings cache, provider metering, CSV injection guard |
| `auth.js` | `handleLogin` (throttle, bcrypt, prod seed-refusal), `handleLogout`, `handleSessionMe`, `handlePresenceHeartbeat` |
| `router.js` | `/api/*` table + `handleApi` auth/CSRF gate |
| `legacy.js` | `/backend/*` adapter (above) |
| `attendance.js` | Canonical attendance engine: windows, finalize, school-calendar cache, daily merge, session states |
| `risk.js` | Risk metrics/classification, cache upserts, alert sync (`bulkPersistRisk`) |
| `notify.js` | Telegram API client, SMS client (unconfigured), templates rendering, notification ledger + batched notify/claim/converge |
| `guardian.js` | Guardian resolution/linking, registration tokens (issue/revoke/complete) |
| `cache.js` | Attendance/automation version bumps (`attendance:ver`, sweep markers) |
| `calendar-control.js` | Calendar verification gating for automation |
| `automation-lock.js` | D1 lease (`automation_lock`, lazy-create, conditional acquire/renew/release) |
| `storage.js` | File storage: R2 `env.FILES` if bound else D1 `files` BLOB (caps in `LIMITS`) |
| `xlsx.js` | Dependency-free ZIP/XLSX/CSV read+write engine |
| `template-xlsx.js` + `xlsx-templates.js` | Official SF2/SF4 workbook rendering from embedded base64 templates |
| `sf2-roster.js` | Canonical SF2 roster ordering/grouping |
| `templates.js` | Telegram message template catalog, placeholder substitution/validation, HTML escaping |
| `metrics.js` | D1 usage metering into KV (`metrics:d1:…`, 35-day TTL; warning 4.5M rows) |
| `triangle-assets.js` | Embedded template artwork bytes |

### Handlers (`src/handlers/`)

| File | Domains (key exports) |
|---|---|
| `academic.js` | Students CRUD + stats/scope, guardians CRUD+linking, guardian-registration tokens, users CRUD/reset/import, settings get/save/templates, calendar CRUD/check, **student-ID allocator** (`peekStudentId`, `allocateStudentId`, `allocateStudentIdBlock`, `formatStudentId` — PR #1) |
| `attendance.js` | Scan (`attendanceScan`), schedule status, range/daily/matrix/log/stats, manual mark, excuse upload/details/proof, `checkMissingTimeOut` engine |
| `workflow.js` | Notifications list/count/read, approvals (create/list/get/approve/reject/stats), learner status, risk students/alerts/interventions/recalculate/summary |
| `reports.js` | SF2/SF4 reports + generation/history/finalize/config, student exports, **XLSX/CSV/ZIP importer** (admin direct-insert; teacher → approval), import template/recent/errors |
| `integrations.js` | Telegram webhook/link/status/diagnose/send, messaging send/bulk/history, files upload/get/delete, student photos, PSGC address data, **`runAutomation`**, automation status/toggle/tick, bridge poll (dormant in prod) |
| `messages.js` | Guardian↔admin conversations/thread/send/unsend, inbound Telegram persistence |
| `calendar.js` | Calendar import/verify/unverify/status |
| `handover.js` | Test-data inventory/approve/revoke, backups (create/verify/export/delete/restore), preview/execute reset, checklist, readiness report, official handover completion — KV-backed artifacts under `handover:*` keys |
| `sf2-reset.js` | Scoped SF2 reset: preview/backup/verify/export/execute/status/history |

## 5. Response & error contracts

- **Envelope:** `ok(data)` → `{success:true, data}`; `fail(msg, status)` →
  `{success:false, message}` (+optional `code`/`errors`). Legacy endpoints
  normalize handler results into PHP shapes (`{success, data, count, …}` —
  read the case in `legacy.js` before consuming).
- **Status codes:** 200 ok · 400 validation/envelope errors · 401 no/invalid
  session or credentials (uniform login message) · 403 CSRF/RBAC/scope ·
  404 not found · 405 method · 409 conflicts (duplicate school ID, tick
  already running, duplicate pending) · 410 consumed guardian token ·
  422 validation arrays · 429 login throttle (`Retry-After`) · 501 honestly
  unimplemented · 503 DB unavailable / login storage down (`Retry-After`).
- **Binary:** XLSX/CSV/ZIP downloads, SVG QR (`serve_qr.php`, `/api/qr/:id`),
  photo/excuse-proof streams — always scope-checked server-side.
- **Pagination:** students list returns `{data, pagination:{page, limit, total}}`
  style envelopes on legacy paths; check the specific handler before reuse.

## 6. Frontend↔backend contract checklist (preserve these)

1. Same-origin only; `APP.BACKEND` derivation untouched.
2. Session cookie + `X-CSRF-Token` flow (fetch wrapper in `utils.js`).
3. Legacy endpoint paths/actions and response field names.
4. Hash routes and `data-page`/ID/form-field contracts (doc 03).
5. `settings` keys consumed by clients (window times, feature toggles,
   `telegram_*_message` template keys, `school_year` drives ID year + SF2/SF4).
6. Binary download filenames/headers for exports (`Students_Export_*.csv`, SF2/SF4 workbooks).

## 7. Complete route table (`/api/*`, 159 routes)

Auth: **S** = session (+CSRF on mutations), **P** = public, **L** = login-flow special.

**Public / session / automation**
```
GET  /api/health                              public
POST /api/login                               login
POST /api/logout                              login-flow
POST /api/telegram/webhook                    public (secret-gated)
POST /api/automation/tick                     public (secret+lease-gated; unset secret in prod)
GET  /api/automation/status                   S
POST /api/automation/toggle                   S (admin in handler)
GET  /api/session                             session-me
POST /api/presence/heartbeat                  session
GET  /api/csrf                                S
GET  /api/school-config                       public
GET  /api/address/regions|provinces|cities|barangays  public
GET  /api/guardian-registration/:token        public
POST /api/guardian-registration/:token        public
```

**Students, guardians, users, settings, calendar**
```
GET  /api/students            POST /api/students
GET  /api/students/next-id    GET  /api/students/stats     GET /api/students/grades
GET  /api/students/:id        PUT  /api/students/:id       DELETE /api/students/:id
GET  /api/students/:id/photo  POST /api/students/:id/photo
POST /api/students/:id/guardians            DELETE /api/students/:id/guardians/:gid
GET  /api/students/:id/guardian-registration-link
POST /api/students/:id/guardian-registration-token/revoke
GET  /api/students/:id/learner-status       POST /api/learner-status
GET  /api/guardians  POST /api/guardians  PUT /api/guardians/:id  DELETE /api/guardians/:id
GET  /api/users  GET /api/users/teachers  GET /api/users/check-assignment  GET /api/users/template
POST /api/users/import  POST /api/users  GET /api/users/:id  PUT /api/users/:id  DELETE /api/users/:id
POST /api/users/:id/reset-password          PUT  /api/profile
GET  /api/settings  PUT /api/settings  GET /api/settings/templates  GET /api/settings/group/:group
GET  /api/calendar  POST /api/calendar  DELETE /api/calendar/:date
GET  /api/calendar/status  POST /api/calendar/import|verify|unverify
GET  /api/school-day
```

**Attendance, QR, audit**
```
POST /api/attendance/scan     GET /api/attendance/schedule   GET /api/attendance
GET  /api/attendance/daily    GET /api/attendance/matrix     GET /api/attendance/log
GET  /api/attendance/stats    POST /api/attendance/mark
GET  /api/attendance/excuse/details  GET /api/attendance/excuse/:id  POST /api/attendance/excuse
GET  /api/qr/:id              GET /api/audit/scans
```

**Notifications, approvals, risk**
```
GET  /api/notifications  GET /api/notifications/count  POST /api/notifications/read|read-all
GET  /api/approvals  POST /api/approvals  GET /api/approvals/stats  GET /api/approvals/:id
POST /api/approvals/:id/approve  POST /api/approvals/:id/reject
GET  /api/risk/students  GET /api/risk/summary  GET /api/risk/alerts
GET|POST /api/risk/interventions  PUT /api/risk/interventions/:id
GET  /api/risk/analytics  GET|PUT /api/risk/config
POST /api/risk/ensure-evaluations  POST /api/risk/recalculate  POST /api/risk/recalculate-all
POST /api/risk/alerts/:id/acknowledge  POST /api/risk/alerts/:id/resolve
GET  /api/risk/student/:id
```

**Reports, SF4, imports**
```
GET  /api/reports/sf2  GET /api/reports/sf4  GET /api/reports/students (export)
POST /api/sf4/generate  GET|PUT /api/sf4/config  GET /api/sf4/history  POST /api/sf4/:id/finalize
POST /api/imports/students  GET /api/imports/template|recent|errors
```

**SF2 reset & handover (admin/super-admin gated in handlers)**
```
GET  /api/sf2/reset/preview|artifacts|history|status/:id
POST /api/sf2/reset/backup/create|execute
GET  /api/sf2/reset/artifacts/:id/verify|export   DELETE /api/sf2/reset/artifacts/:id
GET  /api/handover/inventory|artifacts|coverage|audit|checklist|storage-usage|readiness/report|complete/status
POST /api/handover/test-data/approve|revoke  GET /api/handover/test-data/approved
POST /api/handover/backup/create|restore|preview|execute|checklist/mark|checklist/unmark
POST /api/handover/kv-diagnostic|migrate-kv|readiness/report|complete
GET  /api/handover/artifacts/:id/verify|export   DELETE /api/handover/artifacts/:id
GET  /api/handover/status/:id
```

**Messages, Telegram, files**
```
GET  /api/messages/conversations  GET /api/messages/thread  GET /api/messages/history
POST /api/messages/read  POST /api/messages/send  POST /api/messages/unsend
POST /api/messages/send-bulk
GET  /api/telegram/status  GET /api/telegram/diagnose  POST /api/telegram/send  POST /api/telegram/poll
POST /api/files  GET /api/files/:key  DELETE /api/files/:key
```

Source of truth for exact bindings: `route(...)` lines in `src/router.js` —
regenerate with:
`Select-String -Path src\router.js -Pattern "route\('"` (PowerShell).
