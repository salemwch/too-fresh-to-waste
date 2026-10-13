#!/bin/sh
# Scans only the commits this pipeline brings in, so a new leak fails the
# change that introduced it. Findings already in history are the job of
# secrets-history.sh; a credential still in the tree is the job of
# secrets-tree.sh.
#
# Range: a pull request scans everything it adds to its base (CI_DIFF_BASE_SHA). A branch push scans from
# the previous tip when that commit is still present, otherwise (new branch,
# force push) from where the branch left the default branch.
set -eu

git config --global --add safe.directory "$CI_PROJECT_DIR"
zero=0000000000000000000000000000000000000000

if [ -n "${CI_DIFF_BASE_SHA:-}" ]; then
  base=$CI_DIFF_BASE_SHA
elif [ "${CI_COMMIT_BEFORE_SHA:-$zero}" != "$zero" ] &&
  git cat-file -e "${CI_COMMIT_BEFORE_SHA}^{commit}" 2>/dev/null; then
  base=$CI_COMMIT_BEFORE_SHA
else
  # A full-depth checkout already has the default branch; fetch only if not.
  if ! git rev-parse --verify --quiet "refs/remotes/origin/$CI_DEFAULT_BRANCH" >/dev/null; then
    git fetch --quiet origin "+refs/heads/$CI_DEFAULT_BRANCH:refs/remotes/origin/$CI_DEFAULT_BRANCH"
  fi
  base=$(git merge-base "origin/$CI_DEFAULT_BRANCH" "$CI_COMMIT_SHA")
fi

count=$(git rev-list --count "$base..$CI_COMMIT_SHA")
echo "Scanning $count commit(s): $base..$CI_COMMIT_SHA"
if [ "$count" -eq 0 ]; then
  echo 'No new commits to scan.'
  exit 0
fi

gitleaks git . --log-opts="$base..$CI_COMMIT_SHA" --config .gitleaks.toml \
  --redact=100 --no-banner --verbose --exit-code 1
