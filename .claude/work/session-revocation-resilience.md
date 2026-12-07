---
status: done
scope: backend
gate: >-
  backend check:ts, check:lint, unit tests, test:db (real MongoDB and Redis),
  boot smoke; adversarial review
---

# Ended sessions hold across processes; device records removed

## Intent

Two follow-ups to `session-access-revocation.md` (merged as !117, live
2026-10-13 12:04 UTC), at the owner's request:

1. With more than one API process and Redis down, a signed-out device was
   refused only by the process that handled its sign-out. Every process must
   refuse it, during and after the outage.
2. The Redis device records `SessionManagementService` writes at sign-in are
   read by nothing since !117. Remove them without losing what they carried.

## Constraints

- MongoDB is the source of truth for ended sessions (refresh-token families
  revoked for a terminal reason). Redis is a cache in front of it.
- No extra MongoDB query per request while Redis is healthy
  (`.claude/rules/performance.md`); a fallback query only while it is not.
- Sign-out never fails because a store is unavailable.
- Login history is read by the GDPR export (`privacy-compliance.service.ts`) and
  the admin statistics (`lastLoginAt`): it must keep being written for every
  sign-in path.
- Response shapes stay compatible: login responses keep `sessionId` and
  `deviceInfo`.

## Tasks & Acceptance

- [x] Redis unavailable (not ready, error, timeout): the ended-session lookup
      asks MongoDB, so every process refuses an ended session. HTTP test with a
      second process whose Redis is down; a second process with Redis healthy
      proven not to query MongoDB.
- [x] A Redis write that failed is retried every 5 s until it lands or the entry
      expires (HTTP test: an entry recorded during the outage reaches Redis with
      its remaining lifetime).
- [x] Device records removed: no `createSession`/`destroySession` calls, no
      `session_id` cookie set (still cleared), the service, its dead twin in
      `users/services`, their three specs and the orphaned
      `session.interface.ts` deleted; `geoip-lite` (only they used it) and the
      dead `ip-address` override removed.
- [x] Login history: one entry per sign-in, every path, Google included.
- [x] Login responses: `sessionId` is the refresh family, `deviceInfo` from
      `deviceInfoFrom`.
- [x] Owner-run cleanup of the keys already in Redis
      (`pnpm maintenance:device-session-keys`, dry run by default).
- [x] Owner: run the cleanup dry run, then `:execute`, after this deploys. -
      moved to docs/owner-checklist.md (2026-12-07)
- [x] Gate, mutation checks (34 type-clean: 33 killed, 1 equivalent),
      adversarial review (four lenses; Decisions 7-11).

## Decisions

1. **2026-10-13 - Redis first, MongoDB as the authoritative fallback, retried
   writes.** Alternatives: fail closed (503 on every authenticated request while
   Redis is down, though MongoDB can answer); fail open (the gap being closed);
   broadcast between processes (needs the bus that is down, or IPC that only
   spans one machine). Sources consulted: the Redis-first, database-fallback
   pattern (github.com/rajat-wyrm/InternOps/issues/2125) and best-effort
   revocation writes (github.com/madfam-org/janua/pull/695).

2. **2026-10-13 - The device records go entirely.** Nothing read them since
   !117. Rejected: keeping them for login history (`updateLastLogin` already
   wrote it for every path but Google, and the two writers pushed at opposite
   ends of the capped array, so the cap trimmed the newest entries). The login
   response keeps `sessionId`, now the refresh family, so the id a client
   receives at sign-in is the one the sessions list shows and
   `terminate-session` accepts.
3. **2026-10-13 - Google sign-in records login history like the others**
   (`updateLastLogin`, in parallel with token generation, as the password
   sign-in does). It had only the device record's entry and never updated
   `lastLoginAt`, which the admin "active users" figure counts.
4. **2026-10-13 - The admin listener keeps its documented intent.** On suspend,
   block or delete it was meant to revoke all sessions but deleted device
   records, which ended nothing: reactivating an account brought every old
   session back, and its comment claimed refresh tokens lived in the user
   document. It now revokes the refresh tokens and bumps the revocation version.
   Behaviour change: a reactivated account signs in again.
5. **2026-10-13 - `geoip-lite` removed** (the records used it for a location
   guess), with the `ip-address` override that only it needed. Its in-memory
   database was part of the ~370 MB baseline in `ecosystem.config.js` and
   `render.yaml`; their comments now say so, and the limits stay until the
   baseline is re-measured.
6. **2026-10-13 - The keys already in Redis are removed by an owner-run
   script.** `user:sessions:*` sets were written without a TTL and would
   otherwise stay forever. Only unmistakable records are deleted (JSON naming
   its own id, a user and device details; or a set), values are never printed
   (IP addresses, user agents), and nothing is written without `--execute`. The
   script loads `.env` only when run as a command: its first version did it on
   import, and its spec then picked up a developer password.

7. **2026-10-13 - Review: Redis is rebuilt from MongoDB.** Both the edge and
   claims lenses found that the retry queue lives in one process: if that
   process restarts before Redis returns, or Redis loses its keys, a Redis miss
   was trusted and other processes accepted the ended session's token until it
   expired. Every process now writes back, from MongoDB, the sessions ended
   within the last entry lifetime (one query on the `revokedAt` index) plus its
   own entries, at startup and whenever it finds Redis ready after it was not.
   Rejected: asking MongoDB on every Redis miss (a query per request on the
   healthy path).
8. **2026-10-13 - A session ended twice keeps the longer lifetime.** A queued
   normal-length write could overwrite a longer entry written after a failed
   database write. Entries now keep the maximum, and a write that lands clears
   any queued write it covers. Also: no retry timer after shutdown, and Redis
   writes go in chunks of 500 so a backlog never trips the 1 s bound.
9. **2026-10-13 - The cleanup script deletes a `user:sessions:` set only if
   every member is a record id (UUID)**, and its dry-run gate moved into a
   function tested against Redis. "Only unmistakable records" was broader than
   the code before this.
10. **2026-10-13 - `loginHistory.location` is no longer written.** It was a
    geoip guess from the IP, written only by the removed records and read by
    nothing but the GDPR export. Retired deliberately as data minimisation
    rather than keeping geoip-lite for it; the owner may reverse this.
11. **2026-10-13 - Corrections to the commit messages.** `ab7ee361` says 5
    lockfile packages fewer: 6 (`@types/geoip-lite` too); 6 HTTP cases: 5 new
    `it` blocks plus an assertion in the Google case, and the listener cases
    call the handlers directly, not over HTTP; 11 real-Redis cases: 3 touched
    Redis, 8 tested a pure function. Decision 2's "the id a client receives at
    sign-in" holds for password, Google and MFA sign-in; verify-email and the
    forced password change return no `sessionId` (unchanged). The forced change
    issues a new session for a signed-in user and records no login history
    (unchanged; not treated as a sign-in). During a Redis outage a refresh makes
    two identical MongoDB queries (`isFamilyEnded` and the fallback), not one.

12. **2026-10-13 - The admin listener no longer hides failures.** Only "no
    account left" (a hard delete) is tolerated when bumping the version; any
    other failure propagates, so the RabbitMQ handlers return a Nack and the
    broker redelivers (Nest's event emitter logs it: `suppressErrors` defaults
    to true). It also handles `admin.user.status_changed` for PENDING, DELETED
    and ANONYMIZED, which have no dedicated event and left every session
    running. Kept as is: an activate consumed before its suspend still ends the
    sessions; ending them late is the safe direction.
13. **2026-10-13 - One access lifetime everywhere.** Google sign-in's
    `expiresIn`, the refresh response's `expiresIn` and the access cookie's
    Max-Age all said 900 s whatever `JWT_EXPIRES_IN` was. They now read
    `AuthService.accessTokenLifetimeSeconds()` / the shared parser.
14. **2026-10-13 - In-app TLS is opt-in.** Production tried to serve TLS itself
    on every boot and logged a security warning when no certificate was found;
    on Render TLS ends at the edge and the container must speak HTTP.
    `resolveHttpsOptions` serves TLS only with `ENABLE_HTTPS=true`, and then
    refuses to start without a readable certificate rather than downgrade. The
    startup log no longer claims HTTPS in production. CAPTCHA: no web or mobile
    client implements reCAPTCHA, so configuring the missing secret would lock
    users out after three failed sign-ins; the owner action is
    `CAPTCHA_ENABLED=false` (sign-in stays limited by the attempt counter).

## Known, not changed here

- `scripts/migrations/scope-refund-request-index.ts` loads `.env` on import, so
  its unit spec loads the developer `.env` into the test process (the pattern
  Decision 6 corrected in the new script).
- With Redis and MongoDB both down, only the process that ended a session knows;
  the account lookup fails on its own in that state.
- `revokeAllUserTokens` still returns 0 on a database error; the listener relies
  on the version bump, which now throws.
- reCAPTCHA is not implemented in the web or mobile client (owner decision
  whether to build it).
- Google and password sign-in run login history in parallel with token
  generation: if the history write fails, the sign-in fails but the stored
  refresh family stays (listed until it expires).
- The cleanup script's SCAN stops after 10,000 rounds (about 1M keys) and works
  on Redis database 0, as the app does.

## Open questions

None blocking. Merging needs GitLab CI to start jobs again (all jobs were
refused on 2026-10-13 from 11:50 UTC; see memory
`gitlab-ci-jobs-refused-quota`).

## Closed (2026-12-06 audit)

Code in master. The cleanup run (`pnpm maintenance:device-session-keys`, dry run
then `:execute`) is an owner step. What is left is in `open-work-2026-11-12.md`
(owner steps and code items), not here.
