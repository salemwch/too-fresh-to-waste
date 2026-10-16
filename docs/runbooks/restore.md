# Backup and restore

**Atlas does not back this database up.** The production cluster is an Atlas
**Free** cluster, and Free clusters cannot enable Atlas backups
(mongodb.com/docs/atlas/reference/free-shared-limitations/); Atlas shows
"Backups Inactive". The backups are the daily GitHub job below, plus any dump
taken by hand. The recovery point is the newest one; data written after it is
lost and must be reconciled by hand (for payments, against the Konnect
dashboard).

The live database is the name at the end of `DATABASE_URL` in Render (today
`toofreshtowaste`). After a restore it changes, so read it again each time.

## Automatic daily backup (GitHub Actions)

`.github/workflows/db-backup.yml` runs every day at 01:23 UTC (02:23 Tunis). It
dumps `toofreshtowaste` with a **read-only** user, restores the dump into a
throwaway MongoDB 8.0.34 (the production version) and fails unless every
document comes back, then encrypts it to your **age public key** and keeps it as
a run artifact for 30 days. GitHub never holds anything that can decrypt it. A
failed run is emailed to you. The recovery point is the newest green run.

### One-time setup (owner, about 15 minutes)

1. **Key pair, on your PC** (PowerShell):
   ```powershell
   winget install --id FiloSottile.age
   age-keygen -o "$env:USERPROFILE\tftw-backup-key.txt"
   ```
   It prints `Public key: age1...`; copy that line. Then put the **whole file**
   into your password manager (and a second offline copy, such as a USB stick in
   a drawer), and delete the file. Without this file no backup can be read, by
   anyone, ever.
2. **Read-only database user** - Atlas -> Database Access -> Add New Database
   User:
   - username `tftw-backup`, password: Autogenerate, copy it
   - Database User Privileges -> Specific Privileges -> `read` on database
     `toofreshtowaste` (not readWrite, not an Atlas built-in admin role)
3. **Network access** - Atlas -> Network Access. GitHub runners have no fixed
   IP. If the list holds only fixed addresses, the job cannot connect; tell me
   before opening it, since that is a separate decision.
4. **GitHub environment** - repository Settings -> Environments -> New
   environment `backup`:
   - Deployment branches and tags -> Selected branches -> add `master`
   - Environment secret `BACKUP_MONGODB_URI` =
     `mongodb+srv://tftw-backup:<password>@toofreshtowaste.puzhwhb.mongodb.net/toofreshtowaste`
   - Environment variable `BACKUP_AGE_RECIPIENT` = the `age1...` public key
5. **First run** - Actions -> Database backup -> Run workflow. It must end green
   with `Restore check: ... 0 document(s) failed to restore`. Then do the drill
   below once and record it in the drill log in `README.md`.

### Restoring from a GitHub backup

1. Download the newest green run's artifact (Actions -> Database backup -> the
   run -> Artifacts), or:
   ```powershell
   gh run download <run-id> --name db-backup-<run-id> --dir C:\restore
   ```
2. Check it arrived whole, then decrypt with the key from your password manager
   (saved to a file only for this step):
   ```powershell
   cd C:\restore
   (Get-FileHash .\tftw-*.archive.age -Algorithm SHA256).Hash.ToLower()  # must equal the .sha256 file
   age --decrypt -i "$env:USERPROFILE\tftw-backup-key.txt" -o .\tftw-prod.archive (Get-Item .\tftw-*.archive.age)
   Remove-Item "$env:USERPROFILE\tftw-backup-key.txt"
   ```
3. Continue at **Restoring**, step 3, below, with `C:\restore\tftw-prod.archive`
   in place of the decrypted `.7z` archive. Use the `mongo:8.0.34` image there
   too, so the rehearsal runs on the production version.

## Taking a backup by hand (PowerShell, Docker Desktop running)

```powershell
$s = Read-Host -AsSecureString "Production MongoDB URI (with the database name)"
$env:PROD_MONGO_URI = [Net.NetworkCredential]::new('', $s).Password
if (-not $env:PROD_MONGO_URI) { throw "Empty input - stopping" }
$ts = Get-Date -Format "yyyyMMdd-HHmm"
docker run --rm -e MONGO_URI="$env:PROD_MONGO_URI" -e OUT="/backup/tftw-prod-$ts.archive" -v C:\backups:/backup mongo:7.0 sh -c 'mongodump --uri "$MONGO_URI" --gzip --archive="$OUT"'
if ($LASTEXITCODE) { throw "mongodump failed" }
& "C:\Program Files\7-Zip\7z.exe" a -t7z -mhe=on -p "C:\backups\tftw-prod-$ts.7z" "C:\backups\tftw-prod-$ts.archive"
Remove-Item "C:\backups\tftw-prod-$ts.archive"; Remove-Item Env:PROD_MONGO_URI
```

Rehearse every new backup (step 3 below) before relying on it, and copy the
`.7z` off the workstation.

## Restoring

**Never restore over the live database first.** Restore into a new database,
check it, then point the API at it. The damaged database stays untouched for
investigation.

1. **Stop all writes.** Render -> `toofreshtowaste` -> **Suspend**. Maintenance
   mode is not enough: it blocks HTTP only, while scheduled jobs and queue
   workers in the same process keep writing.
2. **Decrypt** (asks for the backup password):
   ```powershell
   & "C:\Program Files\7-Zip\7z.exe" x "C:\backups\tftw-prod-<timestamp>.7z" -o"C:\restore"
   ```
3. **Rehearse locally**, so a bad archive is found before the cluster is
   touched:
   ```powershell
   docker rm -f tftw-restore 2>$null
   docker run -d --name tftw-restore mongo:7.0; if ($LASTEXITCODE) { throw "container did not start" }
   Start-Sleep 5
   docker cp "C:\restore\tftw-prod-<timestamp>.archive" tftw-restore:/tmp/b.archive
   docker exec tftw-restore mongorestore --gzip --archive=/tmp/b.archive
   docker rm -f tftw-restore
   ```
   Continue only if it ends with `0 document(s) failed to restore`.
4. **Check space.** A Free cluster holds 512 MB. Atlas -> cluster ->
   **Collections** shows the current size; the restore adds a second full copy.
5. **Restore into a new database** named after today's date, for example
   `tftw_r20261013`. It must not exist yet. `<live>` is the name from the top of
   this page. Use a connection string **without** a database name, supplied only
   in this session:
   ```powershell
   $s = Read-Host -AsSecureString "Cluster URI (no database name)"
   $env:MONGO_URI = [Net.NetworkCredential]::new('', $s).Password
   if (-not $env:MONGO_URI) { throw "Empty input - stopping" }
   docker run --rm -e MONGO_URI="$env:MONGO_URI" -v C:\restore:/restore mongo:7.0 sh -c 'mongorestore --uri "$MONGO_URI" --gzip --archive=/restore/tftw-prod-<timestamp>.archive --nsFrom "<live>.*" --nsTo "tftw_r20261013.*"'
   ```
6. **Check indexes against the schemas.** From `apps/food-waste-backend`, with
   `DATABASE_URL` pointing at the **new** database (name in the path), run
   `pnpm verify:indexes`.
   - It must report no MISSING and no MISMATCHED.
   - Read the EXTRA lines too. `verify:indexes:strict` does not fail on them,
     but an EXTRA index usually means the backup predates a migration. Example:
     an `orderId_1` on `refund_requests` means the refund index migration must
     run again on this database before the switch.
7. **Clear stale queue state (decide).** Redis still holds jobs and locks
   written after the restore point. Every key in it rebuilds itself, so flushing
   the app's Redis database in the provider console gives a clean start; jobs
   that were queued but not yet run are lost either way.
8. **Switch.** Render -> **Environment** -> change only the database name in
   `DATABASE_URL` to the new one -> save and deploy -> **Resume** the service.
   Check `/health/readiness` returns 200 and that you can sign in.
9. **Reconcile the gap.** Konnect webhooks were refused while the service was
   suspended. The payment reconciliation job (every 5 minutes) re-checks pending
   payments with Konnect; confirm the outage window in the Konnect dashboard.
10. **Clean up the plaintext:** delete `C:\restore`, then
    `Remove-Item Env:MONGO_URI, Env:DATABASE_URL`.

## To verify at the first drill

- What Render offers when an environment variable is saved (deploy now, or
  later).
- How long steps 2-8 take end to end. That is the recovery time; record it in
  the drill log.
