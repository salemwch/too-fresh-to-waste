#!/usr/bin/env bash
# Runs the backend's real-MongoDB suites (`test:db`) against the local
# docker-compose replica set and Redis. Credentials come from the root .env and
# are masked in the output, so a failing connection string is never printed.
#
#   pnpm --filter @foodwaste/backend test:db:local <jest args>
#   pnpm --filter @foodwaste/backend test:db:local src/reviews
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="$ROOT/.env"
[ -f "$ENV_FILE" ] || { echo "test-db-local: $ENV_FILE not found" >&2; exit 2; }

read_env() {
  grep -E "^$1=" "$ENV_FILE" | head -1 | cut -d= -f2- | tr -d '\r' | sed -e 's/^"//' -e 's/"$//'
}
encode() { node -e 'process.stdout.write(encodeURIComponent(process.argv[1]))' "$1"; }

U=$(read_env MONGO_ROOT_USERNAME)
P=$(read_env MONGO_ROOT_PASSWORD)
UE=$(encode "$U")
PE=$(encode "$P")
# Raw and encoded, masked as fixed strings by scripts/mask-stream.mjs.
MASKS=$(printf '%s\n' "$P" "$PE" "${UE}:")
[ -n "$UE" ] && [ -n "$PE" ] || { echo "test-db-local: MONGO_ROOT_USERNAME / MONGO_ROOT_PASSWORD missing in .env" >&2; exit 2; }

export MONGO_TEST_URI="mongodb://${UE}:${PE}@localhost:27017/admin?replicaSet=rs0&directConnection=true"
export REDIS_PASSWORD="${REDIS_TEST_PASSWORD:-redis_dev_password}"

cd "$ROOT/apps/food-waste-backend" || exit 2
set -o pipefail
pnpm test:db "$@" 2>&1 | MASK_SECRETS="$MASKS" node "$ROOT/scripts/mask-stream.mjs"
