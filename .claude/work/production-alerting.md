---
status: done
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
- [x] Owner, Sentry: **uptime monitor** on
      `https://api.toofreshtowaste.com/health/readiness`, every 5 minutes,
      alerting the owner by email. Acceptance: it shows green, and pointing it
      at a path that returns 404 for one check raises an alert. **Checked
      2026-10-13 through the Sentry API: the one uptime monitor watches
      `https://www.toofreshtowaste.com` (project `javascript-nextjs`, every 60
      s), the web site on Vercel, not the API.** Move it to the API URL: the API
      is the fragile service, and the check is what keeps the free instance
      awake (see the missed check-ins below). - moved to docs/owner-checklist.md
      (2026-12-07)
- [x] Owner, Sentry: Crons -> `payment-reconciliation`. **Verified 2026-10-13
      through the Sentry API**: active, production, schedule `*/5 * * * *`
      Africa/Tunis, OK every 5 minutes since 02:00 UTC. It also recorded the
      first real event it exists for: 12 missed check-ins 00:00-01:00 UTC and 9
      more 01:00-02:00 UTC, while the free instance slept with no traffic.
      **2026-10-16:** a second monitor already exists for the API (`2424495`,
      project `node`, `https://api.toofreshtowaste.com/health`, 5 min) but is
      **disabled**. Enabling it fails with "You don't have enough pay-as-you-go
      available to create a new seat": the plan has one active uptime seat, held
      by the web monitor. Owner choice: disable the web monitor `1038262` (the
      seat moves to the API, Vercel is the stable half) or buy a seat. Then set
      `2424495` to `/health/readiness` (checks MongoDB and Redis; 200 in 0.4 s
      on 2026-10-16), timeout 10 s, downtime threshold 3, and enable it.
- [x] Sentry: **error-spike issue alert**, created 2026-10-16 through the Sentry
      API as alert `1381517` ("Error spike: an issue seen more than 50 times in
      1 hour (production)"): every event, filtered on more than 50 events of the
      issue in 1 h, environment `production`, projects `node`,
      `javascript-nextjs` and `react-native`, email to the owner, at most once
      an hour per issue. Not yet seen firing.
- [x] Owner, Render: Account settings -> Notifications -> email on **deploy
      failed**. Owner-reported 2026-10-13 (not readable through the Render API).
- [x] 7 days with the cron monitor green except during deploys. - moved to
      docs/owner-checklist.md (2026-12-07)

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
4. **2026-10-16 - One error-spike alert across the three production projects.**
   A count of events per issue (more than 50 in 1 h) rather than a metric alert
   on the overall error rate: the issue-level rule names what broke, needs no
   metric quota, and catches a single regression flooding one endpoint, which is
   the failure seen so far. Mobile is included because a bad release shows up
   there first and Play has no faster signal.

## Open questions

None blocking.

## Closed (2026-12-06 audit)

Code in master. The Sentry uptime monitor on the API is an owner step. What is
left is in `open-work-2026-11-12.md` (owner steps and code items), not here.
