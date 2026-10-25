# Archive module

Nightly, moves soft-deleted records older than 30 days out of their collection
into `archive_data`, then hard-deletes them from the source. No routes.

## Data

`ArchiveData` (`schemas/archive-data.schema.ts`): `sourceCollection`,
`originalId`, `archivedAt`, and the whole source `document`. Indexes: unique
`(sourceCollection, originalId)` (a record is archived once),
`(sourceCollection, archivedAt desc)` for listing, `archivedAt`.

## Jobs

`tasks/archive.task.ts`: `ArchiveTask.handleArchiveCron`, every day at 05:00,
under the cron lock `ARCHIVE_DAILY` (one instance at a time).

## Rules

- Archived: orders, reviews, offers, establishments and user donations with
  `isDeleted: true` and `deletedAt` at least 30 days ago
  (`ArchiveService.archiveAllExpired`). The query bypasses the soft-delete
  middleware (`includeDeleted`).
- **Users are never archived**: orders, payments, refunds and reviews point at
  the user row. A closed account is anonymised in place instead
  (`.claude/rules/domain.md`, "A user row is never removed"; covered by
  `__tests__/archive-keeps-users.integration.spec.ts`).
- Batches of 50: insert into the archive (`ordered: false`), then delete the
  batch from the source. A rerun after a crash between the two finds the copies
  already archived; their duplicate-key errors are skipped and the source rows
  are deleted.
- An archived offer or order no longer resolves for whatever still points at it
  (a review's `offerId`, for one): readers must treat a missing referenced
  document as normal.

## Noticed, not changed

- `archiveAndPurge` reads every eligible document of a collection in one `find`
  before batching the writes, so memory grows with the backlog.
- `ArchiveService.findArchived` has no caller.

## Tests

- `archive/__tests__/archive-keeps-users.integration.spec.ts`
