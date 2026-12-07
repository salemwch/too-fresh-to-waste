---
status: done
scope: backend
gate: >-
  pnpm --filter @foodwaste/backend check:ts; backend unit suite; backend test:db
  (real MongoDB); GitHub `ci` gate; adversarial review
  (.claude/rules/adversarial-review.md)
---

# Durable deadlines: MongoDB holds every deadline, the queue is the fast path

## Intent

Three things the API must do at a future time are recorded only as delayed Bull
jobs in Redis (or not at all). If Redis loses its data, they never happen. Make
MongoDB the record of each deadline and add a periodic sweep that catches up
whatever the queue missed, so the app is correct on any Redis, including Render
Key Value free (no persistence, may restart at any time), which is the planned
move off Redis Cloud free (no TLS on that plan).

## Constraints

- No new MongoDB index: production has autoIndex off and an index needs a manual
  `db:create-indexes` run. Existing `{ status, expiresAt }` and
  `{ metadata.scheduledReactivation.status, .scheduledFor }` serve the sweeps.
- Queue job and sweep must never both act: every action is an atomic conditional
  update (the claim), shared by both paths.
- Scheduled work goes through `CronLockService.runExclusive` (PROCESS_ROLE gate
  plus lock), in `src/<module>/tasks/*.task.ts`, as the other crons do.
- Real-MongoDB integration tests (project memory: real MongoDB tests by
  default), including "the queue job was lost".

## Tasks & Acceptance

- [x] **Delivery timeouts.** Sweep releases `DRIVER_ASSIGNED` orders whose
      `driverAssignedAt` is older than `DRIVER_DELIVERY_TIMEOUT_MINUTES` through
      `autoUnassignOnTimeout` (already an atomic conditional update).
      `OUT_FOR_DELIVERY` is never released (unchanged rule).
- [x] **Pickup reminders.** New `pickupReminderSentAt` on the order, claimed
      atomically before sending; the queue processor and the sweep share
      `sendIfDue`. Only pickup orders not yet collected (`PENDING`, `RESERVED`,
      `CONFIRMED`, `READY_FOR_PICKUP`), between the 2-hour mark and the end of
      the pickup window. At most once: a failed send is logged, not retried (see
      Decision 2). Fixes: reminders for cancelled or collected orders, and
      "pickup" reminders scheduled for delivery orders.
- [x] **Establishment reactivation.** The `establishment-management` queue was
      never registered and had no processor, so scheduled reactivations never
      ran and cancellations were never recorded. Suspension with a date now
      persists `metadata.scheduledReactivation` (pending); a sweep reactivates
      due ones atomically, with an audit entry; any other status change marks it
      cancelled. The dead queue code is removed.
- [x] **REDIS_URL credentials are authoritative** (found preparing the move): a
      password-less internal URL fell back to REDIS_PASSWORD, which would send
      the old provider's password to Render Key Value and fail every connection.
      Tested, mutation-checked.
- [x] **Merchant emails through NotificationService**: carried out in
      `.claude/work/notification-email-channel.md` (Decision 10).
- [x] Adversarial review (four lenses, separate agents); findings fixed and
      covered: string dates from JSON, past/invalid dates rejected before any
      write, re-suspension and every other saved status change cancel a pending
      schedule, lapsed subscriptions stay inactive, per-item isolation, audit
      failure isolated from events and notification, reminder late limit, sorted
      batches, empty/NaN timeout values, stale delayed job removed, task
      registration and shared-lock guards in `cron-lock-coverage.spec.ts`.
- [x] Local gates 2026-10-14: check:ts, check:lint, check:format, knip:strict,
      check:jest-floors, test:ci (178 suites, 2,912 passed; functions 18.2%),
      test:db (34 suites, 608 passed), build, boot smoke (live in 8 s). Floors
      raised: unit 2,871 -> 2,912, integration 563 -> 608.
- [x] PR #122, CI green, merged as 3b2303d9; live 2026-10-14 10:27 UTC, liveness
      reports that commit, no errors logged after start.
- [x] Then the Redis move (separate step, infra): Render Key Value free, private
      network, `noeviction` (Bull requires it), production `REDIS_URL` switched,
      render.yaml updated, verified; Redis Cloud deleted after a few days
      (owner). - moved to docs/owner-checklist.md (2026-12-07); the cutover
      itself was done on 2026-10-16 (`docs/runbooks/redis-migration.md:3-7`:
      Render Key Value, `noeviction` read at boot); left for the owner: the
      Redis Cloud clean-up

## Decisions

1. **2026-10-14 - Sweeps rather than a second queue.** A deadline that must not
   be lost belongs in the database; the queue only makes it punctual. A sweep
   every few minutes bounds lateness after a Redis loss to one interval.
2. **2026-10-14 - Reminders are claimed before sending, at most once.**
   Claim-first prevents two senders. A failed send is not retried:
   NotificationService.sendNotification never throws and reports "no device
   token" and "blocked by preferences" the same way as a transient failure, so
   releasing the claim would retry such a customer every sweep, writing a
   notification record each time. The old processor never retried either.
3. **2026-10-14 - Reactivation runs on the sweep alone.** Minute-level precision
   is enough for "suspended until Friday", and it removes a Redis dependency
   instead of fixing a queue nothing consumed.
4. **2026-10-14 - A REDIS_URL is a complete connection spec.** Its protocol was
   already authoritative over REDIS_TLS; its credentials now are too, so a
   leftover REDIS_PASSWORD cannot break a move to a provider that needs none.
   The REDIS_HOST paste-recovery path keeps the env fallback.

5. **2026-10-14 - A reactivation date is validated before anything is written.**
   A past or unparseable date is a 400 (`REACTIVATION_DATE_IN_PAST`,
   `INVALID_DATE`), not a suspension saved with no schedule. Rejected: storing
   it and letting the sweep reactivate at once, which turns a typo into an
   immediate reactivation.
6. **2026-10-14 - Any saved status change cancels a pending schedule** (schema
   `pre('save')` hook), and the admin path cancels on re-suspension without a
   date. Rejected: cancelling only in the admin method, which left trial
   extension, mark-as-paid and the establishment endpoints holding a stale date
   the sweep would later act on. The sweep's own `findOneAndUpdate` does not run
   the hook and marks its record completed.
7. **2026-10-14 - The sweep restores `status`, not the subscription.** The claim
   pins `subscriptionStatus`; a subscription that lapsed during the suspension
   comes back ACTIVE with `isActive: false`, as the trial-expiry job left it.
8. **2026-10-14 - Side effects after a committed reactivation run
   independently.** Audit, events and the owner email each log their own
   failure. Rejected: one try block, where a failed audit write skipped the
   event that re-shows the establishment's offers.

9. **2026-10-14 - The owner-email fix is reverted; the email channel is its own
   item.** The reactivation spec showed owner emails from
   establishment-management never send: the guard requires `ownerId._id` to be a
   string and no caller populates the owner. A fix (load the owner) was written,
   tested and mutation-checked, then reverted before commit, because one layer
   down: `EmailNotificationService.getEmailAddress` returns
   `user_<id>@example.com` (a stub), and `establishment_status_changed` is not a
   `NotificationTrigger`, so the record fails the schema enum. Turning the guard
   on would have sent approval and rejection mail to fake addresses through
   Resend. `notifications/listeners/trial-expiry.listener.ts` already uses that
   channel, so it likely does so today. Fixing it touches every `type: 'email'`
   caller and belongs in its own change. Rejected: shipping the guard fix alone
   (more fake-address sends), and fixing the channel here (scope and blast
   radius).

10. **2026-10-14 - Decision 9's item is done in its own change.** See
    `.claude/work/notification-email-channel.md`; it re-applies the owner lookup
    together with the real recipient, the typed trigger and the queue fixes, so
    the reactivation sweep's owner email is sent from there on.

## Known limits (accepted, not fixed here)

- **On the deploy of this change**, a reminder the old code sent in the 30
  minutes before it can be sent once more: those orders carry no
  `pickupReminderSentAt`. At most one duplicate push per order, only in that
  window. Rejected: a pre-deploy backfill, which would need the old send times
  that were never stored.
- Suspensions created **before** this change with a date were never stored (the
  old code only logged them), so they are not backfilled. They stay suspended
  until an admin acts, as they did before.
- Until the notification-email-channel change is live, the scheduled
  reactivation's owner email sends nothing, like the admin path (Decision 9).
- The reminder and status-change copy is English only. Pre-existing; the
  notification templates are not localised.
- While Redis is unreachable every sweep skips its ticks: the cron lock fails
  closed. Deadlines are caught up when Redis returns, except reminders whose
  late limit passed meanwhile.
- Lowering `DRIVER_DELIVERY_TIMEOUT_MINUTES` applies to assignments already in
  flight: the sweep reads the current value, so they may be released earlier
  than the driver was told.
- The schema hook was not mutation-checked by editing the file (that run was
  interrupted). Its test cannot pass without it: nothing else marks the schedule
  cancelled on that path, so the sweep would reactivate.

## Open questions

None blocking.
