#!/bin/sh
# Every test suite, then the index gate, against the job's own MongoDB and
# Redis services. Nothing here can reach a shared or production database: the
# hosts default to the CI service aliases and the databases are disposable.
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

mongo_uri() {
  printf 'mongodb://%s:27017/%s?replicaSet=rs0&directConnection=true' "$MONGO_HOST" "$1"
}

run_step 'mongo replica set' \
  node scripts/ci/mongo-replset-init.cjs "mongodb://$MONGO_HOST:27017/?directConnection=true"
run_step 'unit tests with coverage (all workspaces)' pnpm turbo run test:ci --continue
run_step 'backend integration (test:db)' \
  env MONGO_TEST_URI="$(mongo_uri test_integration)" pnpm --filter @foodwaste/backend test:db
run_step 'indexes: create from schemas' \
  env DATABASE_URL="$(mongo_uri index_gate)" pnpm --filter @foodwaste/backend db:create-indexes
run_step 'indexes: no drift (strict)' \
  env DATABASE_URL="$(mongo_uri index_gate)" pnpm --filter @foodwaste/backend verify:indexes:strict

finish
