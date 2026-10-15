#!/bin/sh
# Boots the compiled API against the job's MongoDB and Redis and waits until it
# reports itself live.
#
# Every spec builds its classes with `new` or with a hand-made TestingModule,
# so nothing else in CI proves that Nest can resolve the real module graph. A
# provider missing from its module, or a constructor dependency that no
# imported module exports, compiles, passes every test, and fails only when the
# process starts. Render deploys master once this pipeline passes, so without
# this step production is the first place that failure shows.
#
# Every external credential is a placeholder: booting calls none of those
# services. Run from the backend directory, as the image does, so no stray
# .env is read (CI has none; ConfigModule reads .env from the working dir).
#
#   BOOT_DATABASE_URL=... BOOT_REDIS_HOST=... BOOT_REDIS_PORT=... sh scripts/ci/boot-smoke.sh
set -eu

: "${BOOT_DATABASE_URL:?set BOOT_DATABASE_URL}"
port=${BOOT_PORT:-3999}
deadline_s=${BOOT_DEADLINE_S:-120}
backend=$(cd "$(dirname "$0")/../../apps/food-waste-backend" && pwd)
log=$(mktemp)

secret() {
  node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"
}

# The release step first, as the image's CMD runs it: the compiled
# dist/database/migrate.js against a fresh database must finish cleanly, or no
# deploy could start. A failure here is a failed release, not a flaky boot.
echo 'Release step (dist/database/migrate.js):'
if ! (cd "$backend" && DATABASE_URL="$BOOT_DATABASE_URL" node dist/database/migrate.js); then
  echo 'The release step failed: production would not start this version.' >&2
  exit 1
fi

(
  cd "$backend"
  exec env \
    NODE_ENV=development PORT="$port" PROCESS_ROLE=api \
    DATABASE_URL="$BOOT_DATABASE_URL" \
    REDIS_HOST="${BOOT_REDIS_HOST:-redis}" REDIS_PORT="${BOOT_REDIS_PORT:-6379}" REDIS_PASSWORD= \
    JWT_SECRET="$(secret)" JWT_REFRESH_SECRET="$(secret)" \
    BACKEND_URL="http://127.0.0.1:$port" FRONTEND_URL=http://127.0.0.1:3001 \
    RESEND_API_KEY=re_placeholder EMAIL_FROM_ADDRESS=noreply@example.com \
    GOOGLE_PLACES_API_KEY=placeholder GEOAPIFY_API_KEY=placeholder \
    RECAPTCHA_SECRET_KEY=placeholder KONNECT_API_KEY=placeholder KONNECT_WALLET_ID=placeholder \
    SUPABASE_URL=https://placeholder.example.com SUPABASE_SERVICE_ROLE_KEY=placeholder \
    node dist/main.js
) >"$log" 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; rm -f "$log"' EXIT

started=$(date +%s)
until curl -fsS --max-time 3 -o /dev/null "http://127.0.0.1:$port/health/liveness" 2>/dev/null; do
  if ! kill -0 "$pid" 2>/dev/null; then
    echo 'The API exited while booting. Last log lines:' >&2
    tail -n 60 "$log" >&2
    exit 1
  fi
  if [ $(($(date +%s) - started)) -ge "$deadline_s" ]; then
    echo "The API did not report live within ${deadline_s} s. Last log lines:" >&2
    tail -n 60 "$log" >&2
    exit 1
  fi
  sleep 2
done
echo "API booted and reported live in $(($(date +%s) - started)) s"
