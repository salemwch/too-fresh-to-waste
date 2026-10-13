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

- [ ] Redis unavailable (not ready, error, timeout): the ended-session lookup
      asks MongoDB, so every process refuses an ended session. HTTP test with a
      second process whose Redis is down.
- [ ] A Redis write that failed is retried until it succeeds or the entry
      expires, so after the outage every process sees it through Redis.
- [ ] Device records removed: no `createSession`/`destroySession` calls, no
      `session_id` cookie set (still cleared, to remove old ones), the service
      and its dead twin in `users/services` deleted.
- [ ] Login history: one entry per sign-in, every path, Google included (it had
      none but the device service's).
- [ ] Login responses: `sessionId` is the refresh family (the id the sessions
      list and terminate use), `deviceInfo` from `deviceInfoFrom`.
- [ ] Gate, mutation checks, adversarial review.

## Decisions

1. **2026-10-13 - Redis first, MongoDB as the authoritative fallback, retried
   writes.** Alternatives: fail closed (503 on every authenticated request while
   Redis is down, though MongoDB can answer); fail open (the gap being closed);
   broadcast between processes (needs the bus that is down, or IPC that only
   spans one machine). Sources consulted: the Redis-first, database-fallback
   pattern (github.com/rajat-wyrm/InternOps/issues/2125) and best-effort
   revocation writes (github.com/madfam-org/janua/pull/695).

## Open questions

None blocking. Merging needs GitLab CI to start jobs again (all jobs were
refused on 2026-10-13 from 11:50 UTC; see memory
`gitlab-ci-jobs-refused-quota`).
