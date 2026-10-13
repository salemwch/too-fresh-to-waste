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
- [ ] Adversarial review, four lenses.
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

## Known, not changed here

- `SessionManagementService` still creates its Redis device records at sign-in
  (login history, the `session_id` cookie, the concurrent-session cap). They no
  longer drive the sessions list; whether to keep them is a separate cleanup.
- Root `scripts/*.mjs` are linted by no workspace (true before this change).
- With several API processes and Redis down, a signed-out token is refused only
  by the process that handled the sign-out (Decision 2).

## Open questions

None blocking.
