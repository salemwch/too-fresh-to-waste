# Moving production Redis to Render Key Value

**Status (2026-10-16):** cutover done by the owner. Verified from the boot of
`1259c75a` at 20:20 UTC: connected to `red-d9u41t3m8hqs73efitpg:6379`,
`Redis ready (TLS: false, Port: 6379)`, `maxmemory-policy is noeviction`, no
`NOAUTH`/`WRONGPASS`/`NOPERM`/unknown-command lines, Socket.IO adapter ready,
readiness 200 with Redis up. The 7-day clean-up below is due 2026-10-23. Before
it, production used Redis Cloud (free) through a `REDIS_URL`, not the `REDIS_*`
variables this page assumed, and that instance ran
`maxmemory-policy volatile-lru`: the API logged the eviction-policy error on
every boot (for example the 20:02 UTC boot of `1259c75a`). The owner replaced
that `REDIS_URL` with the Render one, so **the rollback is to restore the Redis
Cloud URL** (endpoint and password from the Redis Cloud console), not to delete
`REDIS_URL`.

**Why.** Render Key Value sits on Render's private network next to the API (same
region, Frankfurt, same environment), so the connection needs no public endpoint
and no credentials, and it is free.

**What the code already does** (on `master` once the change that adds this page
is deployed; check that first):

- One `REDIS_URL` configures every consumer: RedisService, Bull's six queues,
  the throttler, the Socket.IO adapter, cron locks, login-attempt limits,
  session revocation (inventory in
  `.claude/work/audit-remaining-2026-10-14.md`).
- A `REDIS_URL` is a complete connection spec: a URL with no password sends no
  `AUTH` at all, and a leftover `REDIS_PASSWORD` is ignored.
- At startup the API logs `Redis maxmemory-policy is …`, and logs an **error**
  if it is not `noeviction`.
- Free Key Value keeps no data across restarts. Deadlines live in MongoDB, and
  signed-out sessions are rebuilt into Redis from MongoDB whenever the
  connection becomes ready again, so a restart loses nothing that matters.

## Facts read from Render (2026-10-14)

| Item                    | Value                                                          |
| ----------------------- | -------------------------------------------------------------- |
| Key Value               | `foodwaste-redis-staging`, `red-d9u41t3m8hqs73efitpg`          |
| Plan / region / version | free / frankfurt / 8.1.4 (Valkey)                              |
| External access         | none (`ipAllowList: []`), so it can only be tested from Render |
| Maxmemory policy        | **`allkeys_lru`: must become `noeviction`**                    |
| Persistence             | off (free plans have none)                                     |
| API service             | `srv-d9o7sjrm8hqs73fn8fbg`, free, frankfurt, same environment  |

Render allows **one** free Key Value per workspace, so this instance is the one
to use. Nothing in the repository points at it today.

## Cutover (owner, about 20 minutes)

1. **Policy.** Dashboard → Key Value `foodwaste-redis-staging` → Info → set
   **Maxmemory Policy** to `noeviction`. Render documents the policy as a
   creation option; if the dashboard does not offer to change it, delete this
   instance (it holds nothing in use) and create `foodwaste-redis` (Free,
   Frankfurt, policy `noeviction`) in its place.
2. **URL.** On the instance, copy the **Internal** connection URL
   (`redis://red-…:6379`, no credentials).
3. **API env.** Service `toofreshtowaste` → Environment → **add** `REDIS_URL` =
   that URL. Leave `REDIS_HOST`, `REDIS_PASSWORD` and the other `REDIS_*` values
   in place: they are the rollback. Save; Render redeploys.
4. **Verify** within 10 minutes of the deploy going live:
   - Logs contain `Redis ready (TLS: false, Port: 6379)` and
     `Redis maxmemory-policy is noeviction`.
   - Logs contain none of `NOAUTH`, `WRONGPASS`, `NOPERM`, `ERR unknown command`
     (Bull calls `CLIENT SETNAME` when its workers start), or
     `Could not read the Redis maxmemory-policy`.
   - `https://api.toofreshtowaste.com/health/readiness` answers 200 with Redis
     up.
   - Sign in and out on the web; the merchant dashboard receives live order
     updates (Socket.IO adapter).
   - Sign-in rate limiting works: an 11th sign-in attempt from one IP within 15
     minutes answers 429 (the request throttler, whose counters live in Redis).
     The per-account attempt limit uses Redis too; its own 429 code is
     `LOGIN_TEMPORARILY_BLOCKED`.
   - Dashboard → the instance's Metrics: connections stay well under its limit.
     Each API process opens about 12; a deploy briefly runs two.

## Rollback

Set `REDIS_URL` on the API service back to the Redis Cloud URL
(`redis://default:<password>@<endpoint>:<port>`, from the Redis Cloud console)
and save; it redeploys onto Redis Cloud. Deleting `REDIS_URL` alone is a
rollback only if the `REDIS_*` variables hold a working Redis Cloud
configuration, which on 2026-10-16 was unverified. Queued Bull jobs on the new
instance are lost; notification sends retry from the queue, deadlines from
MongoDB sweeps.

## After 7 days without a rollback

1. Remove `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD`, `REDIS_USERNAME`,
   `REDIS_TLS` and `REDIS_TLS_PORT` from the API service. While they exist, a
   deleted `REDIS_URL` silently falls back to Redis Cloud.
2. Delete the Redis Cloud database.
3. Record the cutover in the drill log in `README.md`.
