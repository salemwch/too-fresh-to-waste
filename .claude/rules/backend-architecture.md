---
paths:
  - 'apps/food-waste-backend/**'
  - 'tests/k6/**'
  - 'docker-compose*.yml'
  - 'ecosystem.config.js'
---

# Backend Architecture & Data Rules

Moved from CLAUDE.md (2026-10-25) so it loads only for backend work.

## Backend — `apps/food-waste-backend/src/`

**Bootstrap** (`main.ts`): Sentry → HTTPS → Filters → Interceptors → URI
versioning (`/api/v1/...`) → Helmet CSP → CORS → ValidationPipe → Swagger
(`/api/v1/api-docs`) → Redis IO adapter → graceful shutdown.

**Module map**: Auth, Users, Establishments, Offers, Orders, Payment, Reviews,
Notifications, Geolocation, Favorites, Donations, Loyalty, Inventory, Analytics,
Moderation, Admin, Drivers, WebSocket, Search, Archive, Health.

**Global middleware**: `CorrelationIdMiddleware` (request tracing) +
`GlobalSanitizationMiddleware` (XSS prevention).

**MongoDB**: maxPoolSize=100, minPoolSize=2, maxIdleTimeMS=300 s
(`database/mongo-pool-options.ts`), zstd compression, write concern
`w:'majority'`, journaling in production. Pool gauges and the pool health check
count from the driver's pool events (`database/mongo-pool-stats.ts`); driver 6
has no `topology.s.pool`.

**Cron jobs that run hourly or more often take a slot in
`common/constants/cron-schedule.constant.ts`**, never second 0. On Render's 0.15
CPU quota, jobs starting together froze the process for 1-3 s
(`.claude/work/backend-cpu-bursts.md`); `cron-schedule.spec.ts` enforces it.

**Route and query ids use `@ObjectIdParam` / `@ObjectIdQuery`**
(`common/pipes/object-id.pipe.ts`): a malformed id answers 400 `INVALID_ID` in
the caller's language, never 500. An id that is not an ObjectId (uuid, Google
place id) carries `// nosemgrep: wfa-route-id-must-be-validated -- why`. The
global filter turns any malformed id that still reaches MongoDB into the
same 400. Semgrep fails CI on a plain `@Param('…Id')`.

**`FEATURE_ONLINE_PAYMENT` is enforced by the server, not only the apps**
(`app-config/feature-flags.ts`): while it is not `"true"`, an online order or a
payment retry is refused (`ONLINE_PAYMENT_UNAVAILABLE`) before stock is
reserved. Payments already in flight still settle (webhook, reconciliation,
expiry), so those crons stay on. Load tests and `seed:loadtest` set it.

**Redis**: Rate limiting (ThrottlerModule) + Bull job queues + Socket.IO
pub/sub.

**Response envelope** (all endpoints):

```typescript
{ status: number; message: string; data: T; meta?: { page, limit, total, totalPages, hasNext, hasPrev }; timestamp: string; }
```

`status` is a **number** (e.g. 200), not `'success'`/`'error'`.

**Login nests its tokens.** `POST /auth/login` returns
`data: { success, user, tokens: { accessToken, refreshToken } }` — tokens are
under `data.tokens`, not `data`, and the id field is `user.userId`, not
`user._id`.

Mobile uses `unwrapBackendResponse()`. Web accesses `response.data.data`
directly.

## Local MongoDB is a single-node replica set

Required for `session.withTransaction()`. `docker-compose.yml` runs
`mongod --replSet rs0` with keyfile auth. `mongo-init` initiates the set and
waits for PRIMARY. `DATABASE_URL` needs `replicaSet=rs0&directConnection=true`.

## PM2 cluster mode — startup code races with itself

PM2 forks one worker per core. Anything in constructors/`onModuleInit` runs
concurrently across workers, and so do two requests that make the same write.
Use unique indexes + treat E11000 as the losing writer's normal path (see
`uniq_active_pool_per_goal` on `DonationPoolSchema`: it settles two writes that
both open the same goal's next pool, one of which then uses the pool the other
opened).

## Native addons in Docker

`pnpm -r rebuild` (not `npm rebuild` or `pnpm rebuild` without `-r`) is required
to walk all workspace projects. The Dockerfile asserts `.node` files exist after
rebuild.

## Load and concurrency testing

`tests/k6/`: `journeys/` (load) vs `smoke/` (functional) — never merge them.

```bash
ALLOW_LOADTEST_SEED=true PAYMENT_PROVIDER=stub \
  pnpm --filter @foodwaste/backend seed:loadtest
k6 run tests/k6/suites/gate.js --env ENV=docker
k6 run tests/k6/suites/concurrency.js --env ENV=docker
pnpm --filter @foodwaste/backend verify:loadtest-invariants
```

- `PAYMENT_PROVIDER=stub` required for checkout tests.
- `THROTTLE_LIMIT` raised in load-test environments only.

## Database Indexes — schemas are the only source of truth

`autoIndex` is off in production. Declare indexes on schemas; the release step
(below) creates the missing ones on every deploy. Changing or dropping an index
needs a migration: the release step only adds. `verify:indexes:strict` is the
audit. Never mix `sparse` with `partialFilterExpression`. Scope TTLs with
`partialFilterExpression` when collections hold multiple record kinds.

## Migrations — the release step between a code change and the database

The image runs `node dist/database/migrate.js` before PM2 starts the app
(Dockerfile CMD; Render's free plan has no pre-deploy hook). In one process,
under a MongoDB lock (`schema_migrations_lock`) so two instances never migrate
together, it:

1. Runs pending data migrations from `src/database/migrations/` in registry
   order, recording each in `schema_migrations` once it succeeds.
2. Creates missing schema indexes on collections up to
   `MIGRATE_AUTO_INDEX_MAX_DOCS` (100,000). Above that it **fails the deploy**
   and says to run `db:migrate --allow-large-index-builds` at a quiet hour.
   Indexes whose options drift are reported, never changed.
3. Exits non-zero on any failure, so **the new version never starts against a
   database it does not match**; Render keeps the old one serving.

```bash
pnpm --filter @foodwaste/backend db:migrate:status   # read-only: what would run
pnpm --filter @foodwaste/backend db:migrate          # apply by hand
```

Writing a migration — a file `YYYYMMDD-NN-name.ts` exporting a `Migration`,
appended to `migrations/index.ts` (the registry test fails otherwise):

- **Idempotent**: a failure part way runs it again from the start.
- **Expand/contract**: the old version keeps serving during the deploy and on a
  rollback, so it must work against the migrated database. Add first; remove or
  rename in a later release, once no running code reads the old shape.
- **Forward-only**: never edit an applied migration; undo with a new one.
- **Batched** on large collections; a unique index goes after the migration that
  removes its duplicates (data runs before indexes for that reason).
- **Prove it** in `database/__tests__` against a real replica set, and run
  `db:migrate:status` against production before merging anything heavy.

**Release steps** (`src/database/release-steps/`, listed in its `index.ts`) run
after the migrations, under the same lock, on **every** deploy, and are never
recorded. Use one for work that must converge rather than run once: it is
idempotent, batched and compare-and-set, converts nothing while its feature is
off (guards still run), and a throw fails the release like a failed migration.
The first is `mfa-secrets-at-rest` (two-step secrets sealed while
`MFA_SECRETS_AT_REST` is on, from the deploy after the first one of that code;
it refuses to start when a stored value names a key id that is not configured,
whatever the setting). The runner renews its lock while steps run. A change
whose new stored form the version before cannot read uses a reader marker
(`database/release-markers.ts`): the app records its boot, the next release arms
it, and only then is the new form written. Proven by
`database/__tests__/migration-runner.integration.spec.ts` and each step's own
spec.

The scripts in `scripts/migrations/` predate this and were run by hand.

## `required: true` does nothing for existing documents

`required` is a write validator only. Give props a `default` so Mongoose
hydrates missing paths on read. Backfill with a migration for stored documents.

```bash
pnpm --filter @foodwaste/backend audit:missing-required
```

## Embedded arrays — cap or move them

1. **Cap**: `$push` with `$slice` atomically (constants in
   `document-limits.constant.ts`)
2. **Move**: own collection with TTL for append-only/audit data

When extracting: grep for `$push` too; write audit after parent save; batch
reads with `$in` + `Map` (no N+1).

## Never put the viewer's id in a cache key

Cache the shared aggregation result keyed by `(page, limit)`. Compute per-viewer
fields (`isFavorite`, `distance`) per request. See `CachedOfferPage` and
`personalizeOfferPage`. Personalisation must not mutate the cached page.

## Backend process model

PM2 cluster mode (`ecosystem.config.js`, started by `pm2-runtime`).
`PROCESS_ROLE` (`api | worker | all`, default `all`) gates cron jobs via
`CronLockService.runExclusive`. `container-resources.ts` detects cgroup limits.

```
total Mongo sockets = MONGO_MAX_POOL_SIZE × WEB_CONCURRENCY × replicas
```

`os.cpus()` lies in containers — never use PM2 `instances: 'max'`.
`--max-old-space-size` must fit `container memory / worker count`.

# TypeScript Gotchas

## Mongoose `@Prop()` with union types

`reflect-metadata` emits `Object` for unions. Always add explicit `type:`:

```typescript
@Prop({ type: Date })
expiresAt?: Date | undefined;
```

The same applies to `@ApiProperty` / `@ApiPropertyOptional`: without `type:`, a
union is documented as a bare object and `pnpm generate` turns it into
`Record<string, never>`. Use `type: Boolean` / `() => SomeDto` / `[String]`, or
`type: 'object', additionalProperties: true` for a free-form map.
`common/dto/__tests__/api-property-types.spec.ts` fails on any that is missing.
