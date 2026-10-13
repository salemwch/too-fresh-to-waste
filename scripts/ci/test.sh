#!/bin/sh
# Every test suite: the unit suites (test-unit.sh), then the integration
# suites, index gate, build and boot test (test-integration.sh). GitHub Actions
# runs the two as parallel jobs; this runs both in one go, for a local run or a
# single-job CI. Both always run; the exit status fails if either failed.
set -u
dir=$(dirname "$0")

sh "$dir/test-unit.sh"
unit=$?
sh "$dir/test-integration.sh"
integration=$?

[ "$unit" -eq 0 ] && [ "$integration" -eq 0 ]
