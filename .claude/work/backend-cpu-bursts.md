---
status: done
scope: backend
gate:
  pnpm --filter @foodwaste/backend check:ts && pnpm --filter @foodwaste/backend
  test:unit && the real-MongoDB specs named below
---

## Intent

The slow production endpoints (`POST /auth/refresh`, `GET /offers/pickup-today`,
`GET /community-goal/stats`, p95 1.6-2.0 s) are not slow queries. The API runs
on Render's free plan with a 0.15 CPU quota (15 ms of CPU per 100 ms period),
and when a burst of background work lands with a request, the process is frozen
until the next period. Cut the background bursts and the background waste so
requests stop queueing behind them; the CPU ceiling itself is a plan decision
for the owner.

## Evidence (2026-10-17)

- Same lookups are usually fast: `User.findOne` p50 16 ms, max 1.6 s;
  `RefreshToken.findOne` p50 12 ms, p95 1.0 s (Sentry, 14 days).
- Slow durations sit on 100 ms steps: of ~40 DB spans over 1 s, most are within
  ~8 ms of a multiple of 100 ms (1295, 1297, 1799, 2098, 2101, 2199, 2299, 2397,
  2400, 2500, 2600, 2693, 2815...); ordinary ones cluster at 96-101 ms. That is
  the CFS period.
- Nearly all >1 s DB spans are cron jobs, at round times (:00, :05, :15...).
- Render: `cpu_limit` 0.15; usage ~0.013 average, minute max <= 0.023, so the
  stalls are sub-second bursts, invisible in averages.
- Reproduced: Node in Docker `--cpus=0.15`: 10 ms of CPU -> ~96 ms wall, 50 ms
  -> 305-390 ms, 100 ms -> 610-695 ms. At `--cpus=0.5`: 50 ms -> 100 ms, 100 ms
  -> 200 ms.
- Redis reconnects (1.1-1.9 s each, 100-250/day sampled) stopped at the
  2026-10-16 20:20 UTC cutover to Render Key Value; the only ones since are
  deploy restarts. Already resolved, no change.

## Constraints

- Deadlines live in MongoDB; sweeps only make them punctual (CLAUDE.md), so
  moving a sweep by seconds or minutes changes no outcome.
- `CronLockService.runExclusive` stays around every job.
- One PM2 worker on this plan (`resolveClusterInstances`: < 2 CPUs -> 1).

## Tasks & Acceptance

- [x] T1. `DatabaseMetricsScheduler` reads `topology.s.pool`, which driver 6
      does not have (pools are per server), so every 30 s it runs
      `serverStatus()` and reports the server's connections, not ours. Count our
      pool from the driver's public CMAP events instead; no command sent. Proven
      on a real replica set: the gauges match the pool, and command monitoring
      sees no `serverStatus`.
- [x] T2. Frequent cron jobs all fire at second 0 (six every 5 minutes, one
      every minute, one every 2, one every 10, three hourly). Give each its own
      second/minute from one schedule table. Proven: over 24 h no two frequent
      schedules fire in the same second; every frequent `@Cron` uses the table.
- [x] T3. Pool churn: `minPoolSize` 10 with `maxIdleTimeMS` 60 s closes and
      reopens ~10 TLS + auth connections a minute at this traffic (driver
      `ensureMinPoolSize` prunes idle ones and refills). Lower the defaults.
      Proven on a real replica set: connection creations over a quiet window.
- [x] Gate (2026-10-17): `check:ts`; lint 0 errors; unit 207 suites / 3,383
      tests; `test:db` on a replica set with Redis 47 suites / 1,088 tests;
      `check:lockfile`.
- [x] Owner: decide the Render plan (Starter: 0.5 CPU, no spin-down). - moved to
      docs/owner-checklist.md (2026-12-07)
- [x] Measure with k6 at Render's limits (2026-10-17,
      `docs/k6-test-results-2026-10-17.md`): concurrency 155/155 checks and
      19/19 invariants at 0.15 CPU; gate throughput 1.2 req/s at 0.15 CPU, 5.4
      at 0.5, 47.5 with no limit (one worker). Boot 62 s at 0.15 CPU, 27 s at
      0.5. The run also found four bugs in search suggestions and an unguarded
      `sendToUser` (fixed), and malformed ids answering 500 (open).

## Decisions

- 2026-10-17: fix the bursts, not the queries. Rejected: query/index tuning on
  the three endpoints (their p50 is 12-16 ms; the tail is CPU wait);
  Fastify/platform-node (see backend-http-framework-decision.md).

- 2026-10-17, T1: the pool health check had the same `topology.s.pool` read, so
  its saturation check never ran; both now read MongoPoolStats. Review found
  that a retried first connect creates a new client, so `attach` follows the
  latest client instead of ignoring later calls.
- 2026-10-17, T2: payment reconciliation stays on second 0 and moves by minute
  only (`3-59/5`), because the same value is its Sentry monitor crontab, which
  has no seconds field.
- 2026-10-17, T3, measured: the churn is real (old shape reopened 15+
  connections in a scaled 1.9 s idle window, new shape only its 2), but each
  reconnect is a few ms of CPU, so its share of the latency is small next to the
  cron bursts. Kept as cleanup, not claimed as the fix.
- 2026-10-17, T1 correction: the first version counted `connectionCreated`,
  which drifts upward for good. Driver 6.20 emits it when a connection starts
  opening, and destroys a still-opening connection without `connectionClosed`
  when its pool is closed or cleared (`ConnectionPool.createConnection`,
  `close`). Found by looping the real-replica-set spec until it failed (~1
  in 15) and reading that run's output; an earlier guess (longer `$where` sleep)
  was wrong and reverted. Now tracked by connection id from `connectionReady` to
  `connectionClosed`; `mongo-pool-stats.spec.ts` replays the exact sequence, and
  the integration spec passed 30 runs in a row after the fix.
- 2026-10-17: the Mongoose options moved to `database/mongoose-options.ts` so
  the wiring (pool options + pool count attach) has a test; nothing boots
  AppModule in tests.

## Open questions

- Non-blocking: whether Render's dashboard sets any `MONGO_*` pool variable,
  which would override the T3 defaults. Owner to check.
- Non-blocking: whether Render sets `AUTO_FEATURE_CRON_SCHEDULE`; it still
  overrides the table, and a five-field value puts that job back on second 0.
- Non-blocking: Sentry profiling at 10% in production costs CPU on a 0.15 CPU
  box; keep or lower is an observability call for the owner.

## Closed (2026-12-06 audit)

T1-T3 in master. The Render plan choice is the owner's (hosting budget,
2026-12). What is left is in `open-work-2026-11-12.md` (owner steps and code
items), not here.
