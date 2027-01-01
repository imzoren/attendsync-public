# 11 — Security and Access Control

*Summary of controls implemented Dec 2026. Report anything suspicious to
the school administrator immediately; do not test attacks yourself.*

## Authentication
- Passwords stored as bcrypt hashes (PHP-compatible). Minimum 8 characters.
- Sessions: signed, HttpOnly, SameSite=Lax cookies, 8-hour expiry, server-side
  revocation on logout. Password change/reset, role/class change, or account
  deletion signs out all of that user's sessions.
- Login throttling: 15 failed attempts per 5 minutes per account+IP; success
  clears the counter. There is no email reset — Admin-assisted reset only.
- **Production refuses the published test-seed password** (accounts still
  carrying it cannot sign in until rotated — owner action, document 15).
- Missing `SESSION_SECRET` = fail-closed (no sign-ins possible).

## Authorization (server-side, every request)
| Capability | Admin | Teacher | Guard |
|---|---|---|---|
| Student registry | all | own class | **none** |
| Student QR / guardian QR | all | own class | scan only |
| Attendance scan/mark | all | own class (scan+mark) | scan only |
| SF2/SF4/reports/exports | all (scoped) | own class | **none** |
| Risk management | all | own class views | none |
| Users/settings/calendar | yes | profile only | none |
| Backup/handover | yes (admin) | none | none |
| Notifications | own | own | own |

Frontend hiding is never the only control; direct API calls are checked too.
Destructive legacy actions require POST + CSRF token (GET is refused).

## QR security
- Student QRs minted now carry an HMAC signature; tampered codes are
  rejected and audit-logged. Pre-fix printed cards (bare Student ID) still
  scan during transition; manual/USB entry by signed-in staff uses the ID.
  After all cards are reprinted, the legacy acceptance can be switched off.
- Guardian Telegram codes: 128-bit random, never expire while printed
  (reissue to rotate). Guardian self-registration links: signed, single-use,
  expire in 30 days, revocable.

## Transport/browser protections
HTTPS only (HSTS), `nosniff`, strict referrer policy, same-origin framing,
camera-only permissions policy, and a Content-Security-Policy pinned to
self + jsDelivr Bootstrap + Google Fonts (inline handlers are legacy; CSP
tightening is tracked). No cross-origin API access (no CORS).

## Secrets hygiene
Secrets live only as Cloudflare Worker secrets (names in document 09).
Never paste secrets into chat/email/code. `.dev.vars` and
`config/secure.php` (legacy) are local-only and gitignored — rotate/destroy
legacy values under owner supervision. Database dumps contain personal
data: encrypt at rest, restrict access, never commit.

## If you suspect compromise
1. Change the affected password (Admin reset) — sessions revoke instantly.
2. Note time/user/actions; export logs before changing anything else.
3. Follow document 13 (incident response). Do not delete evidence.
