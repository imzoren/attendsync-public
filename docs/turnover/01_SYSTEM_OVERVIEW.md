# 01 — System Overview

**AttendSync** is a QR-code student attendance system for Agusan del Sur
National Science High School. It records time-in/time-out using printed
student QR cards, a Teacher USB/camera scanner, or a Guard gate scanner;
produces DepEd SF2/SF4 attendance reports; and can notify linked guardians
through Telegram.

## Where it runs

| Item | Production | Staging (test) |
|---|---|---|
| Address | https://attendsync-api.mondigozoren6.workers.dev/ | https://attendsync-api-staging.mondigozoren6.workers.dev/ |
| Cloudflare Worker | `attendsync-api` | `attendsync-api-staging` |
| Database (D1) | `attendsync-db` | `attendsync-staging` |
| Short-term memory (KV) | `APP_KV` | separate staging KV |

Production and staging have separate databases and accounts. **Only ever
enter real student data on the production address.** Staging is for
training and testing.

## Roles

- **Administrator** — manages students, teachers/guards, imports, school
  calendar, automation switches, reports, backups. Full access.
- **Teacher** — sees only their own grade/section. Registers students via
  requests that an Administrator approves; marks/edits attendance for their
  class; views SF2/SF4 for their class.
- **Guard** — gate scanning only. Can scan QR/manual/USB, see today's gate
  log and counts, and read notifications addressed to guards. Guards cannot
  open student records, reports, or exports.
- **Guardian (parent)** — no web login. Links to Telegram by scanning a
  guardian QR, then receives attendance messages.

## Main parts

- **Web app (SPA)** served by the Worker from the `site/` assets: login,
  dashboards, students, registration/import, scanners, SF2/SF4, risk,
  messages, settings.
- **API Worker** (`attendsync-api`): all page data, login sessions, QR
  scans, automation every minute (absent marking at Time-In close,
  half-day conversion, guardian notifications), Telegram webhook.
- **Telegram bot**: guardian linking (`/start <code>`) and message delivery.
  SMS is **not configured** — do not promise parents SMS delivery.
- **Database**: 29 tables in D1 (students, attendance, guardians, calendar,
  settings, users, notification ledger, photo files). Photos are stored as
  database blobs for now (max 1.5 MB each); a cloud file store (R2)
  migration is planned but **not yet activated**.

## Daily rhythm (automatic)

1. Morning/afternoon Time-In windows (set in Settings).
2. After Time-In closes, students with no scan are auto-marked **Absent**
   (only if calendar is verified and automation switch is ON).
3. End of day: one-session attendance becomes **Half-Day**; guardians of
   Absent/Half-Day students are notified once.
4. Time-Out reminder, then missing-time-out alert, if enabled.

Documents 02–16 explain operation, accounts, backups, privacy, and recovery.
