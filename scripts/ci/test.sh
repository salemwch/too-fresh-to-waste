#!/bin/sh
# Every test suite, then the index gate, against the job's own MongoDB and
# Redis services. Nothing here can reach a shared or production database: the
# hosts default to the CI service aliases (Mongo through a loopback relay) and
# the databases are disposable.
#
# Unit suites run through turbo, which builds what they depend on and runs in
# strict env mode, so they see none of the variables below - they need none,
# as the legacy ci.yml test job showed. Integration suites and the index
# scripts run directly and get the services. The JWT secrets are random per
# run: the suites only need values that pass validation, and a literal here
# would be one more secret-shaped string in the repository.
set -eu
. "$(dirname "$0")/lib.sh"

MONGO_HOST=${MONGO_HOST:-mongo}
export REDIS_HOST="${REDIS_HOST:-redis}"
export REDIS_PORT="${REDIS_PORT:-6379}"
export REDIS_PASSWORD=''
export NODE_ENV=test
JWT_SECRET=$(node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))")
JWT_REFRESH_SECRET=$(node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))")
export JWT_SECRET JWT_REFRESH_SECRET

# Every Mongo client in this job connects to 127.0.0.1, relayed to the service.
# The migration suites refuse any non-loopback host, by design; see the relay.
# The replica set step below is the first client, so it also proves the relay.
# GitHub Actions publishes the container onto the runner's own loopback, so
# there MONGO_HOST is 127.0.0.1 already and no relay is needed.
if [ "$MONGO_HOST" != 127.0.0.1 ] && [ "$MONGO_HOST" != localhost ]; then
  node scripts/ci/loopback-relay.cjs 27017 "$MONGO_HOST" 27017 &
  relay_pid=$!
  trap 'kill "$relay_pid" 2>/dev/null || true' EXIT
fi

mongo_uri() {
  printf 'mongodb://127.0.0.1:27017/%s?replicaSet=rs0&directConnection=true' "$1"
}

run_step 'mongo replica set' \
  node scripts/ci/mongo-replset-init.cjs "mongodb://127.0.0.1:27017/?directConnection=true"
run_step 'unit tests with coverage (all workspaces)' pnpm turbo run test:ci --continue
run_step 'backend integration (test:db)' \
  env MONGO_TEST_URI="$(mongo_uri test_integration)" pnpm --filter @foodwaste/backend test:db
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
