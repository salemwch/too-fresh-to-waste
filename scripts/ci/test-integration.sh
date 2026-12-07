#!/bin/sh
# Backend integration suites, then the index gate, the build and the boot
# test, against the job's own MongoDB and Redis on this machine's loopback.
# Nothing here can reach a shared or production database: every client
# connects to 127.0.0.1, and the migration suites refuse any other host by
# design. The databases are disposable.
#
# The integration suites and the index scripts run directly and get the
# services. The JWT secrets are random per run: the suites only need values
# that pass validation, and a literal here would be one more secret-shaped
# string in the repository.
set -eu
# Turbo runs this from apps/food-waste-backend (the backend's test:integration
# script); every path below is relative to the repository root.
cd "$(dirname "$0")/../.."
. scripts/ci/lib.sh

# 27017 in CI. A developer's own replica set may listen elsewhere.
MONGO_PORT=${MONGO_PORT:-27017}
export REDIS_HOST="${REDIS_HOST:-127.0.0.1}"
export REDIS_PORT="${REDIS_PORT:-6379}"
# Empty on CI (its Redis has none). Locally, the docker-compose Redis needs
# one: REDIS_TEST_PASSWORD=<REDIS_PASSWORD of the root .env>, or every Redis
# suite fails NOAUTH. A separate name on purpose: a REDIS_PASSWORD already exported in the
# shell (another environment's) is never passed to the test Redis.
export REDIS_PASSWORD="${REDIS_TEST_PASSWORD:-}"
export NODE_ENV=test
JWT_SECRET=$(node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))")
JWT_REFRESH_SECRET=$(node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))")
export JWT_SECRET JWT_REFRESH_SECRET

mongo_uri() {
  printf 'mongodb://127.0.0.1:%s/%s?replicaSet=rs0&directConnection=true' "$MONGO_PORT" "$1"
}

run_step 'mongo replica set' \
  node scripts/ci/mongo-replset-init.cjs "mongodb://127.0.0.1:$MONGO_PORT/?directConnection=true"
# A pull request that changed only backend source runs the suites related to
# the change (CI_AFFECTED_DIR: scripts/ci/plan.sh, affected-tests.mjs). The
# test-count floor judges the whole suite, so it is left to the full runs.
if [ -n "${CI_AFFECTED_DIR:-}" ]; then
  related=$(node scripts/ci/affected-tests.mjs "$CI_AFFECTED_DIR")
  # shellcheck disable=SC2086 # one argument per path
  run_step 'backend integration (test:db, suites related to the change)' \
    env MONGO_TEST_URI="$(mongo_uri test_integration)" pnpm --filter @foodwaste/backend test:db \
    --reporters=default --passWithNoTests --findRelatedTests $related
else
  run_step 'backend integration (test:db)' \
    env MONGO_TEST_URI="$(mongo_uri test_integration)" pnpm --filter @foodwaste/backend test:db
fi
run_step 'indexes: create from schemas' \
  env DATABASE_URL="$(mongo_uri index_gate)" pnpm --filter @foodwaste/backend db:create-indexes
run_step 'indexes: no drift (strict)' \
  env DATABASE_URL="$(mongo_uri index_gate)" pnpm --filter @foodwaste/backend verify:indexes:strict

# No suite starts the API, so nothing above proves Nest can resolve the real
# module graph; a provider or module import left out passes check:ts, the
# build and every test. See boot-smoke.sh.
run_step 'backend build' pnpm --filter @foodwaste/backend build
run_step 'backend boot (module wiring)' \
  env BOOT_DATABASE_URL="$(mongo_uri boot_smoke)" BOOT_REDIS_HOST="$REDIS_HOST" \
  BOOT_REDIS_PORT="$REDIS_PORT" sh scripts/ci/boot-smoke.sh

finish
