# AttendSync

QR-code-based student attendance system for Agusan del Sur National Science
High School. Records student time-in/time-out via QR scanning (camera or USB),
produces DepEd SF2/SF4 reports, tracks attendance risk, and notifies linked
guardians via Telegram.

**Cloudflare-native**: a single Worker (`attendsync-api`) serves the JSON API,
the static frontend, and scheduled automation. Database: Cloudflare D1 (SQLite).
State: Cloudflare KV. Messaging: Telegram Bot API (direct webhook).

## Quick start (local development)

```powershell
git clone https://github.com/imzoren/attendsync-public.git
cd attendsync-public\cloudflare\api-worker
npm install
npx wrangler@4 d1 execute attendsync-db --local --file=..\d1\schema.sql
npx wrangler@4 d1 execute attendsync-db --local --file=..\d1\seed.sql
npx wrangler@4 dev --local --port 8787 --var ENVIRONMENT:staging
```

Then open http://127.0.0.1:8787 and sign in with a seeded test account
(defined in `cloudflare/d1/seed.sql` — test data only).

Validation:

```powershell
npm test                    # 272 unit + source-contract tests
npm run test:local-suite    # isolated full-stack suites (local Worker + D1)
npx wrangler@4 deploy --dry-run
```

## Documentation

Start with [`docs/onboarding/01_COMPLETE_SYSTEM_OVERVIEW.md`](docs/onboarding/01_COMPLETE_SYSTEM_OVERVIEW.md),
then follow the numbered guides (architecture, frontend, backend/API with the
complete route table, database, security, local setup/testing, deployment,
known issues, roadmap, git workflow). Operator manuals for the school are in
`docs/turnover/`.

## Configuration

`cloudflare/api-worker/wrangler.toml` (production) and
`wrangler.staging.toml` contain resource bindings with the maintainer's
Cloudflare resource IDs. **To deploy to your own Cloudflare account**, create
your own D1 database and KV namespace and replace the `database_id` /
KV `id` values (and Worker `name`) in your copy of the config — see
`docs/onboarding/08_DEPLOYMENT_AND_OPERATIONS.md`. Secrets are set with
`wrangler secret put` and are never stored in this repository
(`SESSION_SECRET`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`;
see the security guide for optional ones). Local development needs no
production secrets: `wrangler dev --local` works with local test data.

## License

No license has been granted yet — all rights reserved by the maintainer
unless otherwise stated. Contact the maintainer before reuse.
