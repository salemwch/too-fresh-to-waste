---
status: in-review
scope: backend
gate: >-
  backend check:ts, check:lint, unit tests, test:db (real MongoDB and Redis), CI
  boot step; pnpm check:eslint-project-service; adversarial review
---

# A signed-out device loses API access at once

## Intent

Ending a session must end everything that authenticates the device, at once.
After !116 a sign-out cut refresh and sockets, but the device's access token
kept working over HTTP until it expired (15 minutes by default), and the
sessions list's "terminate" ended nothing at all. Also in this branch: the
pre-push lint failure that kept recurring on
`packages/shared/scripts/fetch-openapi-spec.mjs`.

## Constraints

- The account check in `JwtStrategy` (status + `tokenRevocationVersion`) stays
  the source of truth for every all-devices event; a session check is added, not
  substituted.
- No new paid infrastructure. Production has Redis (Redis Cloud, connected at
  every boot in the Render logs) and runs `WEB_CONCURRENCY=1`.
- One extra lookup per authenticated request at most, and not a sequential one
  (`.claude/rules/performance.md`).
- Sign-out and terminate must never fail because the revocation list is
  unavailable.

## Tasks & Acceptance

- [x] Ended sessions refuse their access tokens on the next request
      (`SessionRevocationService`, `JwtStrategy`). HTTP tests on real MongoDB
      and Redis: app and browser sign-out, every token of the session, refresh
      token reuse, pre-`sid` sign-out, Redis entry TTL, a second process, Redis
      down, refresh keeps the session. 12 mutants killed.
- [x] Sessions list and terminate use the refresh-token families. Reproduced
      first against real Redis and MongoDB with the real services: after
      terminate the family was live, its refresh token valid, its access token
      accepted. 10 HTTP tests, including cross-account isolation; 8 of 9 mutants
      killed, the ninth equivalent (Decision 5).
- [x] Pre-push lint: root cause found and fixed, guard in CI (Decision 6).
- [x] Adversarial review, round 1: edge cases and deletions reported (the claims
      and verification lenses were cut off by a rate limit). Every finding fixed
      or recorded below; 18 mutants for the fixes, all killed (Decisions 7-12).
- [ ] Adversarial review, round 2: claims and verification gap on the final
      code.
- [ ] CI green on the MR; merge only on the owner's go-ahead (a merge is a
      production deploy).
- [ ] After deploy: sign out on one device and confirm its next API call is 401
      `SESSION_EXPIRED` while another device keeps working.

## Decisions

1. **2026-10-13 - A deny-list of ended sessions, in Redis, for the access-token
   lifetime.** Alternatives: (a) look up the refresh family in MongoDB on every
   request: authoritative, but a second database query per request on the
   busiest path; (b) shorter access tokens: narrows the window, never closes it;
   (c) bump the account's revocation version on single-device sign-out: signs
   out every device, which is what !116 fixed. The list is the OWASP "token
   denylist" pattern, bounded by construction (an entry is useless once the
   tokens it guards have expired), and read in parallel with the account lookup
   `JwtStrategy` already makes.
2. **2026-10-13 - Fail open to the old behaviour, never closed.** When Redis is
   unavailable, entries are kept and read in process memory. With one worker
   that is complete; across several it is best effort until Redis returns, which
   is the pre-change behaviour, not a worse one. Failing closed would sign every
   user out whenever Redis blips.
3. **2026-10-13 - One lifetime parser.** The entry TTL must outlive the tokens,
   so it is computed with the function `TokenService` signs with
   (`parseTokenLifetimeSeconds`), plus 60 s of clock skew. The two existing
   copies of that parser now call it.
4. **2026-10-13 - The pre-`sid` sign-out bumps the revocation version.** It
   already revoked every refresh token; without the bump every device's access
   token kept working. It now calls `logoutAllDevices`, the path every other
   all-devices event uses.
5. **2026-10-13 - Sessions are refresh-token families, not Redis device
   records.** Alternatives: link each Redis record to its family (the records
   still expire after 15 minutes without "remember me", since `refreshSession`
   is never called, so most sessions would remain invisible and unterminable);
   remove the feature (drops a security control the merchant settings page
   offers). The family is what keeps a device signed in, so listing and ending
   families is exact. Ids stay opaque and the response shape is unchanged; no
   client change. `isTrusted` is no longer sent. The mutant that drops
   `isRevoked: false` from the list query survives because it is equivalent: the
   newest token per family wins and ended families are filtered, so the filter
   only saves reads.
6. **2026-10-13 - The recurring pre-push failure was typescript-eslint, not the
   ESLint cache.** typescript-eslint creates one project service per process
   from the first file parsed (typescript-eslint#10159, open). The `.mjs` block
   alone carried `allowDefaultProject`, so
   `eslint src/index.ts scripts/fetch-openapi-spec.mjs` failed every time and
   the reverse order passed; `--cache` replayed the failure. The scripts now
   have their own `tsconfig.json` (typescript-eslint's recommendation over
   `allowDefaultProject`), and `scripts/check-eslint-project-service.mjs` fails
   CI when one lint run would see two project-service configurations. Correction
   to the earlier hand-over: deleting the root `.eslintcache` was not the fix;
   the `eslint . --no-cache` run that preceded it deleted
   `packages/shared/.eslintcache`, which held the cached failure.

7. **2026-10-13 - Review round 1: Redis must never stall a request.** The edge
   lens found that node-redis keeps a reconnecting client open and queues
   commands, and `RedisService` sets no command timeout, so the check could hold
   every authenticated request for as long as Redis was unreachable. The service
   now uses a client only when `isReady`, and bounds the lookup at 250 ms and
   the record at 1 s; on either, the process's own copy answers.
8. **2026-10-13 - A refresh agrees with the list.** `endFamily` records a
   session even when its MongoDB write fails (Decision 1's intent: the user
   asked to end it). Refresh read only MongoDB, so it issued access tokens the
   strategy refused, a loop. `isFamilyEnded` now reads both, and the refresh
   that finds the list entry retries the write. Theft revocation
   (`revokeFamilyTokens`) also marks rotated tokens terminal, as `endFamily`
   does, so a refresh in flight cannot complete after it.
9. **2026-10-13 - The list applies refresh's own checks.** Paths that bump the
   version without revoking refresh tokens (`PATCH /users/me/password`, the
   Google link that ends a squatter's sessions) left dead families listed.
   Refresh tokens now store `tokenVersion`, and the list filters on it and on
   `lastTokenInvalidation`, the two rules `validateRefreshToken` applies.
   Rejected: revoking refresh tokens in every version-bumping path (several
   modules, and the list would still be wrong for tokens stored before). A
   record without `tokenVersion` is judged by the invalidation time alone.
10. **2026-10-13 - Correction to Decision 4.** Both lenses found that a
    pre-`sid` token of any age, even one a password change had revoked, reached
    the all-devices branch of the public `/auth/logout`, which now also bumps
    the version. It now acts only when the token's `ver` is the account's
    current version.
11. **2026-10-13 - One device parser for every sign-in path**
    (`deviceInfoFrom`). Google sign-in recorded no platform or browser, and
    AuthService's parser read Android phones as Linux and iPhones as macOS; the
    session service's parser, which the old list used, read Edge as Chrome.
    Moving the list to the refresh tokens would have regressed phone labels. The
    list also derives them from the stored user agent for older tokens and omits
    "unknown", so the web shows its translated label.
12. **2026-10-13 - Correction to Decision 2's "production runs one worker".**
    That is Render's choice for the current instance
    (`Setting WEB_CONCURRENCY=1 by default, based on available CPUs`, boot log),
    not configuration in the repository: `render.yaml` leaves it unset, and a
    larger instance would run more workers.

## Known, not changed here

- `SessionManagementService` still creates its Redis device records at sign-in
  (login history, the `session_id` cookie, the concurrent-session cap), and
  `logout`/`logoutAll` still destroy them. Nothing reads them for a decision or
  a response any more. The login response's `sessionId` is one of these records,
  not a refresh family, so `terminate-session` does not accept it; no client
  reads it. Removing the records is a separate cleanup.
- Root `scripts/*.mjs` are linted by no workspace (true before this change).
- With several API processes and Redis down, a signed-out token is refused only
  by the process that handled the sign-out, and process copies are not pushed to
  Redis when it returns (Decision 2).
- Sockets follow MongoDB (`findLiveSessionIds`): if a sign-out's database write
  fails, that session's sockets stay open until a later write succeeds (the
  refresh retry of Decision 8, or another sign-out).
- Lowering `JWT_EXPIRES_IN` takes full effect after one old lifetime: entries
  recorded right after the deploy expire on the new, shorter lifetime, while
  tokens signed before it live on the old one.
- A family live only through the 60 s rotation grace (its newest token rotated,
  the successor not yet stored) is terminable but not listed for that moment.

## Open questions

None blocking.
