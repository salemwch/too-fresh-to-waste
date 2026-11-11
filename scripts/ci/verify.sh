#!/bin/sh
# Static gates and the production build. Needs no services and no secrets.
#
# The legacy GitHub workflows' gates (ci.yml fast-checks and test build,
# backend-ci-cd.yml fast-checks), plus three source-only checks the repo
# documents as gates: manifest overrides, mobile assets, web design tokens.
# The backend has no `lint` or `type-check` script of its own (its `lint` runs
# `eslint --fix`, which would repair instead of report), so it runs `check:*`
# and is filtered out of the turbo run.
#
# Mobile `check:r8-keep-rules` is deliberately absent: it reads R8's merged
# configuration from a minified release build, which this job never makes, so
# here it could only fail. It belongs to an Android release-build job.
set -eu
. "$(dirname "$0")/lib.sh"

run_step 'tslib helpers' pnpm check:tslib
run_step 'manifest overrides' pnpm check:manifests
run_step 'jest test-count floors' pnpm check:jest-floors
run_step 'repository check scripts' pnpm test:scripts
run_step 'repository scripts lint' pnpm lint:scripts
run_step 'eslint project service' pnpm check:eslint-project-service
run_step 'backend format' pnpm --filter @foodwaste/backend check:format
run_step 'backend types' pnpm --filter @foodwaste/backend check:ts
# Type-aware ESLint over the whole backend outgrew Node's default heap on the
# runner (2 GB: out of memory at 1.99 GB, run 43026123099, 2026-11-11).
run_step 'backend lint' env NODE_OPTIONS=--max-old-space-size=4096 \
  pnpm --filter @foodwaste/backend check:lint
run_step 'lint and types (web, mobile, packages)' \
  pnpm turbo run lint type-check --filter='!@foodwaste/backend' --continue
run_step 'dead code (knip)' pnpm knip:strict
run_step 'mobile assets' pnpm --filter @foodwaste/mobile check:assets
run_step 'web design tokens' pnpm --filter @foodwaste/web check:design
run_step 'build (backend, web, packages)' \
  pnpm turbo run build --filter='!@foodwaste/mobile' --continue

finish
