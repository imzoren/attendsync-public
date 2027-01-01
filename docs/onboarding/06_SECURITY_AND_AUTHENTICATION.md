# 06 — Security & Authentication

How identity, authorization, CSRF, QR trust, and abuse controls work today.
Threat-model summary: school LAN + public internet edge; roles are small
(admins/teachers/guards share devices); student PII is sensitive; free-tier
quotas must not become a denial-of-service vector.

---

## 1. Sessions (cookie is the credential)

- **Cookie:** stateless HMAC-SHA256-signed token in cookie `as_session`
  (`__Host-as_session` variant over HTTPS), HttpOnly, Secure (HTTPS),
  `Path=/`, SameSite=Lax, **8-hour TTL** (`SESSION_TTL_SEC` in `core.js`).
  Payload carries `uid`, role, teacher grade/section, per-session CSRF
  secret, `jti`, expiry — signed with Worker secret `SESSION_SECRET`.
- **Frontend cache ≠ authority:** `sessionStorage.currentUser` is UI state
  only; every request re-verifies the cookie server-side (`readSession`).
  `GET /api/session` revalidates the SPA boot.
- **Revocation:** logout/password reset increments a per-user KV epoch
  (`sess:revoked:<uid>`) and/or per-token `sess:revoked:<uid>:<jti>` keys,
  checked on every request; TTL = session TTL so revocations age out with
  the sessions they kill. Password changes do **not** implicitly kill other
  sessions unless the reset path revokes them — verify handler behavior
  before promising "log out everywhere".
- **Cookies forwarded on legacy login:** both hardened + legacy-expiry
  cookies are set so older frontend paths keep working during transition.

## 2. CSRF

- Every session gets a random CSRF token (echoed at login, refreshable via
  `GET /api/csrf` / legacy `csrf_token.php`).
- Server: mutations (POST/PUT/PATCH/DELETE) on **both** surfaces require
  header `X-CSRF-Token` matching the session token (constant-time compare),
  else 403. Legacy GET-on-mutating-action → 405 (state changes never ride GET).
- Client: `site/js/core/utils.js` patches `fetch` to attach the header from
  `sessionStorage` and self-heals a missing token **once** (same-origin GET
  refresh + single replay; the original attempt still failed server-side, so
  the heal does not weaken the check). **Never bypass this wrapper** and
  never hand-roll token handling in feature code.

## 3. Passwords & login hardening (`src/auth.js`)

- bcryptjs verifies existing PHP `password_hash` digests (`$2y$…` compatible);
  malformed hashes fail as ordinary invalid credentials (no 500 oracle).
- **Uniform failure:** unknown user and wrong password both return
  `401 Invalid username or password.` (no enumeration). D1 lookup failures
  return a safe 503 without internals.
- **Throttle:** KV bucket `rl:login:<ip>:<lowercased-username>` (per-account,
  so a shared school NAT IP can't lock out all staff) — default **15 failed
  attempts / 300 s** (`LOGIN_RATE_MAX`/`LOGIN_RATE_WINDOW` env-overridable,
  intentionally *not* set in shipped config). Successful sign-in clears the
  counter; a bounded in-isolate counter backstops KV write races. KV
  unavailable → fail closed **503** with `Retry-After`.
- **Production seed refusal:** when `ENVIRONMENT=production`, any account
  still carrying the published test-seed hash is refused (uniform 401,
  server-side log) even with the correct password — the owner rotates it
  out-of-band first. The production break-glass Administrator
  (`breakglass.admin`) exists for recovery; rotating `admin` is an owner task.

## 4. Authorization (RBAC + scoping)

Enforced server-side in every handler/legacy case (UI hiding is cosmetic):

| Role | Powers | Key guards |
|---|---|---|
| Administrator | Full CRUD, users, settings, calendar, imports, approvals, reports, handover (super-admin gated subsets) | `requireAdmin` |
| Teacher | Own grade+section only: class record/SF2/SF4, scanner, registration **requests** | `scopedClass` from session grade/section — **fail-closed** (no assignment → empty scope), query-param filters cannot widen it |
| Guard | Scan + today's gate views only | Legacy allow-list (`guardLegacyAllowed`); registry routes 403; standalone page |
| Guardian | No web session | Tokenized linking + Telegram only |

Teacher student *creation* is denied direct-insert (403) — teachers submit
approval requests; Admin approval executes creation via the shared allocator
(PR #1). Handover/reset additionally require the `handover_super_admin`
setting + exact confirmation phrases (`RESET TEST DATA`, `RESTORE BACKUP`,
`OFFICIALLY HANDED OVER`) and are single-flight locked.

## 5. QR trust model

- Student QR payloads are **HMAC-signed** identifiers (`signAttendanceQr` /
  `parseAttendanceQr` in `core.js`, keyed from Worker secrets) — a scan must
  verify signature + active student + caller scope (Teacher = own class only;
  QR SVG endpoint enforces the same and marks responses `X-QR-Payload: redacted`).
- Legacy unsigned payloads (`student_id` direct) are accepted **only** on the
  legacy scan path during transition, with a warned log line —
  env-gated (`ATTENDANCE_QR_LEGACY` referenced in code). New integrations must
  use signed payloads via `/api/qr/:id` / `serve_qr.php`.
- Guardian QRs carry per-guardian linking tokens — never log them; preview
  endpoints redact payloads in headers/logs.

## 6. Guardian registration tokens

- Issued per student (admin action), format `<id>.<base64url signature>`
  (HMAC), 30-day expiry observed, single-use + revocable
  (`guardian_registration_tokens`: used/revoked timestamps).
- Public submit (`/api/guardian-registration/:token` + legacy register flow)
  validates, links the guardian chat on `/start`, then the token is dead
  (replay → 410). Expired/unknown → 404 `REGISTRATION_LINK_INVALID`-style
  errors (no oracle detail).

## 7. Transport & response hardening

- Headers on every response (`index.js harden()` + `site/_headers`):
  `nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`,
  `X-Frame-Options: SAMEORIGIN`, **CSP** (`default-src 'self'`,
  `connect-src 'self'`, `object-src 'none'`, camera via
  `Permissions-Policy: camera=(self)`), HSTS on HTTPS.
- CSP currently allows `'unsafe-inline'` for the legacy inline-handler
  frontend — recorded debt (roadmap P2-2), not a license for new inline code.
- HTML/API responses are `no-store` (no bfcache/proxy leakage of logged-in
  shells). Static JS/CSS/images remain edge-cacheable (hence manual `?v=`).
- SQL: prepared statements with binds everywhere; dynamic `IN (…)` lists use
  generated placeholders only. Error responses never echo SQL or stack traces.

## 8. Secrets handling (names only — values never in repo/chat)

Worker secrets (set via `wrangler secret put`, owner-operated):
`SESSION_SECRET`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, and
optionally `CRON_SECRET` (HTTP tick; unset in prod today),
`GUARDIAN_REGISTRATION_SECRET`, SMS provider keys (unconfigured),
`BRIDGE_SECRET` (staging only; bridge deleted — scheduled for removal).

Rules: `.dev.vars`/`.env*` are git-ignored local-only files; never commit
secret values, screenshots with tokens, QR payloads, or cookie headers;
rotate Telegram token via BotFather and cron secret (64-hex) via
`wrangler secret put` when exposure is suspected (procedure: handover docs).
Classmate access: **no** production/staging secret values are shared —
local development uses `wrangler dev --local` with local-only vars, and any
staging verification runs through owner-deployed builds.
