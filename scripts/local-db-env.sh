# Sourced by scripts/test-db-local.sh and scripts/mutate-changed.sh: the local
# docker-compose replica set's connection, read from an env file, and the
# secrets scripts/mask-stream.mjs hides in their output.
#
# No credential ever goes on a command line, where any process list shows it:
# the values reach node through its environment, never through argv, and
# everything else here is a shell builtin or reads its input from a pipe.
#
#   ENV_FILE=/path/.env; . scripts/local-db-env.sh; load_local_db_env || exit 2

# read_env NAME: the value of NAME in $ENV_FILE, quotes and CR stripped.
read_env() {
  grep -E "^$1=" "$ENV_FILE" | head -1 | cut -d= -f2- | tr -d '\r' | sed -e 's/^"//' -e 's/"$//'
}

# encode VALUE: encodeURIComponent(VALUE). Node reads it from its environment.
encode() {
  LOCAL_DB_ENCODE_VALUE="$1" node -e 'process.stdout.write(encodeURIComponent(process.env.LOCAL_DB_ENCODE_VALUE ?? ""))'
}

# local_db_masks USER PASSWORD ENCODED_USER ENCODED_PASSWORD: what to mask, one
# per line. The password raw and encoded, anywhere. The username raw and
# encoded where a URI carries it, before its `:`: a bare username such as
# `admin` would mask every `src/admin/` path and the `/admin` database in the
# output. An empty value gives no line, so an empty username never becomes a
# mask of every `:`.
local_db_masks() {
  for secret in "$2" "$4"; do
    if [ -n "$secret" ]; then printf '%s\n' "$secret"; fi
  done
  for user in "$1" "$3"; do
    if [ -n "$user" ]; then printf '%s:\n' "$user"; fi
  done
  return 0
}

# load_local_db_env: sets MASKS and exports MONGO_TEST_URI and REDIS_PASSWORD,
# from $ENV_FILE (REDIS_PASSWORD is the docker-compose Redis's password;
# REDIS_TEST_PASSWORD overrides it, for another Redis). Returns 2, having said
# why, when the file or a credential is missing.
load_local_db_env() {
  [ -f "$ENV_FILE" ] || { echo "local-db-env: $ENV_FILE not found" >&2; return 2; }
  local user password user_encoded password_encoded redis_password
  user=$(read_env MONGO_ROOT_USERNAME)
  password=$(read_env MONGO_ROOT_PASSWORD)
  user_encoded=$(encode "$user")
  password_encoded=$(encode "$password")
  redis_password="${REDIS_TEST_PASSWORD:-$(read_env REDIS_PASSWORD)}"
  MASKS=$(local_db_masks "$user" "$password" "$user_encoded" "$password_encoded")
  [ -n "$user_encoded" ] && [ -n "$password_encoded" ] || {
    echo "local-db-env: MONGO_ROOT_USERNAME / MONGO_ROOT_PASSWORD missing in $ENV_FILE" >&2
    return 2
  }
  [ -n "$redis_password" ] || {
    echo "local-db-env: REDIS_PASSWORD missing in $ENV_FILE (the docker-compose Redis's password)" >&2
    return 2
  }
  MASKS=$(printf '%s\n%s' "$MASKS" "$redis_password")
  export MONGO_TEST_URI="mongodb://${user_encoded}:${password_encoded}@localhost:27017/admin?replicaSet=rs0&directConnection=true"
  export REDIS_PASSWORD="$redis_password"
  return 0
}

LOCAL_DB_SCRIPTS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ensure_local_redis: after load_local_db_env, the Redis the suites will use
# must accept REDIS_PASSWORD (scripts/redis-preflight.mjs). On the default port
# it starts the docker-compose `foodwaste-redis` when that is all it takes.
# Otherwise returns 2 within seconds, naming the container that holds the port:
# a run against the wrong Redis hangs Jest and writes into someone else's data.
ensure_local_redis() {
  local port="${REDIS_PORT:-6379}" why holder
  why=$(node "$LOCAL_DB_SCRIPTS/redis-preflight.mjs") && return 0
  if [ "$port" = 6379 ] && docker start foodwaste-redis >/dev/null 2>&1; then
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      sleep 1
      why=$(node "$LOCAL_DB_SCRIPTS/redis-preflight.mjs") && {
        echo "local-db-env: started foodwaste-redis"
        return 0
      }
    done
  fi
  echo "local-db-env: the suites' Redis is not usable: $why" >&2
  holder=$(docker ps --filter "publish=$port" --format '{{.Names}}' 2>/dev/null | head -1)
  if [ "$holder" = foodwaste-redis ]; then
    echo "  foodwaste-redis is running on $port: its --requirepass and REDIS_PASSWORD differ" >&2
  elif [ -n "$holder" ]; then
    echo "  port $port is held by '$holder', not this project's Redis:" >&2
    echo "  docker stop $holder && docker start foodwaste-redis" >&2
  else
    echo "  start it: docker compose up -d redis" >&2
  fi
  echo "  or use another Redis with this password: REDIS_PORT=<port> (REDIS_TEST_PASSWORD overrides it)" >&2
  return 2
}
