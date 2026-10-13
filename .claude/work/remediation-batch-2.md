---
status: done
scope: cross-app
gate: >-
  pnpm turbo run test:ci --continue; backend test:db; backend check:ts; mobile
  type-check; pnpm check:lockfile; node scripts/check-manifest-overrides.mjs;
  adversarial review (.claude/rules/adversarial-review.md). The GitLab merge
  request pipeline is the final gate once compute minutes are available.
---

# Production-readiness remediation, batch 2 (no-cost items)

## Intent

Close the next no-cost findings from the 2026-10-12 production-readiness audit:
code owners and dead GitHub automation (F-24, F-17), personal data in mobile
Sentry reports (F-18), the production uploads folder and docs link (F-21), the
Android release identity (F-23), the remaining test-gate gaps (F-15) and the
platform-neutral part of dependency monitoring (F-14).

Shipped on branch `refactor/session-records-and-revocation-fallback` (!118),
after the session-revocation work, because GitLab CI has no compute minutes left
this month and the owner chose to keep going without CI.

## Constraints

- Nothing that needs a paid plan.
- No resolved dependency version changes; no install behaviour changes.
- Every gate is run locally, because CI cannot run (GitLab Free quota, 400
  compute minutes, reset on the 1st of the month).

## Tasks & Acceptance

- [x] **F-24 / F-17** (59a2b822). `.gitlab/CODEOWNERS` with paths that exist;
      stale GitHub workflows, dependabot.yml and ZAP rules removed.
- [x] **F-18** (fa707e58). Mobile Sentry: `sendDefaultPii: false`, every event
      and breadcrumb scrubbed (`sentryScrub.ts`, 16 tests), replay masked.
- [x] **F-21** (3ebcc7a5). `/uploads` and the docs link only outside production;
      unused LocalStorageService deleted.
- [x] **F-23** (b0d44228). A production release fails at preBuild without an
      explicit positive `VERSION_CODE`; versionName from package.json; the
      Fastlane build lane builds the production flavor only;
      `docs/runbooks/android-release.md`. Verified with Gradle: fails without
      it, passes with `VERSION_CODE=999` and with `-PVERSION_CODE=1000`.
- [x] **F-15** (6cbee0a4). Minimum passed-test floor per workspace
      (`min-tests-reporter.js`); coverage floors ratcheted; EmailService and all
      six email templates rendered for real in a test; dead e2e/load configs
      removed. `pnpm turbo run test:ci` green at the new floors; the floor
      proven to fail a real run.
- [x] **F-14, platform-neutral part** (9c0abf3e). One build-script allowlist in
      pnpm-workspace.yaml, enforced by `check:manifests`.
- [x] **F-14, update automation and scheduled pipeline** (2026-10-13, after the
      move to GitHub). `.github/dependabot.yml` (npm, GitHub Actions, Docker,
      Gradle; weekly, grouped, 7-day cooldown) with security updates on; the CI
      workflow runs weekly (dependency audit and full-history secret scan). The
      two `next@15` alerts (dev-only, via react-email) get their own override
      PR; the `braces` alert was dismissed with the reason already recorded in
      dependencies.md.

## Decisions

1. **2026-10-13 - The test floor counts passed tests, not total.** A suite
   turned into `describe.skip` still counts in the total, so the total would
   miss exactly the failure it exists for.
2. **2026-10-13 - The floor is skipped on narrowed and already-failed runs.** A
   run filtered by path, name, changed files, shard or watch is meant to run
   fewer tests; a failed run already fails, and a second message would bury the
   real one.
3. **2026-10-13 - The reporter's own tests use node:test.** The jest-config
   package configures Jest and has no Jest dependency; node:test needs none and
   keeps the lockfile unchanged.
4. **2026-10-13 - Email templates are tested through EmailService, not in their
   own package.** The backend is their only consumer, and the test then covers
   the seam actually used: link building, encoding, escaping, delivery.
   `@react-email/render` is transpiled by ts-jest so its dynamic `import()`
   works, rather than mocking the renderer.
5. **2026-10-13 - packages/ui gets no suite.** Radix wrappers with no logic of
   their own; the web suite renders them unmocked.
6. **2026-10-13 - The build-script allowlist keeps what pnpm already applied.**
   pnpm used the pnpm-workspace.yaml list (12 entries); the six extra root
   entries never ran. Taking the union would have turned on, among others, a
   node-gyp compile of `@mongodb-js/zstd` on every developer install. The six
   are listed in `ignoredBuiltDependencies` with the reason each works without
   its script.
7. **2026-10-13 - REVERSES 6.** Decision 6 was wrong about which list pnpm
   applied. With both present, pnpm 10.17 runs the root package.json list and
   ignores the yaml one; `pnpm config get` prints the yaml one, which is what 6
   trusted. Proven by a two-package experiment and by clean installs of the
   whole workspace before and after (f3ce602c). The yaml now holds the list pnpm
   actually applied (16 entries, minus three names not in the tree), and only
   `@sentry/node-cpu-profiler` is ignored on purpose. Found by the
   deletion-check review lens: zstd.node existed locally, which 6 could not
   explain.
8. **2026-10-13 - Review round (four separate lens agents), fixes:**
   - Sentry: scrubbing recursive and key-substring based; contexts, tags,
     logentry, request bodies, header values, mechanism data and transaction
     spans visited (`beforeSendTransaction`); the whole init moved to
     `utils/sentryInit.ts`, tested on the object `Sentry.init` receives, with
     the privacy options applied last.
   - Backend: `/public` and `/uploads` removed, not repaired. From
     `dist/main.js` they resolved to `apps/public` and `apps/uploads`, which do
     not exist, so they served nothing anywhere, and nothing linked to them. The
     Swagger mount and the docs link share one tested decision
     (`swagger-exposure.ts`).
   - Android: versionCode limited to 1..2100000000 (Play's maximum) with the
     clear message instead of a NumberFormatException; `-PVERSION_CODE` wins
     over the environment; `build:android:bundle` builds the production AAB;
     CLAUDE.md and gradle.properties name the requirement.
   - Test gates: a real-Jest run proves the reporter fails a run;
     `check:jest-floors` (CI verify) fails a workspace config without a floor;
     `test:scripts` (CI verify) tests both check scripts; jest-config runs its
     test files by name, since `node --test` exits 0 when it finds none.
   - Email: WaitlistEmail rendered in a real-MongoDB integration spec; expiry
     copy, the Google label and the Google-linked copy asserted.
9. **2026-10-13 - Released from GitHub, verified.** Render deployed 49347590
   (this batch and !118) at 17:42 UTC when the owner connected the repository,
   then bcec7db2 after CI passed. Verified: liveness reports the commit, public
   routes 200 and guarded ones 401 as designed, every web page 200, and no
   Sentry issue first or last seen in the two hours after.

## Corrections to the audit report

- F-23: the `production` Fastlane lane promotes beta to production with a 10%
  staged rollout; it does not upload to beta. The real defects were the
  versionCode default and the build lane building every flavor.
- F-15: `--passWithNoTests` had already been removed from every `test:ci` in
  batch 1.

## Corrections to this batch's own commit messages

- fa707e58 says the user stays identified by id via `Logger.setUserId`. That
  method has no caller, so Sentry events carry no user id at all. Less data, not
  more; wiring a user id is a separate, deliberate change.
- fa707e58 says every event is scrubbed. Transactions and nested values were
  not, until the review round (Decision 8).
- 3ebcc7a5 says the route served `apps/food-waste-backend/uploads`. It served
  `apps/uploads`, which does not exist (Decision 8).
- 9c0abf3e: reversed by f3ce602c (Decision 7).
- 6cbee0a4 says all six templates are rendered; it was five until the waitlist
  spec.
- 59a2b822 says Renovate replaces Dependabot. Nothing does yet; that waits for
  the platform decision below, and the renovate.json CODEOWNERS line was
  removed.

## Known, not fixed here

- Stale module design docs (`src/*/**.md`) still describe `*.e2e-spec.ts` files
  that never existed. Their runnable commands were corrected; the prose is a
  separate docs cleanup.
- `main.ts` is not importable in a test; the decisions it takes are extracted
  and tested, and the boot smoke test proves the wiring.
- **Production index creation has no automated path.** The deleted GitHub
  workflow ran `db:create-indexes` against production on master; GitLab CI only
  runs it against a throwaway database. It stopped when Actions were locked.
  Owner step after any schema index change, until CI can do it.
- `scripts/check-secret-age.js` lost its only caller (a GitHub workflow), and
  several docs still cite GitHub workflows. Both depend on the platform
  decision.
- The ZAP baseline, license compliance, IaC scan and CodeQL had no GitLab
  equivalent and are not replaced (platform decision).
- Backend `test:unit`, `test:security` and `test:integration` pass the Jest 30
  flag `--testPathPatterns`; under the installed Jest 29.7 it is ignored and
  they run the whole suite. Pre-existing.
- `pnpm <script> -- --flag` passes `--` to Jest as a path pattern, so the run
  finds nothing (local `test` scripts keep `--passWithNoTests`, so it is green).
  Pre-existing; recorded in project memory.
- Native (Java/NDK) crashes bypass the JS scrubber; Sentry server-side scrubbing
  is the owner step for that layer.

## Open questions

- **Resolved 2026-10-13: the owner moved to GitHub** (Education, Pro). CI,
  Render and Vercel run from GitHub; see .claude/work/github-actions-ci.md.
- **Was blocking for the rest of F-14: CI platform.** GitLab Free has 400
  compute minutes a month (spent by 2026-10-13); the owner has GitHub Education
  (Pro, 3,000 minutes). The GitHub account showed a billing lock on 2026-09-15
  and Dependabot runs still failed at startup on 2026-10-12. Decision is the
  owner's.
