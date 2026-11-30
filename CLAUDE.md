# CLAUDE.md

## Domain-First Development

Before creating code, schema, API, or infrastructure — understand the domain
first: business problem, entities & relationships, actors & permissions,
business rules, use cases (who/trigger/inputs/validations/result/errors),
workflows (normal/failure/cancellation/recovery), state machines (states,
allowed & forbidden transitions), edge cases (duplicates, failures, race
conditions, fraud), constraints (quantity/time/permission/geographic/financial),
domain events (trigger/reactor/data), and data requirements
(storage/history/audit).

This file provides guidance to Claude Code when working with this repository.

## Project

**Too Fresh To Waste** — Food waste reduction marketplace (Tunisia market).
Monorepo: `apps/mobile` (React Native 0.81) + `apps/web` (Next.js 15) +
`apps/food-waste-backend` (NestJS 11) + `packages/shared` + `packages/ui`.
**Node**: 24.22.2 | **pnpm**: 10.17.0 | **Turborepo**: 2.6

---

## Commands

### Root (run from `C:\WFA`)

```bash
pnpm install                   # Install all workspace deps
pnpm build:deps                # Build shared + ui packages first (required before apps)
pnpm build                     # Build all apps via Turborepo
pnpm dev                       # Start Metro + NestJS + Next.js concurrently
pnpm lint / pnpm lint:fix      # ESLint across entire monorepo
pnpm type-check                # tsc --noEmit across all apps
pnpm test / pnpm test:ci       # Jest across monorepo (test:ci adds coverage)
pnpm clean                     # Remove dist/, .turbo, Metro cache

# Scoped shortcuts
pnpm --filter @foodwaste/mobile <script>
pnpm --filter @foodwaste/web <script>
pnpm --filter @foodwaste/backend <script>
```

### Mobile (`apps/mobile`)

```bash
pnpm dev                       # Metro bundler
pnpm dev:android               # Run on Android device/emulator
pnpm metro:reset               # Metro with cache cleared
pnpm type-check                # TypeScript check (no emit)
pnpm test / test:watch         # Jest + RTL
pnpm build:android:debug       # Debug APK
pnpm clean                     # Full clean (Metro + Gradle)

# Android Product Flavors (dev / staging / production)
cd android
./gradlew assembleDevDebug                # Dev APK (emulator, .env.development)
./gradlew assembleStagingRelease          # Staging APK (.env.staging)
VERSION_CODE=<n> ./gradlew bundleProductionRelease  # Production AAB (docs/runbooks/android-release.md)
```

### Web (`apps/web`)

```bash
pnpm dev                       # Next.js dev on port 3001
pnpm build                     # Production build
pnpm start                     # Production server on port 3001
pnpm type-check                # TypeScript check
pnpm lint / pnpm lint:fix      # ESLint (next lint)
pnpm test / pnpm test:ci       # Jest
```

### Backend (`apps/food-waste-backend`)

```bash
pnpm dev                       # NestJS watch mode
pnpm build                     # Compile to dist/
pnpm start:prod                # Run compiled app
pnpm check:ts                  # TypeScript check (backend has no `type-check`)
pnpm test / pnpm test:unit / pnpm test:integration
pnpm check:all                 # ts + lint + format + test + docs (full gate)
pnpm seed:admin                # Seed initial admin user
pnpm verify:indexes            # Validate MongoDB indexes
```

---

## Architecture

### Monorepo Layout

```
C:\WFA/
├── apps/
│   ├── mobile/                # @foodwaste/mobile — React Native 0.81
│   ├── web/                   # @foodwaste/web — Next.js 15 (App Router)
│   └── food-waste-backend/    # @foodwaste/backend — NestJS 11
├── packages/
│   ├── shared/                # @foodwaste/shared — types, enums, generated API types
│   └── ui/                    # @foodwaste/ui — shared UI components
├── turbo.json
├── pnpm-workspace.yaml
└── tsconfig.base.json         # Strict TS, path aliases
```

**`packages/shared` and `packages/ui` must be built (`pnpm build:deps`) before
starting any app.**

### Path Aliases

- Mobile: `@/` → `apps/mobile/src/`, `@foodwaste/shared` → `packages/shared/src`
- Web: `@/` → `apps/web/src/`, `@foodwaste/shared`, `@foodwaste/ui`
- Backend: relative imports only — no path aliases

## Where the rest lives

Loaded automatically when the work touches matching files (`paths:`):

| File                                    | Holds                                                                               |
| --------------------------------------- | ----------------------------------------------------------------------------------- |
| `.claude/rules/domain.md`               | order expiry, delivery chains and pricing, account closure, loyalty, donation pools |
| `.claude/rules/backend-architecture.md` | bootstrap, MongoDB, crons, ObjectId pipes, migrations, indexes, PM2, load tests     |
| `.claude/rules/backend.md`              | backend coding rules                                                                |
| `.claude/rules/web.md` / `mobile.md`    | app architecture, providers, navigation, state, web layout                          |
| `.claude/rules/design-system.md`        | DESIGN.md governance, current design-system state                                   |
| `.claude/rules/dependencies.md`         | dependency and advisory policy (history in `docs/decisions/dependency-history.md`)  |

---

## Lockfile hygiene

```bash
pnpm check:lockfile   # ~1s, no install
pnpm fix:lockfile     # regenerate after manifest edit
```

Commit manifest + lockfile together. Never use `--no-frozen-lockfile`. After
rebase/merge, regenerate and verify.

## CI minutes — 3,000 a month, and a full run costs ~45

GitHub Actions minutes are the budget (1,902 went in three days before
2026-10-15). `scripts/ci/plan.sh` decides what each run needs: only the areas a
change touches, nothing for a master merge of an already-tested tree (~2 min
instead of ~48), nothing for drafts. A pull request that changes only backend
`src/`, `test/` or Markdown runs only the backend tests related to the change
(`scripts/ci/affected-tests.mjs`) and builds no image; the full unit suite is
pre-push, the full DB suite `test:db:local` before merge, and both run in CI
weekly and on manual runs. Changing `.github/`, `scripts/`, `packages/`,
`package.json` or the lockfile runs everything, by design. The working habits
that keep it there:

- **Push branches freely; CI runs only for a PR, master and `ci/**`.**
- **Open the PR once, when the work is done.** Every push to an open PR is
  another run. One PR per session, all of the session's work in it.
- **Let pre-push run; never `--no-verify`.** It runs lint, types, unit tests for
  changed packages and knip, which is what a failed CI run would have told you,
  for free.
- **Merge one PR at a time.** If master moved since the PR's last run, use
  "Update branch" and let it pass first, so the merge run reuses it.

---

## Verification Gates

| Scope of change          | Command to run                                                           |
| ------------------------ | ------------------------------------------------------------------------ |
| Backend only             | `pnpm --filter @foodwaste/backend check:ts`                              |
| Web only                 | `pnpm --filter @foodwaste/web type-check`                                |
| Mobile only              | `pnpm --filter @foodwaste/mobile type-check`                             |
| `packages/shared` change | `pnpm build:deps` → then `pnpm metro:reset` for mobile                   |
| Before any PR (backend)  | `pnpm --filter @foodwaste/backend check:all`                             |
| Cross-app change         | `pnpm type-check` (full monorepo)                                        |
| Any `*.schema.ts` index  | `verify:indexes:strict`; the release step builds it on deploy            |
| A data migration         | its `database/__tests__` spec on a replica set, then `db:migrate:status` |
| Any `package.json` edit  | `pnpm check:lockfile`                                                    |
| Web UI change            | `pnpm --filter @foodwaste/web check:design`                              |
| Web import or dependency | `pnpm --filter @foodwaste/web check:bundle` (~4 min, per-route JS)       |
| Mobile UI change         | `pnpm --filter @foodwaste/mobile test` (422 style snapshots)             |
| Any web release          | `pnpm --filter @foodwaste/web test:visual` by hand (see below)           |

**Real-browser tests are a manual release gate.** Nothing runs `test:visual`
automatically (neither pre-push nor any CI workflow), so it is run by hand
before every web release until CI runs it. It builds and starts the production
app itself. It covers Back / Forward over a dirty form (Chromium only,
`DESIGN.md` §19-E52) and the dialog layout in Arabic.

`check:ts` covers `scripts/` as well as `src/` and `test/`.

The gate is necessary, not sufficient. After it passes, run the review lenses in
`.claude/rules/adversarial-review.md` — a green type-check proves nothing about
unhandled branches or coverage that only looks like coverage.

Multi-session or cross-app work carries a spec file with an explicit `status`;
see `.claude/rules/work-state.md`.

---

## Scenario Coverage — Required Before Completing Any Task

| Domain                   | Variants to check                                                                         |
| ------------------------ | ----------------------------------------------------------------------------------------- |
| **Auth flows**           | `authProvider`: local / google / facebook / apple — see `.claude/rules/auth-scenarios.md` |
| **User-facing features** | `isEmailVerified`, `isActive`, `role` (consumer / merchant / admin / moderator)           |
| **Offers / Orders**      | `status` transitions — every terminal state must be handled                               |
| **Payments**             | success / failure / timeout / webhook-received-twice (idempotency)                        |
| **Notifications**        | disabled / device token missing / locale is Arabic (RTL)                                  |

---

## Completeness Protocol

1. **Trace every dependency chain** — grep the entire repo for all references
   when adding/renaming/removing anything. Almost nothing here is one edit: a
   thing is declared in one file and resolved in another, and adding only the
   first half compiles, builds and passes.
   `.claude/rules/registration-chains.md` lists every known chain, the command
   that proves it, and the two that have no automated proof. **Find a chain
   nothing checks? Write the check, not a reminder.**
2. **Follow existing patterns** — read 2-3 examples before writing new code.
3. **Cover all user-facing paths** — grep for the action and gate every call
   site.
4. **No technical text reaches the user** — every `catch` must show a translated
   message.
5. **Translations are atomic** — add keys to all locale files + namespace arrays
   together.
6. **Performance by default** — `.select()`/`.lean()`, memoize, no N+1, use
   Query invalidation.
7. **DRY at the right level** — extract only at 3+ repetitions or shared
   bug-prone logic.
8. **Adversarial review, not self-review** — re-reading your own diff confirms
   the intent you already had. Run the four lenses in
   `.claude/rules/adversarial-review.md` (edge cases, deletions, claims,
   verification gaps) as a separate pass before reporting done.

---

## Hard Rules — Never Do These

1. Never enable `@nestjs/swagger` CLI plugin in `nest-cli.json`.
2. Never use `AbortController` for fire-and-forget POST hooks.
3. Never store tokens outside HttpOnly cookies (web) or Keychain (mobile).
4. Never use raw hex values - use Tailwind tokens or CSS variables. The only
   accepted exceptions are listed in `DESIGN.md` §19-E11.
5. Never use relative imports to workspace packages in the backend.
6. Never pass `val | undefined` to optional props
   (`exactOptionalPropertyTypes`). Use conditional spread.
7. Never invent a design value. Colour, spacing, radius, shadow, duration and
   component sizes all come from `DESIGN.md`. A value that does not exist there
   is a §20 governance event, not a local decision.
8. Never overload Tailwind's numeric spacing keys with a semantic scale. See
   `DESIGN.md` §4.2 and `DESIGN_AUDIT_REPORT.md` Part 1 for why.
9. Never ship a screen without its empty, loading and error states.

---

## Backend response envelope access

- **Mobile**: `unwrapBackendResponse(response)` — never `.data.data`
- **Web**: `response.data.data` for payload, `response.data.meta` for pagination
- **Login** nests its tokens: `data.tokens.accessToken` / `refreshToken`, and
  the id is `user.userId`, not `user._id`

---

## OpenAPI Type Generation

```bash
cd packages/shared
pnpm generate          # fetch spec + generate in one step
```

Always use generated types — never write manual API types:

```typescript
import type { ApiSchemas } from '@foodwaste/shared';
type LoginDto = ApiSchemas['LoginDto'];
```

For errors: Observe → Reproduce → Trace → Understand root cause → Fix → Prevent
recurrence.

## Compact instructions

When the conversation is compacted, keep: the branch, the active
`.claude/work/*.md` file and its unchecked tasks, owner decisions with their
date, agents still running and what each owns, and failing gate output (first
error line only). Drop: file contents that can be re-read, passing test output,
finished agents' reports beyond their Decisions and Noticed lines.
