---
status: done
scope: cross-app
gate: >-
  GitLab merge request pipeline green (verify, test, build:image, security
  jobs); pnpm check:lockfile; adversarial review
  (.claude/rules/adversarial-review.md)
---

# Production-readiness remediation, batch 1 (no-cost items)

## Intent

Close the first no-cost findings from the 2026-10-12 production-readiness audit
(kept privately by the owner): the release gate must fail when a test suite runs
nothing, CI must build the image Render ships, open-ended dependency overrides
must stop being able to jump majors, the refund index migration must have a
written plan before its last step, and the team needs executable rollback,
restore and credential-compromise procedures.

## Constraints

- Nothing that needs a paid plan (Vercel Pro, a paid Render instance, a paid
  Atlas tier). Those findings stay open until the owner upgrades.
- No resolved dependency version may change: the overrides are bounded, not
  bumped.
- CI images pinned by digest, as the rest of `.gitlab-ci.yml`.
- Production data is never touched by this batch. The refund index drop (D3) is
  documented and run by the owner, outside a deploy window.

## Tasks & Acceptance

- [x] **Zero-test runs fail the gate** (audit F-15). `--passWithNoTests` removed
      from `test:ci` in shared, web and mobile. Proof: each still finds its
      suites (shared 9, web 54, mobile 169), and a run matching no tests now
      exits 1 where the old flag exited 0. The local `test` scripts of mobile
      and shared keep the flag; web's never had it.
- [x] **CI builds the production image** (audit F-13). New job `build:image`
      (`scripts/ci/build-image.sh`) builds `apps/food-waste-backend/Dockerfile`
      with the repository root as context, as Render does. It then runs work
      through the native modules the API loads, each resolved the way the API
      reaches it: argon2 hash, zstd round trip (through mongoose's driver),
      sharp encode, Sentry profiler load. Docker-in-Docker with TLS,
      `docker:29.7.2-cli` and `docker:29.7.2-dind` pinned by digest. Runs on
      master, schedule, `ci/*` branches, and merge requests that change what the
      image is built from. Accepted when the job is green on this MR.
- [x] **Backend base image pinned by digest** (audit F-13, 2026-10-16). The
      three `FROM node:24.11.1-alpine` lines carry the multi-arch index digest
      `sha256:682368d8…` (read with `docker buildx imagetools inspect`, and
      matched against Docker Hub's tag listing). Dependabot's docker ecosystem
      already watches the Dockerfile and updates tag and digest together. The
      stale header comment ("rebuilt with npm") now says `pnpm -r rebuild`.
      `apk add` stays unpinned: Alpine drops old package versions from its
      mirrors, so a pinned `apk` version breaks the build within weeks; the base
      digest already fixes the Alpine release.
- [x] **Open-ended overrides bounded** (audit F-14). 14 `">=x"` values are now
      `"^x"`, at the resolved major. Resolved package set and snapshots
      identical to `HEAD`; recorded in `.claude/rules/dependencies.md`
      (2026-10-12).
- [x] **Both regressions now fail CI.** `scripts/check-manifest-overrides.mjs`
      (`check:manifests`, run in `verify`) rejects open-ended override ranges
      and `--passWithNoTests` in any `test:ci`. Mutation-checked: each
      reintroduction exits 1; the clean tree passes.
- [x] **Refund index migration has a plan of record**
      (`.claude/work/refund-index-migration.md`). The script now refuses a
      connection string with no database and prints its target first
      (unit-tested, mutation-checked). D0, D1 and the same-day backup are done
      with evidence; D2-D6 are owner steps.
- [x] **Runbooks** (audit F-11): `docs/runbooks/` backup and restore, rollback,
      credential compromise, with a drill log. Accepted when each has been
      walked through once and logged (owner).

## Decisions

1. **2026-10-12 - `build:image` is a check, not a release artifact.** Render
   still builds its own image. Building once and deploying that digest is the
   later step; it needs a registry and a deploy credential this batch avoids.
2. **2026-10-12 - The smoke test runs work through the native modules.** The
   Dockerfile already fails the build when the zstd `.node` file is missing, the
   failure it records. It checks nothing else: not that the addons load and run
   on this image, and not argon2, sharp or the Sentry profiler at all.
3. **2026-10-12 - `uuid` divergence recorded, not fixed.** The backend declares
   14.0.2 and the tree installs 14.0.0. The fix moves the override to `^14.0.2`,
   which changes a resolved production version; this batch promised not to.
4. **2026-10-12 - Adversarial review run as four separate agents.** It found a
   smoke test that would always fail (`mongodb` is a backend devDependency,
   pruned from the image), a WebSocket revocation gap, wrong-target paths in the
   migration and restore procedures, and several false claims in these
   documents. All were fixed before the first commit, except the items below.

## Not fixed in this batch (known, recorded)

- **WebSocket sessions ignore revocation (new finding, F-25).** The socket
  handshake checks only the token signature
  (`websocket/websocket.gateway.ts:65-72`), not account status or token version,
  and open sockets are never re-checked. A suspended or logged-out user keeps
  live sockets and can open new ones until the access token expires (15 minutes
  by default). Needs a code fix with tests; next batch.
- **Nothing proves `build:image` ran.** A rule that never matches, or a deleted
  job, leaves a green pipeline that Render will deploy. The protection is review
  of `.gitlab-ci.yml` changes.
- **Render's release gate is a dashboard setting.** `render.yaml` does not
  describe the live service (audit F-20).
- **Infrastructure failures in `build:image` are not retried.** A Docker Hub
  rate limit or registry error inside the job is a `script_failure`, which the
  retry policy deliberately excludes. Re-run the job by hand.
- **The smoke test does not boot the API.** It would need production-shaped
  configuration.

## Corrections to the audit report

- F-21: the `COOKIE_SECRET` fallback to `JWT_SECRET` (`main.ts:351-353`) cannot
  happen in production; `config/env.validation.ts:164-167` makes the variable
  required there.
- F-14: 14 overrides were open-ended, not 15 (`@babel/core` was bounded).
- F-13: "never built in CI" holds for GitLab. The legacy GitHub workflow
  (`.github/workflows/backend-ci-cd.yml`) built the image until Actions were
  locked.

## Open questions

- Non-blocking: GitLab.com hosted runners must allow the privileged
  Docker-in-Docker service. The first MR pipeline answers it.

## Status note (2026-11-12)

Closed on code evidence in `open-work-2026-11-12.md`: every task is checked and
the work is on master. Its gate ran when it merged; it was not re-run for this
note.
