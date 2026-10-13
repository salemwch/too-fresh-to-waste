---
status: in-progress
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
- [ ] Owner: run the cleanup dry run, then `:execute`, after this deploys.
- [ ] Gate, mutation checks, adversarial review.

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

## Known, not changed here

- `GoogleAuthService` reports `expiresIn: 900` whatever `JWT_EXPIRES_IN` is.
- `scripts/migrations/scope-refund-request-index.ts` loads `.env` on import, so
  its unit spec loads the developer `.env` into the test process (the pattern
  Decision 6 corrected in the new script).
- With Redis and MongoDB both down, only the process that ended a session knows;
  the account lookup fails on its own in that state.

## Open questions

None blocking. Merging needs GitLab CI to start jobs again (all jobs were
refused on 2026-10-13 from 11:50 UTC; see memory
`gitlab-ci-jobs-refused-quota`).
