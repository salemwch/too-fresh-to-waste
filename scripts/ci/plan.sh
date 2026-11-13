#!/bin/sh
# Decides which jobs a CI run needs, so Actions minutes (3,000 a month on this
# account) go to what a change can actually break. Every heavy job in ci.yml
# reads the outputs below; the `ci` gate passes on skipped jobs, so a skip is
# never a red check.
#
# 1. A push to master that only merges a pull request whose CI already passed
#    on the same tree re-runs nothing: identical code, identical result. The
#    pull request run records the tree it tested (artifact `tested-tree`,
#    written by the `ci` job); a different tree here means master moved after
#    that run, and then everything runs as before. This was the most expensive
#    run of all: master cannot read the pull request's caches, so it re-ran
#    every suite cold (about 48 billed minutes per merge).
# 2. Otherwise only the areas a change touches. A file under one app counts
#    for that app, and also for any app whose tests read it (the cross-read
#    arms in classify_diff); root documentation (*.md outside apps, .claude/, docs/)
#    counts for nothing; any other file (packages/, root config, CI, scripts,
#    anything unknown) counts for everything, so a mistake here can only cost
#    minutes, never skip a check that was needed.
# 3. Scheduled and manual runs check everything. Draft pull requests run
#    nothing: they cannot be merged, and marking one ready starts a full run.
# 4. A pull request that changes only backend source (src/, test/, Markdown)
#    runs the backend tests that change can reach, not all of them
#    (scripts/ci/affected-tests.mjs). Measured 2026-11-13: a backend pull
#    request billed about 65 minutes, 22 of them the whole real-MongoDB suite
#    and 12 the three unit shards, whatever its size. The whole unit suite
#    runs before every push (pre-push), the whole real-MongoDB suite before
#    every merge (`test:db:local`, owner rule), and both run here on the weekly
#    schedule, on a manual run and for any change outside backend source; the
#    coverage and test-count floors are checked on those runs.
# 5. The production image is built only when something besides source that it
#    is built from changes (the Dockerfile, a manifest, the lockfile, backend
#    config). A TypeScript error fails the build step of `integration` first;
#    what only the image catches comes from the Dockerfile and native modules.
#
# Outputs (to $GITHUB_OUTPUT): tree, reuse, code, backend, affected, image,
# security, unit_matrix. Runs locally too: GITHUB_OUTPUT=/dev/stdout plus the
# variables ci.yml passes.
set -eu

output() {
  echo "$1=$2"
  if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "$1=$2" >>"$GITHUB_OUTPUT"; fi
}

zero=0000000000000000000000000000000000000000
tree=$(git rev-parse 'HEAD^{tree}')
reuse=false
security=true
backend=false
mobile=false
web=false
shared=false
# Set when the backend must run every suite: a change the related-test
# selection cannot follow (config, manifests, another app's files).
backend_full=false
image=false

everything() {
  backend=true
  backend_full=true
  image=true
  mobile=true
  web=true
  shared=true
}

# Another app's file that a backend test reads: no import leads there, so the
# related-test selection would not find the reader.
backend_reads() {
  backend=true
  backend_full=true
}

# Classifies the paths changed between two commits. Not fed by a pipe: the
# right side of a pipe runs in a subshell, where these assignments would be
# lost and every run would look like "nothing changed". A diff that fails
# (a commit missing from the checkout) counts as everything.
classify_diff() {
  if ! changed=$(git diff --name-only "$1" "$2"); then
    echo "Could not diff $1..$2: checking everything."
    everything
    return
  fi
  while IFS= read -r path; do
    case "$path" in
      '') ;;
      # Files another workspace's tests read (cross-app parity checks): a
      # change here also runs the reader's suite, or a backend-only change
      # could break a mobile test that no run executes. One arm per reader,
      # before the per-app arms because `case` stops at the first match.
      # scripts/__tests__/plan.test.mjs scans every test for such reads and
      # fails when one is missing here. Codes and constants both sides need
      # belong in packages/shared (which runs everything), not in a new arm.
      # Backend website-link.spec.ts: the App Link paths in the AASA and the
      # Android manifest match APP_LINK_PATHS.
      apps/web/public/.well-known/apple-app-site-association)
        web=true
        mobile=true
        backend_reads
        ;;
      apps/web/public/.well-known/assetlinks.json)
        web=true
        mobile=true
        ;;
      apps/mobile/android/app/src/main/AndroidManifest.xml)
        mobile=true
        backend_reads
        ;;
      # Mobile appIcons.test.ts: the manifest and layout name the web icons,
      # and the icons are hash-locked outputs of mobile's icons:generate.
      apps/web/public/site.webmanifest | apps/web/src/app/\[locale\]/layout.tsx | \
        apps/web/public/favicon* | apps/web/public/icon-* | apps/web/public/apple-touch-icon.png | \
        apps/web/public/images/green-leaf-logo.png | apps/web/public/images/white-leaf-logo.png)
        web=true
        mobile=true
        ;;
      apps/mobile/src/i18n/locales/*)
        mobile=true
        backend_reads
        ;;
      apps/web/src/messages/*)
        web=true
        backend_reads
        ;;
      # Source, tests and documentation: the related-test selection follows
      # these (and a spec that reads files runs every time).
      apps/food-waste-backend/src/* | apps/food-waste-backend/test/* | apps/food-waste-backend/*.md)
        backend=true
        ;;
      # Config, manifest, Dockerfile, scripts: what every suite and the image
      # are built from.
      apps/food-waste-backend/*)
        backend=true
        backend_full=true
        image=true
        ;;
      apps/mobile/*) mobile=true ;;
      apps/web/*) web=true ;;
      *.md | .claude/* | docs/* | .mcp.json) ;;
      *) everything ;;
    esac
  done <<CHANGED
$changed
CHANGED
}

# True when the pull request this push merged passed CI on this exact tree.
already_tested() {
  head_sha=$(gh api "repos/$GITHUB_REPOSITORY/commits/$GITHUB_SHA/pulls" \
    --jq '[.[] | select(.merged_at != null)][0].head.sha // empty' 2>/dev/null) || return 1
  if [ -z "$head_sha" ]; then
    echo 'Not a pull request merge.'
    return 1
  fi
  run_id=$(gh run list --repo "$GITHUB_REPOSITORY" --workflow ci.yml --event pull_request \
    --commit "$head_sha" --status success --limit 1 --json databaseId \
    --jq '.[0].databaseId // empty' 2>/dev/null) || return 1
  if [ -z "$run_id" ]; then
    echo "No passing pull request run for $head_sha."
    return 1
  fi
  dir=$(mktemp -d)
  if ! gh run download "$run_id" --repo "$GITHUB_REPOSITORY" --name tested-tree \
    --dir "$dir" >/dev/null 2>&1; then
    echo "Run $run_id recorded no tested tree."
    return 1
  fi
  tested=$(cat "$dir/tree")
  echo "Pull request run $run_id tested tree $tested; this commit has tree $tree."
  [ "$tested" = "$tree" ]
}

case "${GITHUB_EVENT_NAME:-}" in
  pull_request)
    if [ "${CI_PR_DRAFT:-false}" = true ]; then
      echo 'Draft pull request: nothing runs until it is marked ready.'
      security=false
    else
      # The pull request's merge commit: its first parent is the base it was
      # merged onto, so this is exactly what the pull request changes.
      classify_diff 'HEAD^1' HEAD
    fi
    ;;
  push)
    if [ "${GITHUB_REF:-}" = refs/heads/master ] && already_tested; then
      echo 'Already tested on this tree: re-running nothing.'
      reuse=true
      security=false
    elif [ "${CI_COMMIT_BEFORE_SHA:-$zero}" != "$zero" ] &&
      git cat-file -e "${CI_COMMIT_BEFORE_SHA}^{commit}" 2>/dev/null; then
      classify_diff "$CI_COMMIT_BEFORE_SHA" HEAD
    else
      everything
    fi
    ;;
  *)
    everything
    ;;
esac

# Related tests only for a pull request: GitHub's merge commit has the base as
# its first parent, which is what the selection diffs against. A push to a
# ci/** branch runs everything.
affected=false
if [ "$backend" = true ] && [ "$backend_full" = false ] && [ "${GITHUB_EVENT_NAME:-}" = pull_request ]; then
  affected=true
fi

code=false
if [ "$backend" = true ] || [ "$mobile" = true ] || [ "$web" = true ] || [ "$shared" = true ]; then
  code=true
fi

# The unit matrix: only the workspaces that changed. The whole backend suite
# runs in three shards (unit-backend joins them and applies the floors), its
# related tests in one job. "rest" is every other workspace.
matrix=''
add() { matrix="${matrix:+$matrix,}$1"; }
if [ "$affected" = true ]; then
  add '{"scope":"backend","affected":"apps/food-waste-backend","filter":"--filter=@foodwaste/backend"}'
elif [ "$backend" = true ]; then
  for shard in 1 2 3; do
    add "{\"scope\":\"backend-$shard\",\"shard\":$shard,\"filter\":\"--filter=@foodwaste/backend -- --shard=$shard/3 --coverageThreshold={} --coverageReporters=json --json --outputFile=coverage/test-results.json\"}"
  done
fi
if [ "$mobile" = true ]; then add '{"scope":"mobile","filter":"--filter=@foodwaste/mobile"}'; fi
if [ "$web" = true ]; then add '{"scope":"web","filter":"--filter=@foodwaste/web"}'; fi
if [ "$shared" = true ]; then
  add '{"scope":"rest","filter":"--filter=!@foodwaste/backend --filter=!@foodwaste/mobile --filter=!@foodwaste/web"}'
fi

output tree "$tree"
output reuse "$reuse"
output code "$code"
output backend "$backend"
output affected "$affected"
output image "$image"
output security "$security"
output unit_matrix "[$matrix]"
