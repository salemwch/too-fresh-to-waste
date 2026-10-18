---
status: done
scope: backend
gate: none (decision record; no code change)
---

## Intent

Decide whether to move the backend's HTTP layer from Express to Fastify
(`@nestjs/platform-fastify`), on evidence rather than benchmarks. The owner
asked on 2026-10-17 how to switch and how long it would take; the estimate was
6-9 working days over about two weeks, with measuring first as stage 0.

## Constraints

- Today: NestJS 11 on `@nestjs/platform-express` 11.2.7, running Express 5.2.1
  (`NestFactory.create` with no adapter, `src/main.ts`).
- Express-specific surface found: 36 files typed with Express `Request` /
  `Response`; 7 `NestMiddleware`s that would receive raw Node `req`/`res` under
  Fastify; 11 `@Res()` handlers; `FileInterceptor` (multer, Express only) in 4
  controllers; `helmet`, `cookie-parser` (signed cookies, auth), `compression`,
  `express-rate-limit`; `trust proxy` set on the Express instance, which decides
  `req.ip` for the login attempt limit; the root `/` health handler; Swagger. 7
  test suites boot the HTTP app.
- Source: https://docs.nestjs.com/techniques/performance

## Tasks & Acceptance

- [x] Stage 0: measure where request time goes in production. Sentry `node`
      project, `environment:production`, last 14 days, 10% trace sampling
      (`main.ts` `tracesSampleRate: 0.1` in production).

## Evidence (Sentry, 14 days to 2026-10-17)

| Span op            | Sampled count | avg    | p95    |
| ------------------ | ------------- | ------ | ------ |
| `http.server`      | 3,030         | 239 ms | 600 ms |
| `db` (MongoDB)     | 63,540        | 157 ms | 443 ms |
| `db.redis`         | 144,340       | 36 ms  | 194 ms |
| `db.redis.connect` | 1,420         | 1.35 s | 3.10 s |

The framework ceiling: `GET /api/v1/config/app-version` touches no database and
crosses the whole stack (middlewares, guards, interceptors, sanitisation) in
**2.3 ms avg, 4.5 ms p95**. That is the most Express can cost per request, and
Fastify would save only part of it.

The time is in data access: `POST /auth/refresh` p95 1.96 s,
`GET /offers/pickup-today` p95 1.64 s, `GET /community-goal/stats` p95 1.70 s.
Traffic is about 30,000 requests in 14 days (3,030 sampled at 10%), roughly 1.5
a minute: nowhere near the CPU saturation where Fastify's throughput advantage
shows.

## Decisions

- 2026-10-17: **stay on Express 5.** Fastify would cost 6-9 days and put the
  auth cookies, uploads and `trust proxy` at risk, to save at most ~2 ms of a
  request whose time is 140 ms-2 s of MongoDB and Redis. Rejected: a staged
  migration behind a switch (sound, but nothing to gain at this load); a one-PR
  migration (cookie or proxy mistakes pass every type-check).
- Same day: the manifest was corrected to declare Express 5 (`^5.2.1`), the
  version that runs; see `.claude/rules/dependencies.md` 2026-10-17.

## Revisit when

- Production CPU is the limit: workers near 100% CPU while MongoDB and Redis
  latency stay normal, or
- a no-database endpoint (`/config/app-version`) rises above ~20 ms p95, or
- sustained load reaches hundreds of requests per second per instance.

- `@nestjs/platform-node` (announced by NestJS on 2026-10-17 for "the next minor
  release", built on `node:http`; not on npm yet) is released and supports what
  we use (signed cookies, multipart uploads, helmet, Passport). It needs Nest 12
  first; we are on 11.

Then start at stage 1 of the plan (make middlewares and helpers
framework-neutral), with k6 `gate` and `concurrency` run against both adapters.

## Open questions (non-blocking, not investigated here)

- `db.redis.connect`: 1,420 sampled reconnects averaging 1.35 s. Redis
  connections are being re-established often; worth its own look (ties in with
  the pending Redis `noeviction` move).
- MongoDB averages 157 ms per query span. Possibly network distance between the
  Render region and the database; unverified.
