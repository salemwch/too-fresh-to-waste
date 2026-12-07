---
status: done
scope: backend
gate: >-
  pnpm --filter @foodwaste/backend test:db
  (late-attempt-payment.integration.spec.ts runs this migration against a real
  replica set), then D2 dry run in production
---

# Refund cases unique per payment: production index migration

## Intent

A refund case belongs to one captured payment, not to one order. Since
`7784777e` the code opens cases keyed by `providerReference`
(`payments/services/konnect-order.service.ts:413-427`), so an order can carry
more than one case (a superseded attempt captured late, then the attempt that
paid). Production still holds the old unique `orderId_1` index, which rejects
the second case with a duplicate-key error. This spec finishes the migration in
production by dropping `orderId_1`, with the new unique index already in place.

## Constraints

- `autoIndex` is off in production (`app.module.ts:141`). Indexes change only
  through `scripts/migrations/scope-refund-request-index.ts`.
- The script builds the new unique index first and drops the old one after, so
  uniqueness is never unguarded. It refuses before any change if two cases share
  a provider reference.
- The script reads `DATABASE_URL`, refuses one that names no database (the
  driver would otherwise use `test` silently), and prints
  `Target: <host> / <database>` before reading or writing anything. dotenv does
  not override a variable already set in the shell, so a session-only value wins
  over `apps/food-waste-backend/.env`; an empty one does not, hence the guard in
  the commands below.
- A database change never ships in the same window as an application deploy.
- Never paste the connection string into chat, a tool call, a file or a commit.

## States

| State | Indexes on `refund_requests`                                                 |
| ----- | ---------------------------------------------------------------------------- |
| S0    | `orderId_1` (unique) only                                                    |
| S1    | S0 plus `providerReference_1` (unique, partial) and `orderId_1_createdAt_-1` |
| S2    | S1 without `orderId_1`: what the schema declares at HEAD                     |

`status_1_createdAt_-1` exists in every state and is not touched.

## Tasks & Acceptance

The original D0-D6 checklist was never committed (it lived in a session note).
These steps are reconstructed from the code and the production evidence below.
Treat them as the plan of record from 2026-10-12.

- [x] D0 - The code that writes cases by payment reference is live, and
      production reports its commit. Evidence: Render deploy
      `dep-db6hkt8473hc73df6sag` made `84f0a81d` live at 2026-10-12 17:40:51Z;
      the boot log prints `release commit=84f0a81d...`.
- [x] D1 - Production is in S1. Evidence: Atlas Data Explorer, 2026-10-12, shows
      `_id_`, `orderId_1` (unique), `status_1_createdAt_-1`,
      `providerReference_1` (unique, partial), `orderId_1_createdAt_-1`, and 0
      documents.
- [x] Backup the same day: encrypted dump `tftw-prod-20261012-2015.7z`
      (owner-reported restore test).
- [x] D2 - Dry run against production, owner, 2026-10-12. Output: the dotenv
      banner, `Target: toofreshtowaste.puzhwhb.mongodb.net / toofreshtowaste`,
      `DRY RUN - would perform:` and the single step `dropIndex orderId_1`.
      Render still served `84f0a81d` (deploy `dep-db6hkt8473hc73df6sag`), which
      contains `7784777e` (Decision 3). Expected output: a dotenv banner line
      (`[dotenv@...] injected env ...` or, in newer dotenv,
      `◇ injected env (N) from .env`), then `Target:` naming the production
      cluster host and `toofreshtowaste`, then `DRY RUN - would perform:` with
      exactly one step, `dropIndex orderId_1`, and no `BLOCKED` line. A
      different host or database, or any other step (for example two
      `createIndex` lines), means the wrong database: stop.
- [x] D3 - Execute, owner, 2026-10-13. Output:
      `Target:     toofreshtowaste.puzhwhb.mongodb.net / toofreshtowaste`,
      `EXECUTED:`, `dropIndex orderId_1`. The dry run was repeated first in the
      same session, because the URI was typed again. Production was serving
      `84f0a81d`, and the merge deploying next (`988d26a4`) also contains
      `7784777e`.
- [x] D4 - Atlas shows four indexes and no `orderId_1`. Owner screenshot of Data
      Explorer, 2026-10-13 09:43 (Tunis): `_id_`, `status_1_createdAt_-1`,
      `providerReference_1` (unique, partial), `orderId_1_createdAt_-1`, all
      READY; 0 documents.
- [x] D5 - Seven days with no duplicate-key error on `refund_requests` in Render
      logs or Sentry: from 2026-10-13, so checkable on 2026-10-20. - moved to
      docs/owner-checklist.md (2026-12-07)
- [x] D6 - Set `status: done` and record the dates below. - done in code (audit
      2026-12-07: `.claude/work/refund-index-migration.md:2` `status: done`)

### Running D2 and D3 (owner, PowerShell, from `apps/food-waste-backend`)

```powershell
$s = Read-Host -AsSecureString "Production MongoDB URI (must end in /toofreshtowaste)"
$env:DATABASE_URL = [Net.NetworkCredential]::new('', $s).Password
if (-not $env:DATABASE_URL) { throw "Empty input - stopping (the .env value would be used)" }
pnpm migration:scope-refund-index            # D2: dry run, writes nothing
# Only if D2 named the production target and the single step "dropIndex orderId_1":
pnpm migration:scope-refund-index:execute    # D3
Remove-Item Env:DATABASE_URL
```

The database user needs `readWrite` on `toofreshtowaste` (it includes
`dropIndex`).

## Decisions

1. **2026-10-12 - Plan reconstructed and committed.** The first plan existed
   only outside the repository, which left the drop step without a written
   guard. Evidence for D0 and D1 is recorded above, not inferred.
2. **2026-10-12 - D3 is low risk because the collection is empty.** The only
   realistic failure is aiming at the wrong database, which the D2 output
   catches before anything is written.
3. **2026-10-12 - Rollback boundary.** Builds that do not contain `7784777e`
   upsert cases by `orderId` (`konnect-order.service.ts:188`, `:225`, `:255` at
   `9a123b06`) and rely on the unique `orderId_1` index to stop concurrent
   duplicates. After D3, the API must only run builds that contain `7784777e`
   (`git merge-base --is-ancestor 7784777e <commit>`). Commit dates do not
   answer this: `9a123b06` is newer than `7784777e` and does not contain it.
   Returning to such a build requires recreating `orderId_1` first, which is
   possible only while no order has two cases.
4. **2026-10-12 - The script names its target and refuses an implicit one.**
   Before this change the dry run printed only index steps, so any database
   already in S1 (local, a restored copy) looked identical to production, and a
   URI without a database name ran against `test`. `databaseNameOf()` is
   unit-tested in `test/migrations/scope-refund-request-index.spec.ts`.

## Open questions

None blocking.

## Closed (2026-12-06 audit)

Code and index in master. D5 (seven days with no duplicate-key error in the
Render logs) is an owner check: the Render log search timed out on 2026-12-06.
What is left is in `open-work-2026-11-12.md` (owner steps and code items), not
here.
