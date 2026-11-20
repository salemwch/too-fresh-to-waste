---
status: done
scope: cross-app
gate: pnpm --filter @foodwaste/backend check:all
---

## Intent

The second save of the admin settings fails and leaves the platform on the
default settings (blocking). In the same PR, two small backend fixes with no
owner decision: two admins restarting the donation fund together, and fractional
points accepted on a points donation. Recorded 2026-11-19 in
`open-work-2026-11-12.md` and `donation-pool-endless-rounds.md` (open
questions).

## Constraints

- `.claude/rules/backend-architecture.md` § Migrations: changing or dropping an
  index needs a migration (the release step only adds indexes). Idempotent,
  forward-only, proven in `database/__tests__` on a replica set, then
  `db:migrate:status` against production before merge.
- Do not modify production data. The owner runs the read-only checks below.
- Real MongoDB tests (HTTP + replica set), red on unpatched code first.
- Full `test:db:local` before merge; one PR for all three items.

## Owner checks before the migration is written (read-only, production)

```js
db.system_configs.getIndexes();
db.system_configs.countDocuments();
db.system_configs
  .find({}, { configKey: 1, version: 1, isActive: 1 })
  .sort({ version: -1 });
```

- Is `configKey_1` (unique) present? (The release step may have created it.)
- How many versions, and how many with `isActive: true`? More than one active
  version must be resolved by the migration before the partial unique index.

Also still open from PR #195 (before the manual API deploy):

```js
db.donationpools.find(
  { isArchived: false },
  {
    status: 1,
    season: 1,
    activeGoalCategory: 1,
    currentAmount: 1,
    targetAmount: 1,
  },
);
```

## Tasks & Acceptance

- [x] **Admin settings versions.** `system-config.schema.ts:51` has `configKey`
      `unique: true`; every version stores `platform_config`.
      `SystemConfigService.updateSystemConfig` (switch-off at ~line 234, new
      version at ~239) and `rollbackToVersion` (~346 / ~350) switch the active
      version off, then insert: the insert fails E11000 and the platform is left
      with no active version. Fix: unique index on `configKey` for active
      versions only (`partialFilterExpression: { isActive: true }`), a migration
      that drops `configKey_1` and creates it (keeping one active version if
      several), and the switch-off + new version in one transaction. Acceptance:
      an HTTP spec on a replica set saves twice and rolls back, each answers 200
      and `GET /admin/config` returns the latest version; a failed insert leaves
      the previous version active. The history and rollback specs no longer set
      the index aside.
- [x] **Restart race.** `DonationsService.resetPool()` (~line 894) takes no
      argument, so two admins restarting together both restart and the history
      keeps an empty round. Fix: the restart names the round the admin saw
      (`POST /admin/donations/pool/reset` body with the pool id, web admin sends
      it) and answers 409 `CONFLICT` when that round is no longer the active
      one, like `updateActivePool`. Acceptance: two concurrent resets on a
      replica set, exactly one restarts, the other gets 409; openapi
      regenerated. Touches web admin (the call site), so add the web gate.
- [x] **Whole points only.** `DonatePointsDto.amount`
      (`loyalty/dto/loyalty-account.dto.ts:124`) is `@IsNumber() @Min(1)`, so
      1.04 points is accepted. Fix: `@IsInt() @Min(1)`. Acceptance: 1.04 answers
      400 with the translated validation message, 1 and 25 succeed; check the
      web and mobile callers send integers.
- [x] Gates: `check:all`, `test:db:local`, `verify:indexes:strict`, web
      `type-check`, the four adversarial lenses.

## Decisions

- 2026-11-19: items 1, 2 and 5 of the open list go together in one backend PR
  (owner agreed to the suggested order). Item 6 (offer list refresh) and items
  3 + 4 (manual goal move, "together" total) are later PRs, waiting on the
  owner's answers.

- 2026-11-20: the settings migration (20261120-01) is written for every state
  the owner's check could show, so it did not wait for it: no collection (the
  release step builds the index), `configKey_1` present or not, one or several
  active versions (the newest by createdAt then _id stays active). Proven in
  `one-active-config-version.integration.spec.ts` and by `db:migrate` +
  `verify:indexes:strict` on a throwaway database seeded with the old unique
  index. A collection with no active version is left as it is: which stored
  version should be live is the admin's call.
- 2026-11-20: the save now builds the new version on the stored settings, not on
  `SystemConfigMapper.toInterface` (which leaves most fields out and renames
  others), and merges only the fields the save sent (the validation pipe fills
  unsent DTO fields with `undefined`). Found by the concurrent-save test: every
  save reset every setting it did not send to the schema default. Unreachable in
  production while `configKey_1` was unique (the second save failed); the
  owner's check shows whether it exists there. Fixing the index alone would have
  shipped it; fixed in this PR.
- 2026-11-20: the restart names the round (`season`) the admin saw rather than a
  pool id: the plan's own words ("names the round the admin saw"), no new field
  on `DonationStatsResponseDto` (also public), and rounds only go up, so a stale
  number cannot match again. Absent means "no pool was shown"; a client that
  sends nothing while a pool is shown gets 409, never a second restart. The web
  shows a translated toast and reloads the round on 409.

- 2026-11-20 (review, one wave after the four lenses): two first saves both
  apply (the write conflict on `one_active_config` is retried like the other),
  proven by a test; the E11000 -> 409 mapping stays only as a fallback nothing
  reaches. A `null` setting counts as not sent. A pool stored with no round
  number counts as round 1 in the restart too (it restarted twice). A duplicate
  key in the restart answers 409. The 409 copy says the fund changed (another
  admin, or a donation finished the round), not only another admin. The restart
  is disabled while the pool has not loaded. The body is documented optional
  (`@ApiBody required: false`). Interleaving tests (a save or restart overtaken
  between its read and its write) fail when the read leaves the transaction.
  Shared `DonatePointsSchema` is whole points too (nothing imports it).
- 2026-11-20: the version still serving during the deploy can save once
  `configKey_1` is gone, with its lossy merge: settings are not saved during the
  API deploy (PR note).

- 2026-11-20: gates green: backend `check:all` (321 suites), full
  `test:db:local` (209 suites, 5549 tests), `db:migrate` +
  `verify:indexes:strict` on throwaway databases (fresh, and seeded with the old
  `configKey_1`: no drift), web `type-check`, `check:design`, full web test (248
  suites), mobile `type-check`. The four lenses ran once; their findings were
  fixed in one wave or recorded below.

## Open questions

- Blocking for the migration only: the owner's read-only `system_configs` check
  above. Everything else can start before it.
- Non-blocking (owner): production may have a stored settings version and none
  active (left by a failed second save): the platform then runs on the defaults.
  The owner's check shows it; if so, the admin saves the settings once after the
  deploy (the save starts from the defaults plus what it sends). A rollback
  answers 404 `CONFIG_NOT_FOUND` while no version is active, unchanged by this
  PR.
- Non-blocking, later PR: `validateConfig` checks the save, not the merged
  result: a payment save that does not resend `stripeEnabled` or `paypalEnabled`
  is refused ("At least one payment provider must be enabled"), and min/max
  order values are compared only when both are sent.
- Non-blocking, later PR (review 2026-11-20, all pre-existing):
  `emitConfigChangedEvents` and the audit read the raw DTO / the mapped view
  (events fire for unsent fields, previous values are `undefined`); two admins
  with the settings page open overwrite each other (the page sends every field,
  no version check); `importConfig` lets wrong types reach Mongoose (500, not
  `CONFIG_IMPORT_INVALID`); the settings page has no error message on a failed
  save or rollback; nothing compares the controllers' OpenAPI document with the
  committed `openapi.json` (request bodies, types); `version` is unique only
  because saves are serialized (no index).
- Non-blocking, later PR (owner yes/no): refresh the featured and urgent offer
  lists when the expiry job expires offers (once per run), on a store
  suspension, and when an offer sells out or comes back; leave plain stock
  counts to the 60-120 s cache.
- Non-blocking, later PR (owner decision): manual move of `activeGoalCategory`.
  Recommendation: "skip to goal X", skipped goals recorded as skipped (not
  funded), target recomputed, money stays. Alternative: remove the control.
- Non-blocking, later PR (owner decision): mobile OrderDetails "together".
  Recommendation: show the total of the round the order's gift went to
  (`order.donationPoolId`). Ships with the next AAB.
