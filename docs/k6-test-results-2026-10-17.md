# k6 results - 2026-10-17, at Render's limits

First run of the suite with the backend held to production's box, and the first
per-endpoint latency figures this repo has (the 2026-08-12 report recorded
correctness only, and `config/thresholds.js` has never been baselined).

## Setup

- Branch `chore/backend-drop-express4` (PR #143): cron slots, Mongo pool fixes,
  Express 5.
- Local stack:
  `docker compose -f docker-compose.yml -f docker-compose.loadtest.yml -f tests/k6/render-limits.compose.yml`
  (stub payments, raised throttles, **one worker, 512 MB**, CPU set per run).
- Fresh `seed:loadtest`: 200 consumers, 20 merchants, 10 drivers, 20
  establishments.
- Host: Windows 10, Docker Desktop (4 cores to the VM). MongoDB and Redis are
  local, so database round trips are near zero; production adds about 12 ms per
  query (Sentry p50). CPU is faithful, database latency is optimistic.

## Correctness at 0.15 CPU - PASS

`suites/concurrency.js`: 155 / 155 checks, 0 server errors. Last bag: exactly 1
of 50 racers bought it (the race took 16 s to resolve at this CPU). Duplicate
webhook: 20 acknowledged, 1 processed.

`verify:loadtest-invariants`: 19 / 19 pass (no overselling, no double
settlement, no double loyalty points, donations, or notifications, exactly one
active donation pool).

## Latency - `suites/gate.js`, p95 per endpoint

| Endpoint             | Gate (estimate) | 0.15 CPU (Render free) | 0.5 CPU (Starter) | No CPU limit |
| -------------------- | --------------- | ---------------------- | ----------------- | ------------ |
| auth_me              | 250 ms          | 1.99 s                 | 746 ms            | 344 ms       |
| favorites_ids        | 250 ms          | 2.24 s                 | 816 ms            | 346 ms       |
| notifications_unread | 250 ms          | 1.94 s                 | 750 ms            | 341 ms       |
| offers_list          | 600 ms          | 2.52 s                 | 1.26 s            | 533 ms       |
| offer_detail         | 250 ms          | 2.18 s                 | 863 ms            | 425 ms       |
| offers_urgent        | 400 ms          | 2.58 s                 | 708 ms            | 428 ms       |
| offers_nearby        | 3000 ms         | 2.64 s                 | 1.31 s            | 1.38 s       |
| auth_login           | 800 ms          | 2.62 s                 | 912 ms            | 793 ms       |
| order_create         | 1500 ms         | 4.50 s                 | 2.82 s            | 1.51 s       |
| merchant_orders      | 1200 ms         | 2.10 s                 | 756 ms            | 467 ms       |
| driver_available     | 700 ms          | 3.36 s                 | 954 ms            | 699 ms       |

| Run          | Throughput | Requests | Ran for                 |
| ------------ | ---------- | -------- | ----------------------- |
| 0.15 CPU     | 1.2 req/s  | 164      | 2m20 (aborted on order) |
| 0.5 CPU      | 5.4 req/s  | 300      | 0m56 (aborted on order) |
| No CPU limit | 47.5 req/s | 3,985    | 1m24 (aborted on order) |

Every run stopped on the `order_create` p95 abort. The gate offers ~62
concurrent users, about 47 req/s, which is far above today's production traffic
(about 1.5 requests a minute, Sentry 2026-10-17).

Boot to first healthy response: **62 s at 0.15 CPU**, 27 s at 0.5 CPU. Every
Render deploy or restart costs that.

## What it means

- **Correct under concurrency at any CPU.** The money and stock paths hold.
- **0.15 CPU saturates at about 1 request a second.** Past that, every request
  queues for the quota and p95 goes to 2-4.5 s. Today's traffic is ~40x below
  that, so production is fine now, but one busy moment (many app opens at once:
  each cold start makes several calls) would queue for seconds.
- **0.5 CPU gives ~4.6x the throughput and 2-3x lower p95** on the same code.
- **The code itself is not the limit at this scale**: with no CPU limit one
  worker serves ~47 req/s at sub-second p95 for reads.
- The gate's numbers are still estimates. Several endpoints miss them even with
  no CPU limit (simple reads at ~340 ms against 250 ms). Re-baseline per the
  README (measured p95 x 1.3) on the plan production will actually run.

## Defects the run found

| Defect                                                                                               | Status                                                    |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Search suggestions always empty: `$log` with one argument (needs `$ln`)                              | Fixed, real-replica-set spec                              |
| ...then behind it: fractional `$limit`, `$nearSphere` in an aggregation, `userId` string vs ObjectId | Fixed, same spec (5 of 7 cases fail on the old code)      |
| `WebSocketService.sendToUser` unguarded when no Socket.IO server (scripts)                           | Fixed, spec                                               |
| k6 merchant journey and smoke test called the removed `merchant-revenue-chart`                       | Fixed: now `merchant-sales-chart`, as the web dashboard   |
| A malformed id returns 500, not 400 (`GET /orders/:id` and ~159 id routes, no validation)            | **Open - owner decision** (see PR)                        |
| One order creation 400 "no longer available"                                                         | Not a defect: the gate sampled an offer the race sold out |

## Reproduce

```bash
docker compose -f docker-compose.yml -f docker-compose.loadtest.yml -f tests/k6/render-limits.compose.yml \
  up -d mongodb mongo-init redis backend          # K6_BACKEND_CPUS=0.5 or 0 to compare
# seed:loadtest per tests/k6/README.md, then:
k6 run tests/k6/suites/concurrency.js --env ENV=docker
pnpm --filter @foodwaste/backend verify:loadtest-invariants
k6 run tests/k6/suites/gate.js --env ENV=docker
```
