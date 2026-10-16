#!/bin/sh
# Backs up the production database: dump, prove the dump restores, encrypt.
#
# Why this exists: production runs on an Atlas Free cluster, and Free clusters
# cannot enable Atlas backups (audit F-06). Until the cluster moves to a paid
# tier with Cloud Backup, this job is the backup.
#
# What it guarantees, in order:
# 1. The dump comes from a read-only user (BACKUP_MONGODB_URI), so this job
#    cannot change production even if every line below were wrong.
# 2. The dump is restored into a throwaway mongod before it is kept. Every
#    document dumped must be restored, none may fail; otherwise the job fails
#    and nothing is uploaded. A backup nobody has restored is a hope.
# 3. Only ciphertext leaves this machine. The archive is encrypted to an age
#    public key (BACKUP_AGE_RECIPIENT); the private key is held by the owner
#    alone, offline, so GitHub cannot read a backup. The plaintext is deleted
#    before the script exits, on success and on failure.
#
# Restoring one: docs/runbooks/restore.md, "From a GitHub backup".
#
# Runs locally too (Docker and age installed):
#   BACKUP_MONGODB_URI=... BACKUP_AGE_RECIPIENT=age1... \
#   MONGO_IMAGE=mongo:7.0 sh scripts/ci/db-backup.sh
set -eu

: "${BACKUP_MONGODB_URI:?BACKUP_MONGODB_URI is not set (read-only production URI, database name in the path)}"
: "${BACKUP_AGE_RECIPIENT:?BACKUP_AGE_RECIPIENT is not set (the age public key, age1...)}"
: "${MONGO_IMAGE:?MONGO_IMAGE is not set}"

# The database must be named in the URI path. Without one, mongodump dumps
# every database the user can read, and a restore would not know which one
# production is. The URI itself is never printed.
uri_path=${BACKUP_MONGODB_URI#*://}
uri_path=${uri_path#*/}
case "$uri_path" in
  "$BACKUP_MONGODB_URI" | "" | \?*)
    echo 'BACKUP_MONGODB_URI names no database: end its path with /<database>.' >&2
    exit 1
    ;;
esac
database=${uri_path%%\?*}

case "$BACKUP_AGE_RECIPIENT" in
  age1*) ;;
  *)
    echo 'BACKUP_AGE_RECIPIENT is not an age public key (it must start with age1).' >&2
    exit 1
    ;;
esac

out_dir=${BACKUP_DIR:-backup}
stamp=$(date -u +%Y%m%dT%H%M%SZ)
name="tftw-$database-$stamp"
work=$(mktemp -d)
verify_container="tftw-backup-verify-$$"

cleanup() {
  docker rm -f "$verify_container" >/dev/null 2>&1 || true
  # The plaintext dump and the logs.
  rm -rf "$work"
}
trap cleanup EXIT INT TERM

echo "Dumping database $database"
# The archive streams through stdout and stdin rather than a bind mount: no
# root-owned files, and no host-path translation (Docker Desktop on Windows).
docker run --rm -e BACKUP_MONGODB_URI "$MONGO_IMAGE" \
  sh -c 'mongodump --uri="$BACKUP_MONGODB_URI" --gzip --archive' \
  >"$work/dump.archive" 2>"$work/dump.log" || {
  # mongodump redacts credentials from its own log lines.
  cat "$work/dump.log" >&2
  echo 'mongodump failed.' >&2
  exit 1
}
cat "$work/dump.log"

# "done dumping <db>.<collection> (N documents)", one line per collection.
dumped=$(sed -n 's/.*done dumping .* (\([0-9][0-9]*\) documents\{0,1\}).*/\1/p' "$work/dump.log" |
  awk '{ s += $1 } END { print s + 0 }')
collections=$(grep -c 'done dumping' "$work/dump.log" || true)
if [ "$collections" -eq 0 ]; then
  echo 'The dump holds no collection: wrong database name, or the user cannot read it.' >&2
  exit 1
fi
echo "Dumped $collections collections, $dumped documents"

echo 'Restoring into a throwaway mongod to prove the archive'
docker run --detach --name "$verify_container" "$MONGO_IMAGE" >/dev/null
deadline=$(($(date +%s) + 60))
until docker exec "$verify_container" mongosh --quiet --eval 'db.runCommand({ ping: 1 }).ok' >/dev/null 2>&1; do
  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo 'The verification mongod did not start within 60 s.' >&2
    exit 1
  fi
  sleep 2
done
docker exec -i "$verify_container" mongorestore --gzip --archive \
  <"$work/dump.archive" 2>"$work/restore.log" || {
  cat "$work/restore.log" >&2
  echo 'mongorestore failed.' >&2
  exit 1
}
summary=$(grep 'document(s) restored successfully' "$work/restore.log" | tail -n 1)
# "<time>\t77 document(s) restored successfully. 0 document(s) failed to restore."
restored=$(printf '%s\n' "$summary" | sed -n 's/.*[^0-9]\([0-9][0-9]*\) document(s) restored successfully.*/\1/p')
failed=$(printf '%s\n' "$summary" | sed -n 's/.*[^0-9]\([0-9][0-9]*\) document(s) failed to restore.*/\1/p')
echo "Restore check: $summary"
if [ -z "$restored" ] || [ -z "$failed" ] || [ "$failed" -ne 0 ] || [ "$restored" -ne "$dumped" ]; then
  cat "$work/restore.log" >&2
  echo "Restore check failed: dumped $dumped, restored ${restored:-?}, failed ${failed:-?}." >&2
  exit 1
fi

echo 'Encrypting'
mkdir -p "$out_dir"
age --encrypt --recipient "$BACKUP_AGE_RECIPIENT" --output "$out_dir/$name.archive.age" \
  "$work/dump.archive"
(cd "$out_dir" && sha256sum "$name.archive.age" >"$name.archive.age.sha256")
printf '%s\n' \
  "database=$database" \
  "taken_at=$stamp" \
  "collections=$collections" \
  "documents=$dumped" \
  "restore_verified=true" \
  "mongo_image=$MONGO_IMAGE" >"$out_dir/$name.txt"

echo "Backup ready: $out_dir/$name.archive.age ($collections collections, $dumped documents)"
