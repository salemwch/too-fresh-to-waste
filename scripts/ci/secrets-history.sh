#!/bin/sh
# Full-history scan of every branch and tag, compared with the known list.
#
# A commit cannot remove a secret from history, so every finding already in
# history is listed in .gitleaks-known-history.txt with its category (an
# incident whose credential must be rotated, a test fixture, a documentation
# example). Known findings are printed on every run; a finding missing from
# the list fails the job. The list holds fingerprints, never secret values,
# and gitleaks does not read it: it is a comparison list, not an ignore list.
set -eu

git config --global --add safe.directory "$CI_PROJECT_DIR"
# GitHub Actions checks out with fetch-depth 0, which already brings every
# branch and tag, and keeps no credentials for a container to fetch with.
if [ -z "${CI_ALL_REFS_FETCHED:-}" ]; then
  git fetch --quiet --tags origin '+refs/heads/*:refs/remotes/origin/*'
fi

work=$(mktemp -d)
gitleaks git . --log-opts='--all' --config .gitleaks.toml \
  --redact=100 --no-banner --exit-code 0 \
  --report-format json --report-path "$work/report.json"

grep -o '"Fingerprint": *"[^"]*"' "$work/report.json" |
  sed 's/.*"\([^"]*\)"$/\1/' | LC_ALL=C sort -u >"$work/found"
grep -v '^[[:space:]]*#' .gitleaks-known-history.txt |
  sed -e 's/[[:space:]][[:space:]]*#.*$//' -e '/^[[:space:]]*$/d' |
  LC_ALL=C sort -u >"$work/known"

LC_ALL=C comm -12 "$work/found" "$work/known" >"$work/matched"
LC_ALL=C comm -23 "$work/found" "$work/known" >"$work/new"
LC_ALL=C comm -13 "$work/found" "$work/known" >"$work/missing"

echo "History findings: $(wc -l <"$work/found")" \
  "(known: $(wc -l <"$work/matched"), new: $(wc -l <"$work/new"))"

if [ -s "$work/matched" ]; then
  echo
  echo 'Known findings, with what each one requires:'
  grep -F -f "$work/matched" .gitleaks-known-history.txt
fi
if [ -s "$work/missing" ]; then
  echo
  echo 'Listed as known but not found (history rewritten, or the ref is not on this remote):'
  cat "$work/missing"
fi
if [ -s "$work/new" ]; then
  echo
  echo 'NEW findings, absent from .gitleaks-known-history.txt. Treat each as a leak until triaged:'
  cat "$work/new"
  exit 1
fi
