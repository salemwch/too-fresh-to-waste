---
status: done
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:all && test:db:local && pnpm --filter
  @foodwaste/mobile type-check test && pnpm test:scripts
---

## Intent

Close every open question `notification-preference-gate.md` left (PR #199), so
what a person's settings show is exactly what the send check reads, every switch
that is stored is read, every admin target reaches the people it names through
the check, and a driver can set their own job alerts in the app.

## Constraints

- One reader of a category's switches for the send check and for GET:
  `CHANNEL_DEFAULTS` under whatever is stored as a boolean.
- `NotificationChannel` keys stay; nothing is renamed. `security` stays a filing
  channel for notification records.
- Account notices obey the master push switch only (owner, 2026-11-18 /
  2026-11-22); their email and SMS always go.
- Migrations are idempotent, batched, expand/contract
  (`backend-architecture.md`).
- Driver UI: inline on an existing screen, with empty, loading and error states;
  switches answer at once and roll back on failure (`performance.md`).
- Translations in en / fr / ar together.

## Tasks & Acceptance

- [x] Partial entries: a `channels` entry in PATCH is one to three booleans of
      push / email / sms, for a settable channel, else 400; each switch sent is
      written by its own path, so the others are kept (a stored entry that is
      not an object is replaced whole: defaults under the switches sent). GET
      answers each settable channel through the same reader the send check uses
      (`settableChannelsOf`). Spec: a switch never stored reads as its default
      in both; two writes to one category both land.
- [x] `security` is not a switch: PATCH refuses it (400), GET does not list it,
      new rows do not store it, a migration removes it from stored rows. Spec:
      every trigger filed under a non-settable channel is an account notice.
- [x] Old records: a migration files every stored notification under its
      trigger's channel (`TRIGGER_CHANNEL`). Spec on a replica set: re-run
      changes nothing.
- [x] Admin targets: `userIds` becomes one send per person, each through the
      check (at most 500, each an ObjectId); `segment` and `location` answer
      400; the service refuses a request that names no single person and no
      literal address (`INVALID_TARGET`).
- [x] Season winner: a category refusal is its own failure
      (`BLOCKED_BY_CATEGORY`) and its own outcome (`category_off`), not
      `push_disabled`.
- [x] Driver app: a Notifications card on the Earnings screen with the master
      push switch and "New jobs near me" (`driver_jobs.push`), loading, error
      and ready states, en / fr / ar.

## Decisions

- **2026-11-22 - `security` is not a switch (owner).** Rejected: account notices
  obey `security.push` (would reverse the 2026-11-22 decision for one category).
- **2026-11-22 - Admin `userIds` fan out; `segment` and `location` are refused
  (owner).** Segment sends stay on the admin broadcast page, which resolves
  segments. Rejected: refuse all three.
- **2026-11-22 - The driver's switches go on the Earnings screen (owner).** A
  card with the master push switch and new jobs near me. Rejected: a single
  switch on the jobs list; a concepts page first.
- **2026-11-22 - Merge, do not demand all three.** A PATCH entry may carry one
  switch; the server merges it over what is stored, in the update itself, so two
  writes to different switches of one category both land.
- **2026-11-22 - A category refusal gets its own failure code.** Only the season
  winner tells the two apart today; the processor treats both as permanent.
- **2026-11-22 - Each switch is written by its own path, not merged in a
  pipeline.** `$set channels.<c>.<type>` keeps the switches not sent and needs
  no read; a stored entry missing a switch reads as its default through
  `channelSwitchesOf` (GET and the check share it). Rejected: a `$mergeObjects`
  pipeline update (skips the schema's validation, so a non-boolean would be
  stored); requiring all three switches (two writes to one category would
  overwrite each other).
- **2026-11-22 - The trigger route caps the people its override names.** Its
  body has no DTO, so the 500 cap is checked in the controller before the
  service splits `overrides.target.userIds`.
- **2026-11-22 - `segment` and `location` were removed from
  `NotificationTarget`, not only from the DTO.** Nothing read them; with the
  type gone, no internal caller can set a target that reaches nobody.

- **2026-11-22 - Review findings fixed in one wave.** `/send/bulk` items are
  validated one by one (`createAppArrayPipe`: the global pipe does not look
  inside an array); the trigger route has a DTO (`TriggerNotificationDto`,
  overrides may leave out type / target / payload but never null them); a send
  needs `target` and `payload` objects (a missing one was a 500 on `/send` too);
  ids are deduped in either case; only an email may go to a literal address; the
  cap answers `BULK_TOO_LARGE`. Mobile: both switches hold while either save
  runs, a rollback only over this answer, a server answer never into a cleared
  cache or another account's, and the master switch says its own failure once
  (`OWN_ERROR_UI_META`; it showed two toasts before).
- **2026-11-22 - The 500 cap counts people, not sends.** A trigger with several
  active templates sends each person one message per template; the owner's cap
  is on people. Kept.
- **2026-11-22 - Not changed, with the reason.** A rollback to the version
  before leaves stored `category_off` outcomes in place: standings are written
  with `updateOne`, never hydrated and saved, so the old enum is not checked
  against them.

- **2026-11-22 - Corrections after the claims review (earlier lines kept as
  written).** The trigger route's cap is no longer only in the controller: the
  route now has a DTO, so `overrides.target.userIds` is also held to 500 by
  `@ArrayMaxSize`. The cap counts sends once split, summed over a bulk request,
  not distinct people. An older API does not refuse a one-switch PATCH: it
  stores the entry it is sent and its schema defaults fill the rest (email on),
  so the mobile card sends the whole `driver_jobs` entry. A preference row
  erased between the read and the write was a 500, not a 404: it now answers 404
  `USER_NOT_FOUND` and writes nothing. The old PATCH could store a `null` entry,
  so migration 20261122-02 also removes entries that are not objects, and a
  PATCH over one replaces it whole. Both migrations run in batches
  (`database/batched-update.ts`).

- 2026-11-22, full gate: the full DB run found a whole entry written by
  `channelSwitchesSet` stored a Mongoose `_id` (the Map's `of` was an implicit
  subschema); the entries are now an explicit subschema with `_id: false` (never
  sent: GET builds each entry from its three switches). It also failed
  `mfa-change-notice` once: the test backdates a refresh token and the
  `expiresAt` TTL index can reap it before the assertion, so that assertion
  takes revoked or reaped, never live. Gate: build:deps, web and mobile
  type-check, mobile test 402/8156, test:scripts, check:lockfile, backend
  check:all, test:db:local 212 of 214 then both rerun green.

## Open questions

(none)
