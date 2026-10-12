#!/bin/sh
# Scans the committed tree at this commit: what anyone cloning it receives.
#
# It reads a `git archive` export rather than the checkout, so it sees exactly
# the committed files and nothing the runner added. Any finding fails, with no
# baseline: a credential in the current tree is a live exposure, not history.
set -eu

git config --global --add safe.directory "$CI_PROJECT_DIR"
tree=$(mktemp -d)
git archive --format=tar "$CI_COMMIT_SHA" | tar -x -C "$tree"

gitleaks dir "$tree" --config .gitleaks.toml \
  --redact=100 --no-banner --verbose --exit-code 1
