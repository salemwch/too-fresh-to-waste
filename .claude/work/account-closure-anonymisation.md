---
status: done
scope: backend
gate:
  pnpm --filter @foodwaste/backend check:ts && account-erasure integration spec
  on a replica set && db:migrate:status
---

## Intent

A user row is never removed from `users`. Orders, payments, refunds, reviews,
issue reports and payouts point at it by id, and a missing row breaks them
(reviews vanish from lists, payouts throw `Merchant not found`, the review
processor reads `reviewer.firstName` of null). Closing an account keeps the row
and, after a grace period or at once when erasure is asked, removes what
identifies the person. Owner decision, 2026-10-22: "yes i agree with that".

## What the code did before (verified 2026-10-22, file:line in the map)

- Self delete (`DELETE /auth/me`) and admin soft delete:
  `UsersService.softDelete` sets DELETED + `deletedAt`, bumps the token version,
  emits `admin.user.deleted` (listeners end sessions, cancel open orders, clear
  device tokens, hide reviews/favourites, erase issue reports). Name, email,
  phone stay.
- The nightly archive (`archive.service.ts`) copied DELETED users older than 30
  days, **whole** (password hash, MFA secrets, IPs), into `archive_data` with no
  expiry, then `deleteMany` from `users`.
- `DELETE /privacy/data/delete` (any signed-in user): `complete_deletion` did
  `findByIdAndDelete` and emitted nothing (open orders were not cancelled);
  `soft_delete` closed the row without the token bump or the event;
  `anonymization` passed `undefined` for phone and photo, which Mongoose drops,
  so both stayed, and `googleId` stayed (a Google sign-in then found the row and
  answered ACCOUNT_INACTIVE for ever).
- Admin `?hard=true`: `findByIdAndDelete`, and the admin audit stored the whole
  user document (`previousValue = user.toObject()`) for 730 days. Soft delete
  stored the same snapshot.
- `UsersService.hardDelete` / `remove`: no caller.

## Rules

1. Nothing removes a user row. Every erasure is one shared anonymisation
   (`users/utils/account-anonymization.util.ts`), applied by one update.
2. Self delete and admin soft delete: closed now (DELETED), restorable by an
   admin for 30 days, anonymised by the daily task once 30 days have passed.
3. `complete_deletion`, `anonymization` and admin hard delete: closed and
   anonymised at once, `admin.user.deleted` with `hardDelete = true`.
4. Anonymised: email `deleted-<id>@deleted.invalid` (RFC 2606 reserved, unique
   by id, deterministic so a rerun is harmless), name "Deleted User", status
   ANONYMIZED, `isAnonymized`, `anonymizedAt`, `deletedAt` kept (set if
   missing), token version bumped once. Removed: password, googleId, phone,
   avatar, profile image, address, verification and reset tokens, saved
   locations and location history, login history, MFA, trusted devices, security
   settings, `invitedBy`, `deletionReason` (free text), the IP / user agent
   inside consent records, and everything in each audit entry but its action and
   time (details held IPs, masked phones, cities, free-text reasons). Kept: id,
   role, organisation / establishment links, dates, the audit and consent
   actions themselves (proof of what happened). A rerun changes nothing (token
   version, `updatedAt`, audit entry move only the first time).
5. An anonymised account cannot be restored (`USER_ANONYMIZED`); one closed more
   than 30 days ago cannot either (`USER_RESTORE_WINDOW_ENDED`), even if the
   daily task has not run yet.
6. The admin audit records the account's state (role, status, provider, dates),
   never its personal data.
7. The admin status endpoint can neither set DELETED / ANONYMIZED
   (`USER_STATUS_USE_DELETE`: closing goes through delete) nor change a closed
   or anonymised account (`USER_ACCOUNT_CLOSED`: reopening goes through
   restore).
8. Every erasure publishes `admin.user.deleted` (`hardDelete = true`) and
   records it in `erasureNotifiedAt`. The daily task publishes it for any
   anonymised row still at null (publish failure, crash after the write, rows
   the migration anonymised). It records publication only: the in-process bus
   does not wait for listeners.
9. Closing an account already closed is a no-op (no second event); an unknown id
   is 404.

## Tasks & Acceptance

- [x] `anonymizedAccountUpdate(now)` pipeline; every field in rule 4 proven on a
      real replica set, rerun idempotent.
- [x] `UsersService.eraseAccount`: open, DELETED-in-grace and already anonymised
      accounts; one event with `hardDelete = true`.
- [x] `UsersService.anonymizeClosedAccounts(cutoff)` + daily task under a cron
      lock; younger closures and active accounts untouched.
- [x] Archive no longer touches `users`.
- [x] Privacy `soft_delete` -> `softDelete` (event + token bump);
      `anonymization` / `complete_deletion` -> `eraseAccount`; row stays.
- [x] Admin hard delete -> `eraseAccount`; audit snapshot without PII.
- [x] `restore` refuses an anonymised account; a re-registered email answers
      409, not 500.
- [x] `hardDelete` / `remove` removed.
- [x] Migration: every `archive_data` user snapshot becomes an anonymised row
      under its original id (so old orders point at a row again), then the
      snapshot is deleted; ANONYMIZED rows written by the old code are
      anonymised again. Idempotent, proven on a replica set.
- [x] After the email re-registers / the same Google account signs up again, a
      new account is created (no unique-index collision).

Review fixes (adversarial review, four lenses, 2026-10-22):

- [x] Audit details and `deletionReason` removed; removed fields asserted from a
      written-out list plus a text scan of the whole row, not from the constant.
- [x] Rerun truly idempotent (`firstTime` in the pipeline, `timestamps: false`
      on every anonymising update); the test compares the whole row.
- [x] `erasureNotifiedAt` + daily task step 2; publish failure retried.
- [x] Admin status endpoint guards (rule 7).
- [x] Restore enforces the window, restores rows closed by older code with
      another status, re-reads on a lost race.
- [x] `softDelete` on a closed account is a no-op.
- [x] Task body, `anonymizeUserOrders`, `retainLegalData`, public people count
      covered by real-MongoDB specs.

## Decisions

- 2026-10-22 - Anonymise in one aggregation-pipeline update, not
  `$set: { x: undefined }` (dropped by Mongoose) and not read-modify-write
  (races with a concurrent login write). The email is derived from `_id` inside
  the pipeline so the same update serves one account, the daily task and the
  migration.
- 2026-10-22 - The grace task lives in the users module, not in the archive: the
  archive moves records, this changes one. No new constructor dependency on
  `UsersService` (it already has the model and the event bus), so no
  TestingModule changes.
- 2026-10-22 - The legacy `archive_data` user snapshots are deleted once their
  stub row exists. They are copies of personal data of people who asked to
  leave; the non-personal part (id, role, dates) moves to the stub. Rejected:
  keeping them "for investigation" (no reader exists, `findArchived` has no
  caller or route) - that is exactly the data rule 1 erases.
- 2026-10-22 - The anonymised name is stored in English ("Deleted account").
  Rejected for now: rendering by locale from `isAnonymized` on every merchant
  and admin view (many readers, separate change; see open questions).
- 2026-10-22 (review) - Reversal of the entry above: the stored name is "Deleted
  User", not "Deleted account", because the legal page promises "Deleted User".
  Still English, still one stored value.
- 2026-10-22 (review) - The audit log keeps action and time only. Rejected:
  unsetting known detail keys (the details are free-form per action; a list
  would miss the next one).
- 2026-10-22 (review) - Lost erasure events are retried from a durable stamp
  (`erasureNotifiedAt`), following the "deadlines live in MongoDB" rule. The
  stamp means "published". Rejected: making `EventBusService` await listeners
  (changes every event in the app). Listener failures stay with each listener's
  own recovery (the private-upload sweep for issue reports).
- 2026-10-22 (review) - The daily task publishes erasures in its own step rather
  than right after each anonymisation: one path for new rows, lost events and
  migrated rows.
- 2026-10-22 (review) - `anonymizeUserOrders` wrote `customerInfo.*`,
  `pickupDetails.contact*` and `anonymized*`, none declared on the Order schema,
  so strict mode dropped them and only `deliveryAddress` was written. Now it
  writes what exists: `deliveryAddress` null and the customer's free-text
  `pickupDetails.instructions` removed.
- 2026-10-22 (review) - `retainLegalData` keeps its old effect (soft_delete
  records `dataSubjectRights.deletionRequested`); transaction records are kept
  whatever it says.
- 2026-10-22 (review) - The public "people" count excludes DELETED and
  ANONYMIZED consumers: rows are no longer removed after 30 days, so without
  this the figure would only ever grow.

## Open questions

- Non-blocking: rows removed by `complete_deletion` / admin hard delete before
  this change left no snapshot; their orders point at nothing. A stub per
  orphaned `customerId` is possible (role consumer); not done here.
- Non-blocking: closing a merchant or driver account leaves establishments and
  offers live and keeps `driver_profiles.idCardNumber` / `address`. Needs a
  product decision (what happens to a shop whose owner leaves).
- Non-blocking: during the 30-day grace the Google id stays on the DELETED row
  (needed for a restore), so signing up again with the same Google account
  collides on the unique `googleId` index until the account is anonymised.
- Resolved 2026-10-22: admin `PATCH /admin/users/:id/status` setting DELETED /
  ANONYMIZED as a bare status (rule 7).
- Non-blocking: an erasure racing a restore. Restore re-checks in its write, but
  an erase that reads "open" before a restore and writes after it anonymises the
  restored account. The admin asked for both; not guarded.
- Non-blocking: a login write already in flight when the account is anonymised
  can push one `loginHistory` entry back. The token bump makes the session
  useless; the entry is not removed until the next erasure.
- Non-blocking: an admin can erase their own account or the last admin.
- Non-blocking: during the deploy, or after a rollback, the old version's
  archive can still write user snapshots and remove rows; the old restore can
  reactivate an anonymised row (it checks only `status: DELETED`). The migration
  is idempotent, so rerunning it (`db:migrate`) cleans up after a rollback.
- Non-blocking: erasing an account while one of its deliveries is
  DRIVER_ASSIGNED / OUT_FOR_DELIVERY clears that order's drop-off address
  (behaviour unchanged from before; account closure never cancels those).
- Non-blocking: admin user lists show anonymised rows ("Deleted User"), and the
  web actions menu still offers suspend / block on a closed row; the server
  answers `USER_ACCOUNT_CLOSED` (translated). Hiding them is a web UI change.
- Non-blocking: the archive still purges soft-deleted orders, reviews, offers,
  establishments and user donations into `archive_data`.
- Non-blocking: existing admin audit entries already hold full user snapshots
  (730-day TTL); not rewritten here.

## Status note (2026-11-12)

Closed on code evidence in `open-work-2026-11-12.md`: every task is checked and
the work is on master. Its gate ran when it merged; it was not re-run for this
note.
