# Redis module

The app's Redis connection, and the one place that turns the `REDIS_*`
environment into connection options for every Redis user: this module's client,
the Bull queues and the rate limiter (`app.module.ts` builds those from
`redis.config.ts`). Global: no module imports it.

Redis holds rate-limit counters, Bull job queues, Socket.IO pub/sub and caches.
Nothing in it is the only copy of a deadline: every delayed job has a MongoDB
sweep behind it (`.claude/rules/domain.md`, durable deadlines).

## Rules

- `RedisService` keeps one client for the process, connected lazily on first use
  and reconnected by the driver. `getClient()` waits for the connection;
  shutdown disconnects it (`RedisModule.onModuleDestroy`).
- `onReconnect(listener)` runs on every reconnection after the first connect,
  not the first one. A Redis without persistence comes back empty, so a store
  that keeps state there rebuilds it from this hook
  (`auth/services/session-revocation.service.ts`). A listener that throws is
  logged and does not stop the others.
- Once per connection the eviction policy is read from `INFO memory`
  (`eviction-policy.ts`; managed services allow `INFO` where they block
  `CONFIG GET`). Anything but `noeviction` is logged as an error: Bull's job
  keys would be evicted silently at the memory limit. The check never throws.
- `REDIS_URL` is a complete connection spec: its protocol decides TLS and its
  credentials are authoritative, so a URL without a password means none and
  `REDIS_PASSWORD` is not sent with it (a stale one makes Redis refuse AUTH).
  `REDIS_HOST` / `REDIS_PORT` / `REDIS_PASSWORD` are used only without a URL.

## Configuration

| Variable                          | Default                               |
| --------------------------------- | ------------------------------------- |
| `REDIS_URL`                       | none (then the host variables below)  |
| `REDIS_HOST` / `REDIS_PORT`       | `localhost` / `6379`                  |
| `REDIS_USERNAME`                  | `default`                             |
| `REDIS_PASSWORD`                  | empty                                 |
| `REDIS_TLS`, `REDIS_TLS_PORT`     | off (applies only without a URL), `0` |
| `REDIS_TLS_MIN_VERSION`           | `TLSv1.2`                             |
| `REDIS_TLS_REJECT_UNAUTHORIZED`   | `true`                                |
| `REDIS_TLS_CHECK_SERVER_IDENTITY` | `true`                                |
| `REDIS_CONNECT_TIMEOUT`           | `10000` ms                            |
| `REDIS_COMMAND_TIMEOUT`           | `5000` ms                             |
| `REDIS_MAX_RETRIES`               | `10`                                  |

## Tests

- `redis/redis.config.spec.ts`, `redis/bull-client-factory.spec.ts`
- `redis/__tests__/eviction-policy.spec.ts`
- `redis/__tests__/redis-reconnect.integration.spec.ts` (real Redis)
