#!/usr/bin/env bash
# Runs the backend's real-MongoDB suites (`test:db`) against the local
# docker-compose replica set and Redis. Credentials come from the root .env
# (LOCAL_DB_ENV_FILE overrides it, for the scripts' own tests) and are masked
# in the output, so a failing connection string is never printed.
#
#   pnpm --filter @foodwaste/backend test:db:local <jest args>
#   pnpm --filter @foodwaste/backend test:db:local src/reviews
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="${LOCAL_DB_ENV_FILE:-$ROOT/.env}"
# shellcheck source=local-db-env.sh
. "$ROOT/scripts/local-db-env.sh"
load_local_db_env || exit 2
ensure_local_redis || exit 2

cd "$ROOT/apps/food-waste-backend" || exit 2
set -o pipefail
pnpm test:db "$@" 2>&1 | MASK_SECRETS="$MASKS" node "$ROOT/scripts/mask-stream.mjs"
