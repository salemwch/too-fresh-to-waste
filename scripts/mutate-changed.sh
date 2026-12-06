#!/usr/bin/env bash
# Mutation-tests only the LINES this branch changed against master, in the
# backend source files it changed (or in the files given as arguments), then
# prints the survivors: each one is a line a test should have caught and did
# not. Unchanged lines are never mutated: a whole service under the real-MongoDB
# suites ran for an hour (2026-10-31) to test two edited lines.
#
#   pnpm --filter @foodwaste/backend mutate:changed
#   pnpm --filter @foodwaste/backend mutate:changed src/offers/offers.service.ts
#   STRYKER_SUITE=db pnpm --filter @foodwaste/backend mutate:changed   # real MongoDB, related specs only
#   MUTATE_WHOLE_FILE=1 pnpm --filter @foodwaste/backend mutate:changed <file>   # every line, on purpose only
#   STRYKER_SUITE=db STRYKER_DB_SPECS=<spec> pnpm ... mutate:changed <file>   # only the spec that covers it
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT/apps/food-waste-backend"
BASE="${MUTATE_BASE:-origin/master}"

if [ "$#" -gt 0 ]; then
  # Relative to the app; a path given from the repository root works too.
  FILES=$(for f in "$@"; do echo "${f#apps/food-waste-backend/}"; done)
else
  # shellcheck source=changed-backend-files.sh
  . "$ROOT/scripts/changed-backend-files.sh"
  FILES=$(changed_backend_files "$ROOT" "$BASE") || exit 2
fi
[ -n "$FILES" ] || { echo "mutate-changed: no changed backend source files"; exit 0; }

if [ "${MUTATE_WHOLE_FILE:-0}" = 1 ]; then
  PATTERNS="$FILES"
else
  # shellcheck source=changed-backend-files.sh
  . "$ROOT/scripts/changed-backend-files.sh"
  # shellcheck disable=SC2086 # one word per file
  PATTERNS=$(changed_line_ranges "$ROOT" "$BASE" $FILES) || exit 2
  [ -n "$PATTERNS" ] || {
    echo "mutate-changed: no changed lines in $(echo "$FILES" | wc -w) file(s) (MUTATE_WHOLE_FILE=1 mutates every line)"
    exit 0
  }
fi

echo "mutate-changed: $(echo "$FILES" | wc -w) file(s), $(echo "$PATTERNS" | wc -w) changed range(s), suite=${STRYKER_SUITE:-unit}"
cd "$APP" || exit 2
if [ "${STRYKER_SUITE:-unit}" = db ]; then
  # Only the integration specs related to these files (and the ones the branch
  # changed): the whole suite outran Stryker's dry-run limit. A caller that
  # knows the one spec covering the changed lines names it (newline-separated)
  # instead: 58 related specs ran more than an hour for one service.
  if [ -z "${STRYKER_DB_SPECS:-}" ]; then
    # shellcheck disable=SC2086 # one word per file
    STRYKER_DB_SPECS=$(MUTATE_BASE="$BASE" node "$ROOT/scripts/mutation-db-specs.mjs" "$APP" $FILES) || exit 2
  fi
  [ -n "$STRYKER_DB_SPECS" ] || {
    echo "mutate-changed: no integration spec is related to these files; nothing to mutate with STRYKER_SUITE=db"
    exit 0
  }
  export STRYKER_DB_SPECS
  echo "mutate-changed: $(echo "$STRYKER_DB_SPECS" | wc -l | tr -d ' ') related integration spec(s)"
  # Same connection as scripts/test-db-local.sh, exported for Stryker's runners.
  ENV_FILE="${LOCAL_DB_ENV_FILE:-$ROOT/.env}"
  # shellcheck source=local-db-env.sh
  . "$ROOT/scripts/local-db-env.sh"
  load_local_db_env || exit 2
  ensure_local_redis || exit 2
fi

set -o pipefail
# A report of its own: a failed run must not show an older run's survivors, and
# two runs at once (two agents) must not read each other's.
export STRYKER_REPORT="reports/mutation/mutation-$$.json"
npx stryker run --mutate "$(echo "$PATTERNS" | tr ' \n' ',,' | sed 's/,*$//')" 2>&1 \
  | MASK_SECRETS="${MASKS:-}" node "$ROOT/scripts/mask-stream.mjs" | tail -n 60
STATUS=$?
[ "$STATUS" -eq 0 ] || { echo "mutate-changed: Stryker failed (exit $STATUS), no mutation report"; exit "$STATUS"; }
# Only the survivors of the files and lines this run mutated: the report also
# carries the results Stryker's incremental mode reused from earlier runs.
# shellcheck disable=SC2086 # one word per pattern
node "$ROOT/scripts/mutation-survivors.mjs" "$STRYKER_REPORT" $PATTERNS
exit $STATUS
