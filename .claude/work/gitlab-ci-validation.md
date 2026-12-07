---
status: done
scope: cross-app
gate:
  GitLab pipeline on ci/gitlab-validation - every job green except the two
  recorded under Open questions
---

# GitLab CI, phase 1: validation only

> **Superseded on 2026-10-13.** CI moved to GitHub Actions
> (`.github/workflows/ci.yml`; record in `.claude/work/github-actions-ci.md`)
> after GitLab Free's compute minutes ran out, and `.gitlab-ci.yml` was removed.
> The jobs, scripts and decisions below carried over; the open questions are
> closed there or by the move. Kept as history.

## Intent

GitLab is the authoritative repository, and Render and Vercel deploy its
`master`. The only CI lived in GitHub Actions, which is locked, so nothing had
checked `master` since: the backend `check:format`, `knip:strict`,
`turbo test:ci`, the Semgrep ERROR gate and the high-severity dependency audit
were all failing there and nobody saw it. Phase 1 brings the existing gates to
GitLab, adds secret scanning, and deploys nothing.

## Constraints

- No deployment job, no production credential, no CI/CD variable. Databases are
  job-local services; test JWT secrets are random per run.
- No gate is weakened to turn the pipeline green: no allowlist that could hide a
  credential, no `allow_failure`, no skipped job, no lowered threshold.
- Images pinned by digest. Retries only for infrastructure failure reasons.
- GitLab Free, checked against the docs rather than assumed: 400 compute minutes
  a month; untagged jobs run on `saas-linux-small-amd64` (2 vCPU, 8 GB) at cost
  factor 1. Required approvals, code-owner approval and protected environments
  are Premium; dependency scanning and secret push protection are Ultimate. None
  of them is assumed to exist.

## Tasks & Acceptance

- [x] gitleaks config with a connection-URI rule the default rules lack; history
      baseline of 53 categorized fingerprints (04e24587).
- [x] Docs use placeholders (0a52130f); intentional fixtures carry a same-line
      `gitleaks:allow` with the reason (7a1c7911); the committed Sentry token
      line is removed (828968aa; the token must still be revoked in Sentry).
- [x] Backend `check:format` green: 44 files had drifted after the Prettier 3.9
      bump (7785a1e9); the script reads the root ignore files so it is usable
      after a local build (958becae).
- [x] `knip:strict` at zero again (4869969c, ceb7673d, 9cf5c9e8, a407088b).
- [x] `pnpm audit --audit-level=high` green: Next.js 16.3.8 and handlebars
      4.7.10 (82235b9d).
- [x] Pipeline and `scripts/ci/*` (c29462c2). Valid against GitLab's own
      `ci.json` schema; the same validator rejects mutated variants.
- [x] Mobile suite finishes on a 2-core runner (7189e7a5): see Decisions 9.
- [x] Semgrep ERROR gate meaningful again (7c771a06): see Decisions 10.
- [x] Every job reproduced locally in its pinned image (Measurements).
- [x] `packages/shared` coverage gate: two tiers, see Decisions 11. 712 tests;
      every live util and the password policy at 100% per file.
- [x] `secrets:tree`: Upstash rotated by the owner (2026-10-12), then
      `redis.config.spec.ts` moved to RFC 2606 hosts (Decisions 12). The pinned
      gitleaks image finds no leaks in the tracked tree.
- [x] ~~`test` job, backend integration: the two migration suites refuse the CI
      Mongo host `mongo` (Decisions 13). OWNER DECISION.~~ - retired 2026-12-07:
      GitLab dropped 2026-10-13, CI runs on GitHub only
- [x] First pipeline observed on GitLab (abde9b66, owner-supplied logs): 4 jobs
      green; `secrets:tree` and `test` red for the reasons above.
- [x] ~~GitLab settings (owner): protect `master`; Merge checks > "Pipelines
      must succeed" once the two red jobs are resolved (leave "Skipped pipelines
      are considered successful" off); keep "Minimum role to use pipeline
      variables" at `no_one_allowed`; keep the job token limited to this
      project; a weekly scheduled pipeline (runs `secrets:history` and
      `deps:audit`).~~ - retired 2026-12-07: GitLab dropped 2026-10-13; the
      frozen project is deleted from docs/owner-checklist.md

## Measurements

Local reproduction in the pinned images, job and services pinned to 2 cores (the
shape of `saas-linux-small-amd64`; this machine's cores are not GitLab's, so
treat times as indicative). Docker here had 7.8 GB in total, so the job got 6 GB
instead of 8.

| Job               | Result                                                                                                                                                                      | Time                                                                                    |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `verify`          | all gates pass (after dropping the R8 check, Decisions 3)                                                                                                                   | gates 265 s; clone 5 s; install 744 s cold on a home line, not representative           |
| `test`            | unit: backend 163 suites / 2,706, web 54 / 1,429, mobile 169 / 2,760 / 430 snapshots, shared 41 tests (fails its threshold); replica set initialised in a service container | unit step ran 4 workspaces concurrently; backend alone 348 s                            |
| `test` (rest)     | `test:db` 27 suites / 435 and the index gate (no drift, 0 extra) verified on the host against a local replica set                                                           | 150 s; the Linux end-to-end run was stopped by the host for low memory and not repeated |
| `sast:semgrep`    | fixtures, ERROR gate (0 findings, 0 errors), WARNING report (2 known findings)                                                                                              | 30 s including clone                                                                    |
| `secrets:changes` | 14 branch commits, no leaks; a disposable fake credential fails it                                                                                                          | under 10 s                                                                              |
| `secrets:tree`    | fails: 3 findings, the Upstash URL in `redis.config.spec.ts`                                                                                                                | 7 s                                                                                     |
| `secrets:history` | 53 findings, 53 known, 0 new                                                                                                                                                | 11 s                                                                                    |
| `deps:audit`      | 0 at high or above (4 lower, 2 accepted)                                                                                                                                    | host run                                                                                |

Budget, estimated: an MR pipeline runs `verify` (about 8-10 min with install),
`test` (about 12-18 min), and four small security jobs (about 2-3 min together),
so roughly 25-30 compute minutes. 400 minutes covers about 13-16 pipelines a
month. Pushing without an open MR only runs pipelines on `ci/*` branches and
`master`. Levers before paying: turbo cache in GitLab cache, `rules:changes` so
`test` skips doc-only changes, then a self-hosted runner.

## Decisions

1. **Scripts, not inline YAML.** Every job runs one `scripts/ci/*.sh`, so any
   job can be reproduced locally in the same image; the YAML only orchestrates.
2. **Two node jobs (`verify`, `test`), not one per gate.** Each node job pays a
   fixed overhead (image pull, clone, cache restore, install) out of a
   400-minute month. Inside a job every step runs and the job fails once at the
   end, so one pipeline still reports every broken gate.
3. **Gate set: the legacy GitHub gates plus three cheap source checks.** The
   legacy set is `ci.yml` (fast-checks, test), `backend-ci-cd.yml` (fast-checks,
   integration-tests, index gate) and the Semgrep job of `codeql-analysis.yml`.
   Added, because the repo documents them as gates and they read only source:
   `check:manifests`, mobile `check:assets`, web `check:design`. Mobile
   `check:r8-keep-rules` was added and then taken out again: it reads R8's
   merged configuration from a minified release build
   (`android/app/build/outputs/mapping/productionRelease/configuration.txt`), so
   in a job that builds no Android release it fails on every run. It belongs to
   the release-build job of phase 2. Locally it passed only because this machine
   keeps old release-build output. The legacy secret scan (`trufflehog@main`,
   unpinned) is replaced by the pinned gitleaks jobs. Left out of phase 1:
   Android builds (an SDK image and long runtimes on a 2-vCPU runner), k6 and
   ZAP (they need the full stack through docker-in-docker), and image builds and
   deploys (they need registry or provider credentials).
4. **Replica set member registered as `localhost:27017`.** mongod rejects a
   configuration in which no member resolves to itself, and a service container
   cannot always resolve its own alias. Clients use `directConnection=true`, as
   the legacy job did.
5. **Semgrep: ERROR gates, WARNING is reported.** Same policy as the legacy job.
   Its third-party registry rulesets are dropped: unpinned rule content fetched
   at run time, advisory only, and Free has no SARIF consumer.
6. **History is compared, never allowlisted.** Known findings print on every run
   with their category; a new fingerprint fails the job. The list holds no
   secret values and gitleaks never reads it.
7. **Cache.** The pnpm store (2.4 GB) is keyed on `pnpm-lock.yaml`; only
   `verify` on the default branch uploads it (`PNPM_CACHE_POLICY`), so branch
   pipelines never pay an upload.
8. **No turbo cache in phase 1.** Measure first; it is the first lever if the
   minute budget is short.
9. **Mobile Jest must exit in one worker.** On 2 cores Jest runs in band, inside
   its own process, and the suite never exited: 33 TanStack Query GC timers (up
   to 1 h) and three armed 30 s location timeouts kept it alive, and a
   `jest.now()` call from the react-native preset's requestAnimationFrame after
   teardown made it exit 1 with every test green. Fixed at the source (a
   TimeoutProvider that unrefs TanStack timers, tests that complete their
   requests, a requestAnimationFrame polyfill that does not touch `jest`), not
   with `--forceExit`, which would hide the next leak.
10. **Semgrep in GitLab.** The official image sets `SEMGREP_IN_DOCKER` and then
    insists on code at `/src`; `sast.sh` exports `SEMGREP_SRC_DIRECTORY`. Two
    rules had gone stale: one exempted only `main.ts` after the global
    ValidationPipe moved to `common/errors/validation-pipe.ts`, and one did not
    parse at all, so it never ran.

11. **Shared coverage gate: two tiers, not one lowered number** (2026-10-12).
    Option (a) above would have made the job green while the delivery-fee split
    (money) and the password policy (security) stayed untested. Instead: tests
    first for every module an app imports (deliveryFee, order, api, date and
    format utils, password policy, loyalty tiers), then `jest.config.js` on the
    shared `@foodwaste/jest-config` base with per-file 100% on `src/utils/**`
    and `src/validation/**` (a glob key applies to each file on its own, and
    matched files leave the global pool), and a measured floor for the remainder
    (5 / 5 / 16 / 5). Barrels, generated types and enums are not measured:
    declarations have nothing to cover. Most zod schemas have no consumer in any
    app, so tests for them would cover dead code. Gate proven: an untested util
    file fails it, and skipping the split tests drops deliveryFee.ts to 28.57%
    branches and fails it.
12. **Secret-shaped fixtures move to documentation hosts.** The rotated Upstash
    URL and the `secret` fixtures in redis.config.spec.ts now use
    `cache.example.com`, which the connection-URI rule already allowlists, so no
    `gitleaks:allow` exception was needed and the assertions are unchanged.
13. **Integration suites vs the CI Mongo alias: not resolved.** On GitLab the
    service is reached as `mongo`; the two fix-wrongly-expired-orders suites and
    the migration CLI accept only loopback, by design (the CLI decides "local"
    from the URI alone, never from a variable). Locally they pass because
    compose publishes the port on localhost. A loopback relay in the job
    (127.0.0.1:27017 to mongo:27017) was proposed and blocked by this session's
    permission classifier as weakening a safety guard; it is the owner's call.
    Not chosen: adding `mongo` to the allowlists (the CLI would still call it
    remote, and widening it weakens a production guard) or an env-var allowlist
    (contradicts the CLI's documented rule).

- **2026-10-13 - Superseded: CI runs on GitHub Actions.** The loopback relay
  chosen in Decision 13 is removed with `.gitlab-ci.yml`: on GitHub-hosted
  runners MongoDB listens on the runner's own 127.0.0.1, so the migration
  suites' loopback-only guard holds as written, with no relay and no exception.
  See `.claude/work/github-actions-ci.md`.

## Open questions

- **Blocking, owner decision: Decisions 13.** Options: (1) the loopback relay,
  which changes only scripts/ci and keeps every guard as written; (2) run mongod
  inside the job container so the database really is local (slower, bigger
  image); (3) exclude the two migration suites from CI and keep them a local
  pre-run gate for that migration only.
- **Non-blocking, defects found by the new shared tests** (pinned at current
  behaviour, each test says "flip when fixed"): `getEstablishmentImage` throws
  on a deleted establishment (`null` populate); `isExpired` returns false for an
  unparseable date and true for `null`; `formatCountdown` renders "NaNh NaNm";
  shared `unwrapBackendResponse` rejects every real response (expects a string
  status; unused, mobile has its own); `splitDeliveryFee` does not conserve
  sub-cent fees (unreachable today: fees are whole TND); `COMMON_PASSWORDS` can
  never match a password that passes the regex.

- **Superseded by Decisions 11: the `packages/shared` coverage gate.** The 80%
  global threshold dates from the initial commit and was vacuous until the
  package's first spec (2026-09-21); since then `test:ci` fails on every run
  (statements 5%, branches 18.55%, lines 4.45%, functions 5.61%). Options: (a)
  set a floor just below current, as 3dd29dfc did for the backend (statements 4,
  branches 18, lines 4, functions 5), keeping 80% as the documented destination;
  (b) write tests first (the pricing and order utilities matter most), which
  still leaves the package far from 80%; (c) leave it red. Recommendation: (a)
  now, (b) for `deliveryFee` and `order.utils` next. Not applied: lowering a
  threshold to pass a gate is the owner's call.
- Non-blocking: whether real GitLab durations match the estimate above.

## Closed (2026-12-06 audit)

Retired: the project moved to GitHub only on 2026-10-13; GitLab CI no longer
runs.
