# 03 — Frontend Development Guide

The frontend is a **no-build SPA** served by the same Worker as the API
(`cloudflare/api-worker/site/`, 151 files). Plain HTML/CSS/JS, global scope,
fixed script load order. It is deliberately framework-free for the school
environment — do not introduce a bundler/framework without an owner-approved
proposal (see roadmap doc 10).

## 1. File map

```
site/
  index.html              SPA shell (~50 scripts in dependency order)
  login.html              Standalone login (subset of scripts)
  guardian-register.html  Public guardian Telegram-linking page
  _headers                Asset security headers (CSP twin of index.js)
  pages/                  18 HTML fragments (17 routed pages + shared delete-modal)
  js/
    core/      config, router, page-registry, main, auth, utils (fetch+CSRF),
               data, ui, modal, notifications, global-search, presence,
               browser-deterrents, camera-state, responsive, format
    auth/      login.js          attendance/  scanner camera/USB/UI/API + sheet
    guard/     guard dashboard logic (standalone page)   guardian/ register.js
    students/  list, register forms, import UI, QR preview (16 files, largest area)
    settings/  admin/teacher settings, appearance, Telegram templates, handover
    reports/   SF2/SF4 screens, modals, requests table, exports
    records/   Consolidated Record host (SF2 grid + SF4 tab)
    dashboard/ admin dashboard + charts    risk/   risk-management.js
    users/     users table/crud/import      vendor/ html5-qrcode (pinned)
  css/         style.css (104 KB) + responsive.css (113 KB) monoliths,
               login.css, per-module sheets in css/<module>/
  assets/      school-logo.png (also favicon), school-bg.jpg
  templates/   Import workbooks + sample package (26 files)
```

**Pages/fragments:** `dashboard`, `students`, `fingerprint` (QR Scanner),
`consolidated` (Record: SF2 grid + SF4), `reports`, `messages`,
`risk-management`, `users`, `admin-settings`, `teacher-settings`,
`teacher-qr-scanner`, `teacher-register`, `register-student`, plus role
layouts `dashboard-layout-admin/-teacher` and standalone `guard-dashboard`.

## 2. Shells, routing, and lifecycle

Three entry documents, one routing model:

- **`index.html`** (Admin/Teacher SPA): inline head redirect sends Guards to
  the standalone guard page. Body is just `#app` + loader; everything else is
  injected.
- **`login.html`**: standalone; loads only
  `config/ui/utils/data/school-branding/responsive/auth/login` scripts.
- **`guardian-register.html`**: standalone; loads only
  `js/guardian/register.js`. Reads `?t=` token, calls
  `/api/guardian-registration/<token>` (public) and `/api/school-config`.
- **`pages/guard-dashboard.html`**: standalone Guard app (own `js/guard/*`).

**Hash routing** (`js/core/router.js`): `loadPage(route)` fetches the role
layout into `#app`, then `pages/<route>.html?t=<now>` into `#page-content`,
syncs the hash, sets the active nav/title, then calls the registry `init()`.
Role remaps: Teacher `#/students`→Record, `#/users`→Dashboard,
`#/fingerprint`→`#/teacher-qr-scanner`, `#/register-student`→`#teacher-register`,
`#/messages`→`#/teacher-messages`; Admin reverse-maps teacher routes.
Layout failure renders an honest retry state (never a frozen spinner).

**Page registry** (`js/core/page-registry.js`): 14 routes, each
`{ title, init(), cleanup?() }`. **Contract:** anything `init()` starts
(timer, listener, camera, interval) must be torn down in `cleanup()` — the
router calls it on exit. The scanner entry is the model (camera + scanner
teardown + interval clear). The Users page historically violated this
(roadmap P0-1) — don't repeat it.

**Boot** (`js/core/main.js`): validates the cookie session via
`GET /api/session`, restores from `sessionStorage.currentUser` when present,
routes to `#/login` when unauthenticated, starts presence heartbeat.

## 3. Script load order & globals

`index.html` order: Bootstrap CDN → vendored `html5-qrcode` → `core/*`
(config first) → `auth/login` → `attendance/*` → feature modules.
Consequences:

- Feature code may assume `APP`, `Loading`, `showToast`, `escapeHtml`,
  modal helpers, `getCurrentUser()`, etc. exist — but only because of order.
- **Never reorder** script tags casually; **never** add a script before its
  dependencies. New files: append in the owning module group + bump `?v=`.
- No ES modules in browser code (file-local `import()` is used only inside
  the modal test harness). Globals collide silently — prefix new globals
  with your module name.
- **Cache busting is manual:** every CSS/JS URL carries `?v=…`. Bump it on
  every edit to that file, in every page that loads it (`index.html`,
  `login.html`, fragments). Stale-file bugs are almost always missed bumps.

## 4. API integration (see also doc 04 §6 contracts)

- **Same-origin always.** `js/core/config.js` derives `APP.BACKEND` from the
  current URL (`<dir>/backend/`) and `APP.BASE_PATH`. Never hardcode a
  `*.workers.dev` host or absolute API URL in `site/`.
- **Dual surface:** most screens call legacy-shaped
  `APP.BACKEND + '<file>.php?action=…'`; newer modules (handover panel,
  presence, guardian registration, session checks) call `/api/*` directly.
  Both are first-class — read the target handler before assuming shapes.
- **Envelope:** `{ success, data, message }` (legacy `csrf_token.php` returns
  top-level `csrf_token`). Binary endpoints (XLSX/CSV/ZIP/SVG) return files.
- **`utils.js` fetch wrapper (do not bypass):** monkey-patches
  `window.fetch` to attach `X-CSRF-Token` to mutations from
  `sessionStorage.csrfToken`, and self-heals once on 403-with-no-token by
  refetching `csrf_token.php` and replaying. Feature code: plain
  `fetch(url, {credentials:'include', …})`; never set CSRF manually.
- **Photos:** always via `APP.photoUrl(photo)` → authenticated
  `serve_photo.php` (Worker enforces ownership/class scope); never link
  `uploads/…` paths directly (files live in D1 `files`, not on disk).
- **QR images:** `serve_qr.php` / `/api/qr/:id` (same-origin SVG) — no
  third-party QR services (privacy + CSP `img-src 'self'`).

## 5. Authentication & role-based UI

Flow (full detail doc 06): login POSTs `login.php` → HttpOnly cookie +
`{user, csrf_token}` → `sessionStorage` caches `currentUser`/`csrfToken` →
Guard redirects to standalone dashboard, others to SPA. Logout saves camera
state, confirms via modal, broadcasts `attendsync:auth:logout` to tabs.

Role behavior is enforced **server-side**; the UI mirrors it:

- **Administrator:** admin layout/nav (all routes), full CRUD/imports/users/
  settings/calendar/handover.
- **Teacher:** teacher layout; router redirects away from Students/Users;
  class-scoped data via grade/section filters the server re-checks.
- **Guard:** never enters the SPA (head redirect + login redirect); gate
  dashboard only. Guard API calls are allow-listed server-side.
- **Guardian:** no account; tokenized public page only.

Appearance settings (theme/density/text-size/eye-comfort/reduce-motion) are
per-user `settings` applied by `js/settings/appearance.js` — check contrast
before adding hard-coded colors.

## 6. CSS organization

- Bootstrap 5.3.0-**alpha1** + Bootstrap Icons + Inter via CDN (roadmap P1-2
  vendoring). Custom CSS: monoliths `style.css`/`responsive.css` +
  per-module sheets in `css/<module>/`, all linked in cascade order from
  `index.html` head. Later sheets win — know the order before overriding.
- Login page links only `style.css` + `login.css` + `responsive.css`.
- Print: SF2 sheet/`@media print` rules are load-bearing (A4 landscape PDF
  verified by `tests/browser-verify.mjs`). Screenshot print preview when
  touching sheet/table CSS.
- Responsive: verified at 390 px (no horizontal overflow; tables scroll
  inside `.table-responsive`). Keep that invariant.

## 7. Scanner specifics

- Camera: `html5-qrcode` (vendored), `Permissions-Policy: camera=(self)`;
  needs secure context (HTTPS or localhost). Permission-denied and
  no-camera states must degrade to USB/manual entry gracefully.
- USB wedge scanners type into the focused field — scanner pages manage focus
  deliberately (`scanner-usb.js`); don't add global key handlers that eat
  scanner input.
- Camera choice persists (`core/camera-state.js`); logout/page-exit must
  stop tracks (registry `cleanup()`).
- Guard scanner (`js/guard/guard-camera.js`) is a separate implementation
  with the same rules — keep behavior consistent across both.

## 8. Testing frontend changes

- `npm test` — 272 tests; **many are source-contract tests** reading `site/`
  files and asserting IDs/classes/endpoint strings (e.g.
  `student-registration-sf4`, `modal-ui`, `import-*`, `frontend-timer-guards`).
  Renames break them loudly — that's intended protection, update tests in
  the same PR when a contract intentionally changes.
- `npm run test:local-suite` — local full-stack suites (doc 07).
- `npm run test:browser` — headless-Chrome E2E (staging default; screenshots
  + PDF + real Excel downloads).
- Manual: login as Admin/Teacher/Guard locally; 390 px + desktop screenshots;
  print preview for sheet changes; camera/USB test if scanner touched.
