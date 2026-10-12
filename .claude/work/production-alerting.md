---
status: in-progress
scope: backend
gate: >-
  pnpm --filter @foodwaste/backend check:ts; backend unit tests
  (payment-reconciliation.monitor.spec.ts); owner platform steps below
---

# Production problems reach the owner before users do (audit F-09)

## Intent

At audit time (2026-10-12) production had two default Sentry issue rules and
nothing else: no uptime check, no cron monitor, no error-rate alert, and Render
deploy failures went to the default notification setting. The API sleeping, the
scheduler stopping, the database becoming unreachable or a failed deploy would
be noticed by users first. Close that with what costs nothing.

## Constraints

- No paid plan (owner decision, 2026-10-12). Every Sentry plan includes one cron
  monitor and one uptime monitor; each further one is paid
  (https://docs.sentry.io/pricing/: cron $0.78, uptime $1.00 per monitor).
- Render free plan: the instance spins down after 15 idle minutes, and an
  instance that is down runs no cron.

## Tasks & Acceptance

- [x] Code: `payment-reconciliation` reports to a Sentry cron monitor through
      `Sentry.withMonitor` (schedule `*/5 * * * *`, Africa/Tunis, margin 2 min,
      max runtime 10 min, issue after 2 consecutive failures or misses). The
      monitor is created by the first check-in after deploy. Tested with a real
      Sentry client and a recording transport; three mutants killed.
- [ ] Owner, Sentry: **uptime monitor** on
      `https://api.toofreshtowaste.com/health/readiness`, every 5 minutes,
      alerting the owner by email. Acceptance: it shows green, and pointing it
      at a path that returns 404 for one check raises an alert.
- [ ] Owner, Sentry: after the first deploy of this change, open Crons ->
      `payment-reconciliation` and confirm check-ins arrive every 5 minutes and
      that the owner is a notification recipient.
- [ ] Owner, Sentry: **error-spike issue alert**: "the issue is seen more than
      50 times in 1 hour", environment `production`, action email the owner.
- [ ] Owner, Render: Account settings -> Notifications -> email on **deploy
      failed** (the service has `notifyOnFail` set to `default`, the workspace
      setting).
- [ ] 7 days with the cron monitor green except during deploys.

## Decisions

1. **2026-10-12 - The one free cron monitor goes to payment reconciliation.** It
   is the safety net that settles payments whose webhook never arrived, so its
   silence costs money, and at every 5 minutes it doubles as a heartbeat for the
   scheduler and the process. Payment expiry (every 2 minutes) was the
   alternative; a stalled reconciliation is the costlier failure.
2. **2026-10-12 - Check in only from the lock winner.** A process that loses the
   lock did not run the job, so a check-in from it would report a run that never
   happened.
3. **2026-10-12 - A 5-minute uptime check also keeps the free instance awake.**
   That is a side effect, not the purpose, and it fits the free plan: with the
   second service suspended, one service running all month uses about 744 of the
   750 free instance hours.

## Open questions

None blocking.
