---
status: done
scope: cross-app
gate: >-
  The `ci` gate job green on the pull request (it requires every other job);
  actionlint 1.7.7 on the workflow.
---

# CI on GitHub Actions

## Intent

Run the repository's CI on GitHub Actions after GitLab Free's 400 compute
minutes ran out (2026-10-13), make it the release gate for Render and Vercel,
and keep a run short enough to wait for: about 3 minutes when nothing relevant
changed, under 5 for a typical change.

## Constraints

- No paid runners, no third-party actions, no repository secrets in CI.
- Every gate GitLab CI had stays a gate; nothing is loosened to save time.
- Render deploys `master` only after CI passes; Vercel deploys every push.

## Tasks & Acceptance

- [x] Port the jobs (#114): verify, test, build image, secrets (new commits /
      tree / weekly history), sast, deps audit; all green on GitHub.
- [x] Harden the repository: Actions limited to GitHub-owned actions with SHA
      pinning required, read-only default token; every checkout keeps no
      credentials.
- [x] Speed (#115, #116): per-workspace unit matrix, integration in parallel,
      turbo cache kept between runs (integration included), backend unit suite
      in three shards joined by `unit (backend)`.
- [x] One required check: `ci`, green only when every job passed or was skipped
      by its own condition; ruleset 14702357 requires it.
- [x] Render and Vercel deploy from GitHub; first releases verified.
- [x] Post-migration cleanup: GitLab CI files, relay and log sections gone;
      CODEOWNERS in `.github/`; Dependabot; root scripts linted in CI.

## Measurements

| Run                                  | Wall clock |
| ------------------------------------ | ---------- |
| First GitHub run (one test job)      | 13 min     |
| #115 cold (no cache)                 | 7.2 min    |
| #115 warm (nothing relevant changed) | 3.0 min    |
| #116 backend change (three shards)   | 5.6 min    |

Billed minutes are the sum of jobs, each rounded up to a minute, so they run
higher than wall clock; the cache cuts both.

## Decisions

1. **2026-10-13 - The billing lock was the cause, proven before any YAML
   change.** Every run ended `startup_failure` with zero jobs; a dispatch with
   the Actions policy relaxed failed the same way, so neither the workflow nor
   the policy was at fault. The owner added a payment method; jobs then ran.
2. **2026-10-13 - Secret scans run the gitleaks image with no credentials.**
   actions/checkout keeps credentials outside `.git`, so a container cannot use
   them; a full-depth checkout already has every ref, so the scripts skip their
   fetch. A JWT-shaped test fixture was rebuilt at run time and its history
   occurrence listed as TEST-FIXTURE.
3. **2026-10-13 - Ruleset: PR required, 0 approvals, `ci` required, scoped to
   the default branch.** A solo author cannot approve their own pull request, so
   green CI is the reviewer. The owner's first ruleset targeted all branches,
   which would have blocked every feature-branch push; it was narrowed to the
   default branch. Admin bypass was left as the owner set it.
4. **2026-10-13 - Test results are cached by turbo only after proving the hash
   covers what matters.** Editing a dependency package (jest-config presets)
   changes a dependent suite's hash; the integration task also hashes the CI
   scripts it runs and the MongoDB/Redis image digests; ports pass through
   without entering the hash.
5. **2026-10-13 - Shards move the gates, never loosen them.** Each shard turns
   off the coverage floor and min-tests-reporter leaves shards alone;
   `scripts/ci/merge-test-shards.mjs` applies both to the joined result. Proven:
   merged counts equal the unsharded run exactly on every metric (statements
   9212/35738 ... 2,871 tests).
6. **2026-10-13 - Doc-only changes are not skipped with path filters.** A
   required check that never reports blocks the pull request; the turbo cache
   makes such runs cheap instead.
7. **2026-10-13 - The loopback relay is gone.** It existed for GitLab's Docker
   executor; on GitHub runners MongoDB listens on the runner's loopback, which
   is what the migration suites' guard requires.

## Known, not fixed here

- `build image` (about 2.7 min) has no Docker layer cache: the buildx GHA cache
  needs third-party actions or the runtime token, both outside the current
  policy. It is not on the critical path.
- Root `scripts/` lint reports `no-unsafe-*` warnings (untyped `JSON.parse`
  results); warnings do not gate anywhere in this repository.
- `check:docs` (backend, local `check:all` only) fails: 31 modules have no
  README. Pre-existing, outside CI.
- The two `next@15` advisories (dev-only, react-email) get their own override
  PR.
- Owner actions: delete the suspended Render service `too-fresh-to-waste`
  (srv-d9u24dpt0dsc73ccmpb0, still on GitLab); archive the GitLab group project
  and the `support1336` mirror once nothing is needed from them; revoke the
  GitLab access token that was kept in `gitlab-token.md` (the local file is
  gone; revocation is done on GitLab).

## Open questions

None.
