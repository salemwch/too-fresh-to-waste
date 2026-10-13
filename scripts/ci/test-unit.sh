#!/bin/sh
# Unit suites with coverage, through turbo. Needs no services.
#
# Turbo runs in strict env mode and builds what each suite depends on, and its
# cache replays a suite whose inputs (its package, the packages it depends on,
# the lockfile, tsconfig.base.json, NODE_ENV and CI) have not changed. Extra
# arguments are turbo filters, so CI can run one workspace per job:
#
#   sh scripts/ci/test-unit.sh --filter=@foodwaste/mobile
set -eu
. "$(dirname "$0")/lib.sh"

run_step "unit tests with coverage (${*:-all workspaces})" pnpm turbo run test:ci --continue "$@"

finish
