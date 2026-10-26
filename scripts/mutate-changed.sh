#!/usr/bin/env bash
# Mutation-tests only the backend source files this branch changed against
# master (or the files given as arguments), then prints the survivors: each one
# is a line a test should have caught and did not.
#
#   pnpm --filter @foodwaste/backend mutate:changed
#   pnpm --filter @foodwaste/backend mutate:changed src/offers/offers.service.ts
#   STRYKER_SUITE=db pnpm --filter @foodwaste/backend mutate:changed   # real MongoDB
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT/apps/food-waste-backend"
BASE="${MUTATE_BASE:-origin/master}"

if [ "$#" -gt 0 ]; then
  FILES="$*"
else
  # shellcheck source=changed-backend-files.sh
  . "$ROOT/scripts/changed-backend-files.sh"
  FILES=$(changed_backend_files "$ROOT" "$BASE") || exit 2
fi
[ -n "$FILES" ] || { echo "mutate-changed: no changed backend source files"; exit 0; }

echo "mutate-changed: $(echo "$FILES" | wc -w) file(s), suite=${STRYKER_SUITE:-unit}"
cd "$APP" || exit 2
if [ "${STRYKER_SUITE:-unit}" = db ]; then
  # Same connection as scripts/test-db-local.sh, exported for Stryker's runners.
  ENV_FILE="${LOCAL_DB_ENV_FILE:-$ROOT/.env}"
  # shellcheck source=local-db-env.sh
  . "$ROOT/scripts/local-db-env.sh"
  load_local_db_env || exit 2
fi

set -o pipefail
# A report of its own: a failed run must not show an older run's survivors, and
# two runs at once (two agents) must not read each other's.
export STRYKER_REPORT="reports/mutation/mutation-$$.json"
npx stryker run --mutate "$(echo "$FILES" | tr ' \n' ',,' | sed 's/,*$//')" 2>&1 \
  | MASK_SECRETS="${MASKS:-}" node "$ROOT/scripts/mask-stream.mjs" | tail -n 60
STATUS=$?
[ "$STATUS" -eq 0 ] || { echo "mutate-changed: Stryker failed (exit $STATUS), no mutation report"; exit "$STATUS"; }
node -e '
  const r = require(require("path").resolve(process.env.STRYKER_REPORT));
  const out = [];
  for (const [file, f] of Object.entries(r.files))
    for (const m of f.mutants)
      if (m.status === "Survived" || m.status === "NoCoverage")
        out.push(`${m.status} ${file}:${m.location.start.line} ${m.mutatorName}: ${(m.replacement ?? "").slice(0, 80)}`);
  console.log(out.length ? out.join("\n") : "No surviving mutants.");
' 2>/dev/null
exit $STATUS
