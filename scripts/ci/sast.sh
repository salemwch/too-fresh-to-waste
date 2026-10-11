#!/bin/sh
# Semgrep with the project's own rules, as the legacy codeql-analysis.yml ran it.
#
# ERROR rules guard defects that were fixed, so any hit is a regression: they
# gate. WARNING rules describe recorded debt (the fail-open ownership guard):
# they are printed on every run and do not gate, which is how the legacy
# workflow treated them too. A WARNING run that errors (bad rule, parse
# failure) still fails the job; only its findings are informational.
#
# The third-party registry rulesets the legacy workflow ran as advisory are not
# here: they pull unpinned rule content at run time and never gated anything.
set -eu
. "$(dirname "$0")/lib.sh"

# The official image sets SEMGREP_IN_DOCKER, which makes `semgrep scan` insist
# on code mounted at /src and stop with "Detected Docker environment without a
# code volume". CI checks the code out elsewhere, so name the directory.
export SEMGREP_SRC_DIRECTORY="$PWD"

semgrep --version

run_step 'custom rules pass their own fixtures' \
  semgrep --test --config .semgrep/wfa-security.yml .semgrep/wfa-security.ts
run_step 'custom rules at ERROR severity (gate)' \
  semgrep scan --config .semgrep/wfa-security.yml --config .semgrep/rules.yml \
  --severity ERROR --error --metrics=off \
  --exclude node_modules --exclude dist --exclude coverage --exclude .semgrep
run_step 'custom rules at WARNING severity (findings reported, not gated)' \
  semgrep scan --config .semgrep/wfa-security.yml \
  --severity WARNING --metrics=off \
  --exclude node_modules --exclude dist --exclude coverage --exclude .semgrep

finish
