# 11 — Git & Collaboration Workflow

How the classmate developer works in this repository: branches, PRs, reviews,
deploy gates, and — critically — which operations need the project owner's
explicit approval. The owner is integrator and sole deployer.

---

## 1. Repository & access

- **Remote:** `https://github.com/imzoren/attendsync.git` (**private**).
  Access is by owner invitation to your GitHub account (collaborator role).
- **Never share accounts or passwords.** GitHub auth happens in your own
  browser / Git Credential Manager; Cloudflare account access stays with the
  owner. You do not need Cloudflare credentials for local development, and
  you must not request production secrets — staging test accounts are
  provided by the owner out-of-band when needed.
- Local-only secret files (`.dev.vars`, `.env*`) are git-ignored. Invent
  throwaway local values for `wrangler dev --local`; never copy real
  staging/production values into them.

## 2. Current branches (at handoff)

| Branch | Tip | State |
|---|---|---|
| `main` | `9c86d92` | Production source lineage. Stabilization + retirement commits on top of Dec-2026 work |
| `fix/student-id-race` | `55e3224` | **PR #1 OPEN** (atomic ID allocation). Staging-verified 2027-01-01; migration applied **staging-only**; not merged |
| `fix/notification-batching` | `2094418` | Content already merged into `main` history (`d5e3e42`); branch retained for reference |
| `deploy/qr-scanner-20261220` | `facec32` | Scanner UI candidate — **checked out in a linked worktree** (see §7) |
| `deploy/scanner-dashboard-first-20261220` | `b0060ed` | Scanner polish candidate — **linked worktree** (see §7) |

Verify live state anytime: `git fetch origin && git branch -vv && git ls-remote --heads origin`.

## 3. Branch & commit conventions

- Branch from latest `main`: `feat/<slug>`, `fix/<slug>`, `polish/<slug>`,
  `docs/<slug>`, `chore/<slug>`.
- One concern per branch/PR. Keep branches short-lived; merge `main` into
  your branch with a merge commit when behind (**no rebasing pushed
  branches, no force-push** — ever — without owner instruction).
- Commit messages follow repo history style:
  `fix(students): …`, `feat(web): …`, `docs(reports): …`, `chore(retire): …`,
  `test: …`. Body explains *why* when the diff doesn't.
- Stage with explicit pathspecs. **Never `git add -A`** blindly — this repo
  intentionally leaves evidence/media/backup artifacts untracked (`.gitignore`
  covers `audit-output/`, `backups/`, `tmp/`, `vendor/`, `node_modules/`,
  browser profiles/videos, `cloudflare/api-worker/backups/`, local D1 dumps,
  `.wrangler/`, `.local/`, QR evidence trees). If `git status` shows a binary
  or a secret-adjacent file, stop and ask.

## 4. Pull request process

1. Branch → implement → run checks (below) → push branch with tracking.
2. Open PR targeting `main` with: **What / Why / Screenshots / Testing /
   Scope guardrails** (template in the earlier frontend workflow spirit —
   include: files touched, contracts preserved, `?v=` bumps, no-secrets check).
3. Owner reviews; changes requested → push fix commits on the same branch, reply in-thread.
4. Owner deploys the PR branch to **staging**, verifies, then merges.
5. Production deploy is a **separate owner step** after merge (doc 08) —
   merging to `main` never auto-deploys anything in this repo.

**Required checks before requesting review:**

```powershell
cd cloudflare\api-worker
npm test                                  # 272+ unit/source-contract tests
npm run test:local-suite                  # isolated full-stack suites
npx wrangler@4 deploy --dry-run           # bundle/binding validation (no deploy)
# backend-affecting changes also: staging suites after owner staging deploy
# scanner/print changes also: npm run test:browser
```

## 5. Approval matrix (who may do what)

| Operation | Classmate dev | Needs owner approval |
|---|:---:|:---:|
| Local dev, local tests, local D1 experiments | ✅ free | — |
| Commit + push **feature branch** | ✅ | — (after checks) |
| Open PR, reply to reviews | ✅ | — |
| Merge any PR (incl. own) | ❌ | **Owner merges** |
| Push directly to `main` | ❌ | never (PR only) |
| Deploy to staging | ❌ | **Owner** |
| Apply migrations to staging | ❌ propose in PR | **Owner applies** |
| Deploy to production | ❌ | **Owner, explicit go** |
| Any production/staging D1 write (incl. `d1 execute --remote`, imports) | ❌ | **Owner** |
| Create/rotate Worker secrets; `wrangler login` to school account | ❌ | **Owner** (no shared credentials) |
| Force-push / history rewrite / branch deletion (shared branches) | ❌ | **Owner, explicit** |
| Destructive endpoints (handover execute, SF2 reset, clear data) | ❌ | **Owner only** |

## 6. Environments — which database am I touching?

The single most dangerous mistake in this repo is aiming a remote command at
the wrong environment. Defenses: always pass the config explicitly, always
read the dry-run binding list, and stop if production IDs appear in a staging
intent (or vice versa).

| Intent | Config | DB in output must be | KV must be |
|---|---|---|---|
| Local | `wrangler.toml` + `--local` | local persisted state | local emulation |
| Staging | `wrangler.staging.toml` | `attendsync-staging` (`11a5ee25…`) | `8638eaba…` |
| Production | `wrangler.toml` | `attendsync-db` (`f6cbac72…`) | `1634596e…` |

Production identifiers in a staging dry-run (or the reverse) = **abort** and
report. See doc 08 gates.

## 7. Worktrees warning

Two full checkouts are linked to this repo:

```
cloudflare/api-worker/backups/deploy-candidate-qr-scanner-20261220        [deploy/qr-scanner-20261220]
cloudflare/api-worker/backups/deploy-candidate-scanner-dashboard-20261220 [deploy/scanner-dashboard-first-20261220]
```

(`git worktree list` shows them.) Do not delete, move, clean, or prune these
directories, and don't check out those branches in the main worktree, without
asking the owner — they hold in-progress scanner candidates.

## 8. Secrets & `.gitignore` contract

Already protected (verify, don't weaken): `config/secure.php` patterns,
`.dev.vars`, `.env*`, `.local/`, `cloudflare/api-worker/backups/` (recovery
ZIPs/migrations staging artifacts), `backups/*.sql` + root `/backups/`,
`audit-output/`, `tmp/`, `*.log`, `vendor/`, `node_modules/`, `.wrangler/`,
QR-evidence trees, `calendar-ui-out/`, browser profiles/videos.
History was audited secret-clean at stabilization; keep it that way:
pre-commit scan your staged diff (`git diff --cached`) for tokens/passwords
before every commit.

## 9. Current open work (do not disturb)

- **PR #1** `fix/student-id-race`: open, unmerged, staging-verified
  (migration + deploy staging-only; probe passed; data reconciled).
  Next steps are owner-gated: suite evidence → merge approval → production
  sequencing (backup → migration → deploy → probes). Frontend/other work
  branches off `main`; do not stack on PR #1 unless the owner asks.
- Roadmap execution order lives in doc 10 (Phase 0 starts with PR #1 landing).

*This workflow supersedes the earlier frontend-only contribution draft.
Frontend-specific rules (lifecycle, `?v=`, contracts) live in doc 03 §9 and
doc 04 §6 and apply on top of everything here.*
