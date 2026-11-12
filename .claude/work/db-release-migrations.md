---
status: done
scope: backend
gate:
  pnpm --filter @foodwaste/backend check:ts && pnpm --filter @foodwaste/backend
  test:unit && pnpm --filter @foodwaste/backend test:db (database/) && CI boot
  smoke
---

## Intent

Put a controlled step between a code change and the production database. Today
data migrations are 16 hand-run `ts-node` scripts with no record of what ran
where, and indexes need a manual `db:create-indexes` after any deploy that adds
one. Both are forgettable, and a forgotten one ships code against a database
that does not match it.

## Constraints

- Render free plan: no pre-deploy command (render.com/docs/deploys). The old
  instance keeps serving while the new one starts; Render switches only once the
  new one is up.
- PM2 cluster: anything in the app's boot runs in every worker.
- CI holds no production credentials (ci.yml design).
- `autoIndex` stays off in production (every worker, silent failures, builds on
  large collections during traffic).

## Design

A release step, `node dist/database/migrate.js`, runs once per container start
**before** PM2 starts the app (Dockerfile CMD). It:

1. Takes a lock in MongoDB (`schema_migrations_lock`), so two instances starting
   together cannot both migrate; the second waits, then finds nothing pending.
2. Runs pending **data migrations** (`src/database/migrations/`, ordered
   registry), each recorded in `schema_migrations` once it succeeds. Data first,
   because a unique index can only be built after the duplicates are gone.
3. Creates **missing indexes** declared on schemas, on collections up to
   `MIGRATE_AUTO_INDEX_MAX_DOCS` (default 100,000). A missing index on a larger
   collection is **not** built automatically: the step fails with the command to
   build it at a quiet hour (`db:migrate --allow-large-index-builds`). Indexes
   whose options differ from the schema are reported, never changed: that needs
   a migration (drop + create).
4. Exits non-zero on any failure, so the new version never starts against a
   database it does not match, and Render keeps the previous one serving.

`db:migrate:status` shows what would run, read-only, against any database.

## Tasks & Acceptance

- [x] Schema registry moved into `src/database/` (ships in the image);
      `scripts/lib/schema-registry.ts` re-exports it
- [x] Index planner (missing / blocked / mismatched) with unit tests
- [x] Runner: lock, ordered migrations, records, index phase, dry run;
      integration tests on a real replica set (order, idempotence, failure
      stops, concurrency, large-collection guard, duplicates)
- [x] Registry test: every migration file registered, ids unique and ordered
- [x] Dockerfile CMD runs the step before PM2; boot-smoke runs it in CI
- [x] IndexSyncService (boot-time, fire-and-forget) removed: superseded
- [x] CLAUDE.md + migrations README: the process and the expand/contract rules

## Decisions

- 2026-10-15: **Release step in the start command, not in the app, not in CI.**
  Rejected: Render pre-deploy (paid only); the app's bootstrap (runs in every
  PM2 worker, and a failure becomes a restart loop); a GitHub Actions job (needs
  the production URL as a secret and Atlas open to GitHub's IPs). The start
  command runs once per instance, before any worker, and its exit code decides
  whether the version starts.
- 2026-10-15: **Built in, no migration library.** migrate-mongo would add a
  dependency and a JS config for what is a lock, a list and a collection; the
  repo already has the schema registry and the index comparison.
- 2026-10-15: **Forward-only.** No `down`: on MongoDB a rollback is a new
  forward migration, and expand/contract keeps the previous version working
  against the migrated database.
- 2026-10-15: **Large index builds are an explicit act.** Automatic below the
  limit (the common case, and the one people forgot); above it, the deploy waits
  for a person to pick the time.

- 2026-10-15: **Verified before review**: 16 unit tests (planner, registry), 15
  integration tests on a real replica set (order, idempotence, failure stops and
  retries, two instances migrate once, dead-lock takeover, lock timeout, index
  creation, large-collection guard, quiet-hour override, duplicates fail a
  unique index, a dedupe migration lets it build, option drift reported, dry run
  writes nothing). The lock test fails with the lock disabled. The compiled
  `dist/database/migrate.js` built all 323 declared indexes on an empty
  database, then 0 on a second run, and `verify:indexes:strict` reported no
  drift. Render's live service has no Docker Command override, so the Dockerfile
  CMD is what production runs.

## Open questions

- Non-blocking: the 16 legacy scripts in `scripts/migrations/` stay as they are
  (already run by hand, no record of where). New migrations go through the
  registry.

## Status note (2026-11-12)

Closed on code evidence in `open-work-2026-11-12.md`: every task is checked and
the work is on master. Its gate ran when it merged; it was not re-run for this
note.
