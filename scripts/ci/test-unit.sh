#!/bin/sh
# Unit suites with coverage, through turbo. Needs no services.
#
# Turbo runs in strict env mode and builds what each suite depends on, and its
# cache replays a suite whose inputs (its package, the packages it depends on,
# the lockfile, tsconfig.base.json, NODE_ENV and CI) have not changed. Extra
# arguments are turbo filters, so CI can run one workspace per job:
#
#   sh scripts/ci/test-unit.sh --filter=@foodwaste/mobile
#
# With CI_AFFECTED_DIR set (a pull request that changed only backend source,
# scripts/ci/plan.sh), only the tests related to the change run
# (scripts/ci/affected-tests.mjs). The coverage and test-count floors judge a
# whole suite, so they are left to the full runs.
set -eu
. "$(dirname "$0")/lib.sh"

label="unit tests with coverage (${*:-all workspaces})"
if [ -n "${CI_AFFECTED_DIR:-}" ]; then
  label="$label, tests related to the change"
  related=$(node "$(dirname "$0")/affected-tests.mjs" "$CI_AFFECTED_DIR")
  # shellcheck disable=SC2086 # one argument per path
  set -- "$@" -- '--coverageThreshold={}' --reporters=default --passWithNoTests --findRelatedTests $related
fi

run_step "$label" pnpm turbo run test:ci --continue "$@"

finish
