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
  FILES=$(cd "$ROOT" && { git diff --name-only --diff-filter=AM "$(git merge-base "$BASE" HEAD)"; git diff --name-only --diff-filter=AM; git ls-files --others --exclude-standard; } \
    | grep -E '^apps/food-waste-backend/src/.*\.ts$' \
    | grep -vE '(\.spec|\.test|\.d)\.ts$|/__tests__/|/database/migrations/|\.(module|dto|schema)\.ts$' \
    | sort -u | sed 's#^apps/food-waste-backend/##')
fi
[ -n "$FILES" ] || { echo "mutate-changed: no changed backend source files"; exit 0; }

echo "mutate-changed: $(echo "$FILES" | wc -w) file(s), suite=${STRYKER_SUITE:-unit}"
cd "$APP" || exit 2
if [ "${STRYKER_SUITE:-unit}" = db ]; then
  # Same connection as scripts/test-db-local.sh, exported for Stryker's runners.
  ENV_FILE="$ROOT/.env"
  read_env() { grep -E "^$1=" "$ENV_FILE" | head -1 | cut -d= -f2- | tr -d '\r' | sed -e 's/^"//' -e 's/"$//'; }
  encode() { node -e 'process.stdout.write(encodeURIComponent(process.argv[1]))' "$1"; }
  UE=$(encode "$(read_env MONGO_ROOT_USERNAME)"); PE=$(encode "$(read_env MONGO_ROOT_PASSWORD)")
  export MONGO_TEST_URI="mongodb://${UE}:${PE}@localhost:27017/admin?replicaSet=rs0&directConnection=true"
  export REDIS_PASSWORD="${REDIS_TEST_PASSWORD:-redis_dev_password}"
fi

set -o pipefail
# A report of its own: a failed run must not show an older run's survivors, and
# two runs at once (two agents) must not read each other's.
export STRYKER_REPORT="reports/mutation/mutation-$$.json"
npx stryker run --mutate "$(echo "$FILES" | tr ' \n' ',,' | sed 's/,*$//')" 2>&1 \
  | sed -e "s#${PE:-__none__}#***#g" | tail -n 60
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
