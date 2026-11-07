# Common module

The shared backend infrastructure: the error catalog, global filter,
interceptors and middleware, guards, pipes, the event bus, Redis cache, the cron
lock, and the constants other modules agree on. `CommonModule` is **not**
`@Global`: a module that needs `CronLockService`, `CacheService`,
`EventBusService` and the rest imports it. It imports `ConfigModule`,
`ThrottlerModule` and `RedisModule` and exports the services listed under
Services. This file summarises by sub-area; the specs named in each row are the
proof.

## Routes

| Route             | Guard / role                                  | Handler               | Notes                                                                            |
| ----------------- | --------------------------------------------- | --------------------- | -------------------------------------------------------------------------------- |
| `POST csp-report` | `@Public()`, `ThrottlerGuard`, 100 per minute | `CspReportController` | 204; logs the violation (security log), malformed bodies are logged and accepted |
| `GET metrics`     | `JwtAuthGuard` + `RolesGuard`, `ADMIN`        | `MetricsController`   | Prometheus text format from `PrometheusMetricsService`                           |

## Errors (`errors/`)

- **Catalog** (`errors/catalog/en.ts`, `fr.ts`, `ar.ts`): the keys of `EN` are
  the error codes; `fr` and `ar` are typed `Record<ErrorCode, string>`, so a
  code without a translation does not compile. Placeholders are `{name}`.
- `appError(code, params?, extra?)` (`app-error.ts`) builds the exception body:
  English `message` for logs, plus `code`, `params` and client-safe extras.
- `toHttpException(error, fallbackCode)`: an `HttpException` passes through, any
  other failure becomes the fallback code as a 500; the raw message is never
  forwarded.
- `AllExceptionsFilter` (`filters/all-exceptions.filter.ts`, registered in
  `main.ts`): translates `code` into the requester's language
  (`i18n/request-locale.ts`, from `Accept-Language`), adds an error id and the
  correlation id, hides stacks in production, reports to Sentry. A malformed
  ObjectId that reaches MongoDB answers 400 `INVALID_ID`
  (`malformed-object-id.ts`).
- `createAppValidationPipe` (`validation-pipe.ts`): the global pipe; failures
  become coded field errors.
- Specs: `errors/__tests__/error-catalog.spec.ts`, `error-http.spec.ts`,
  `client-error.spec.ts`, `no-raw-error-messages.spec.ts`,
  `shared-error-codes.spec.ts` (every code the apps map exists in all three
  languages), `filters/all-exceptions.filter.spec.ts`.

## Guards, pipes, decorators

| Piece                              | File                               | What it does                                                                                                                                                                                                    |
| ---------------------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ProSubscriptionGuard`             | `guards/pro-subscription.guard.ts` | 403 `PRO_PLAN_REQUIRED` unless the establishment's `subscriptionTier` is `pro`; `@SkipProGuard()` opts a route out                                                                                              |
| `AppVersionGuard`                  | `guards/app-version.guard.ts`      | mobile requests (`X-Platform: mobile`) below `MIN_ANDROID_VERSION_CODE` (`X-App-Build`; none = a pre-2026-11-07 build = 0) answer 426 `APP_UPDATE_REQUIRED`; neither build header = 400; `X-App-OS: ios` exempt |
| `UserThrottlerGuard`               | `guards/user-throttler.guard.ts`   | rate limit keyed by signed-in user, falling back to the address                                                                                                                                                 |
| `QueryComplexityGuard`             | `guards/query-complexity.guard.ts` | bounds `$or`/`$and` nesting, `$in` size and pipeline size                                                                                                                                                       |
| `@ObjectIdParam`, `@ObjectIdQuery` | `pipes/object-id.pipe.ts`          | 400 `INVALID_ID` for anything that is not 24 hex characters (not Mongoose's laxer check); `optional` lets a missing query pass                                                                                  |
| Parameter validation pipes         | `pipes/validation-pipes.ts`        | the only allowed `@Body()` / `@Query()` pipes, so the global whitelist is never dropped (Semgrep rule)                                                                                                          |
| Decorators                         | `decorators/`                      | `@Public`, `@Roles`, `@GetUser`, `@CurrentUser`, `@Sanitize`, `@CheckOwnership`, `@SkipProGuard`                                                                                                                |

Specs: `guards/query-complexity.guard.spec.ts`,
`guards/user-throttler.guard.spec.ts`, `pipes/__tests__/object-id-http.spec.ts`,
`decorators/*.spec.ts`.

## Middleware and interceptors

- Registered in `app.module.ts` for every route: `ClientIpMiddleware` (the
  visitor's address behind the Vercel proxy, checked with a constant-time
  compare of `TRUSTED_PROXY_SECRET`), `CorrelationIdMiddleware`,
  `GlobalSanitizationMiddleware`.
- `GlobalSanitizationMiddleware` strips markup from every input. The exception
  is `PLAIN_TEXT_BODY_FIELDS` (today the careers `letter`): kept as typed, so
  every consumer must escape it on output.
- Registered in `main.ts`: `TransformInterceptor` (the response envelope),
  `RequestLoggingInterceptor`, `MetricsInterceptor`.
- `middleware/query-performance.middleware.ts` (slow Mongoose operation
  tracking, `SLOW_QUERY_THRESHOLD_MS`, `ENABLE_QUERY_MONITORING`) has no
  importer outside `common/`; `security.middleware.ts` and
  `sanitization.middleware.ts` likewise (a grep of `src/` found none).
- Specs: `middleware/__tests__/client-ip.middleware.spec.ts`,
  `global-sanitization.middleware.spec.ts`,
  `interceptors/__tests__/api-response-examples.spec.ts`.

## Services

| Service                  | File                                                                                       | What it does                                                                                                                                                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CronLockService`        | `services/cron-lock.service.ts`                                                            | `runExclusive(name, ttlMs, task)`: `SET NX PX` with a per-attempt token, released by a Lua compare-and-delete; **fails closed** (skips the run) when Redis is down; skips when `PROCESS_ROLE` does not run scheduled work |
| `CacheService`           | `services/cache.service.ts`                                                                | Redis cache-aside, fail-silent, SCAN-based prefix delete; `acquireOnce` is the atomic once-per-window check across PM2 workers and fails open                                                                             |
| `EventBusService`        | `services/event-bus/`                                                                      | publishes an event in process on EventEmitter2, where `@OnEvent` listeners receive it (the RabbitMQ transport was removed 2026-10-26)                                                                                     |
| `SentryService`          | `services/sentry.service.ts`                                                               | error tracking; `constants/sensitive-env-keys.ts` redacts secret-looking environment variables from reports                                                                                                               |
| `FirebaseAdminService`   | `services/firebase-admin.service.ts`                                                       | FCM client from a service account file or JSON                                                                                                                                                                            |
| `SupabaseStorageService` | `services/supabase-storage.service.ts`                                                     | uploads; `verifyPrivateBucket` checks the private bucket at startup                                                                                                                                                       |
| `PhoneNumberService`     | `services/phone-number.service.ts`                                                         | phone validation and normalisation                                                                                                                                                                                        |
| Logging and metrics      | `services/logger.service.ts`, `winston-logger.service.ts`, `prometheus-metrics.service.ts` | structured logs, Prometheus counters                                                                                                                                                                                      |

Specs: `services/__tests__/cron-lock.service.spec.ts`,
`cron-lock-coverage.spec.ts`, `cron-lock-process-role.spec.ts`,
`cache.service.acquire-once.spec.ts`, `deadline-sweep-tasks.spec.ts`,
`sentry-fingerprint.spec.ts`, `supabase-private-bucket.spec.ts`.

## Constants and events

- `constants/cron-schedule.constant.ts`: every cron that runs hourly or faster
  has its own slot (never second 0), so jobs do not burst together on a 0.15 CPU
  quota (`.claude/work/backend-cpu-bursts.md`). `cron-schedule.spec.ts` fails on
  two jobs within 5 seconds or an unlisted frequent `@Cron`.
- `constants/cron-lock.constant.ts`: `CronLockName` (`<module>.<job>`) and
  `CronLockTtl` (`QUICK` 2 min, `STANDARD` 5 min, `HEAVY` 15 min, `PAYOUT` 30
  min). The TTL must exceed the job's worst-case runtime.
- `constants/queue-concurrency.constant.ts`: per-queue Bull concurrency from
  `QUEUE_CONCURRENCY_*` variables (notifications 20, pickup reminders 10, search
  indexing 1, donations 5, delivery timeouts 5).
- `constants/document-limits.constant.ts`: caps for embedded arrays on `User`
  (`$push` with `$slice`); `constants/lockout-policy.constant.ts`: 10 failed
  logins, progressive 5, 15 and 30 minute lockouts;
  `constants/dispatch.constant.ts`: default driver dispatch radius.
- `events/`: typed event classes (user, admin user, establishment, order,
  favorite, system) used with `EventBusService`.
- Specs: `constants/__tests__/cron-schedule.spec.ts`,
  `queue-concurrency.spec.ts`, `sensitive-env-keys.spec.ts`,
  `events/__tests__/order-completed-event.spec.ts`.

## Utilities

`utils/`: `timezone.util.ts` (Tunis calendar days), `sanitization.util.ts`,
`regex-security.util.ts` (escaped, bounded word search),
`soft-delete-aggregate.util.ts`, `geo.util.ts`, `crypto.util.ts`,
`cookie-security.util.ts`, `mask-email.ts`, `redis-scan.util.ts`,
`release-identity.ts`, `swagger-exposure.ts`. Specs sit beside them and in
`utils/__tests__/`; `utils/search-registration.spec.ts` and
`dto/__tests__/api-property-types.spec.ts` guard two registration chains.

## Configuration

Names only (read here, defaults live with each reader):

- `NODE_ENV`, `PROCESS_ROLE`, `MIN_ANDROID_VERSION_CODE` (default `0`)
- `SENTRY_DSN`, `SENTRY_TRACES_SAMPLE_RATE`, `SENTRY_PROFILES_SAMPLE_RATE`
- `LOG_LEVEL`, `LOGS_DIR`, `PERF_LOGGING`, `SLOW_QUERY_THRESHOLD_MS`,
  `ENABLE_QUERY_MONITORING`
- `TRUSTED_PROXY_SECRET`
- `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_STORAGE_BUCKET`,
  `SUPABASE_PRIVATE_BUCKET`, `SUPABASE_MAX_FILE_SIZE_MB`
- `FIREBASE_SERVICE_ACCOUNT_PATH`, `FIREBASE_SERVICE_ACCOUNT`
- `JWT_EXPIRES_IN`, `JWT_REFRESH_EXPIRES_IN` (cookie lifetimes,
  `cookie-security.util.ts`)
- `QUEUE_CONCURRENCY_NOTIFICATIONS`, `QUEUE_CONCURRENCY_PICKUP_REMINDERS`,
  `QUEUE_CONCURRENCY_SEARCH_INDEXING`, `QUEUE_CONCURRENCY_DONATIONS`,
  `QUEUE_CONCURRENCY_DELIVERY_TIMEOUTS`
