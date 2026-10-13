---
status: in-progress
scope: cross-app
gate: >-
  backend check:ts, unit tests, test:db (real MongoDB), CI boot step; web
  type-check and tests; mobile type-check and tests; adversarial review
---

# Real-time sessions: the four items left open by F-25

## Intent

`websocket-session-revocation.md` closed F-25 and recorded four gaps. Close
them:

1. Signing out of one device leaves that session's open sockets running.
2. Mobile real-time does not work: the mobile socket never sends a token, so the
   server treats it as anonymous and closes it after 30 s.
3. Web production deployments built without git metadata carry no commit, so
   their Sentry events have no release.
4. A web merchant socket closed by the server (an outage longer than the
   authentication window, or any other server-side close) never reconnects; the
   live order feed stays dead until the page reloads.

## Constraints

- No paid plan. No change to HTTP authentication semantics beyond what is stated
  here.
- Every token issued before the deploy stays valid until it expires (15 min).
- Web and mobile ship separately from the API: each piece must be safe whichever
  deploys first.

## Design

### 1. A socket follows its session, not only its account

A session is a refresh-token family (`familyId`): login starts one, every
refresh rotates within it, and it ends on logout, on reuse detection, on
logout-all / password reset, or when its last token expires.

- Access tokens carry `sid` = the family id. `readAccessTokenClaims` reads it
  when present; HTTP ignores it.
- Single-device logout revokes its family with a terminal reason
  (`'User logout'`). Today it calls `rotateToken`, which records the same reason
  as a refresh (`'Token rotated during refresh'`), so a logout and a refresh are
  indistinguishable in the data - contrary to the code's own comment in
  `validateRefreshToken` ("Non-rotation revocation (logout, security event) ->
  always reject").
- A session is live when its family has a token that has not expired and no
  token revoked for a terminal reason (anything but rotation). Counting
  rotated-but-unexpired tokens as live covers the window inside a refresh, where
  the old token is revoked before the new one is stored.
- Sockets check it at the handshake and in the 60 s re-check (one batch query
  per process per minute). Ended -> `SESSION_REVOKED`. Lookup failure -> fails
  closed at the handshake and open in the re-check, as for the account.
- A token without `sid` (issued before the deploy) is checked by account and
  version only, as every socket was before (Decision 6). Such a token is at most
  15 minutes old at the handshake, so only sockets opened in the first 15
  minutes after the deploy lack the session check, until they reconnect.

Alternatives considered:

| Option                                                       | For                                                                                                              | Against                                                                                                           |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **A. `sid` + session re-check (chosen)**                     | Works with every client as it is; one query per minute per process; ends a socket within 60 s of any session end | Adds a claim and a query                                                                                          |
| B. Disconnect at access-token expiry, clients reconnect      | No new claim                                                                                                     | Every client reconnects every 15 min; clients that do not reconnect (old app versions) lose the feed every 15 min |
| C. Clients send a fresh token in-band (`auth:refresh` event) | No reconnects                                                                                                    | Needs a new protocol in both clients and the server; still needs B's expiry rule for old clients                  |

### 2. Mobile socket authenticates

- `auth` is a callback that reads the current access token from the Keychain on
  every connection attempt, so a reconnect uses a refreshed token.
- Listeners live in the service and are attached to every socket it creates:
  today `on()` attaches to `this.socket?`, so a subscriber that registers before
  the socket exists, or before a reconnect recreates it, is silently dropped.
- Server-initiated disconnects (which socket.io does not retry): after
  `SESSION_REVOKED`, stop (the HTTP layer handles sign-out); otherwise reconnect
  with capped exponential backoff and jitter.

### 3. Web release traceability

To be settled by reading how the commit-less deployments were created (CLI,
dashboard redeploy, or API). Then either release only through the git mirror,
with a script that refuses a commit whose GitLab pipeline is not green, or pass
the commit to CLI builds as `SENTRY_RELEASE`.

### 4. Web merchant socket recovers from server-side closes

The hook reconnects after any server-initiated disconnect except
`SESSION_REVOKED`, with capped exponential backoff and jitter, refreshing the
session first through the existing refresh mutex. After `SESSION_REVOKED` it
asks the auth layer to re-check the session instead of reconnecting.

## Tasks & Acceptance

- [x] Backend (2026-10-13): access tokens carry `sid`; single-device logout ends
      its family with `'User logout'` (`TokenService.endSession`);
      `findLiveSessionIds` (two queries per sweep); sockets check the session at
      the handshake and every 60 s; tokens without `sid` keep the account and
      version check only (Decision 6); close codes shared
      (`SOCKET_CLOSE_CODES`). Real-MongoDB tests drive the real `TokenService`
      and the real `AuthService.logout`: logging out one device ends that
      session's socket and not the other device's, and refuses a new handshake
      with its still-unexpired access token; a refresh (including the instant
      between revoking the old token and storing the new one) and a rotation
      recovery keep it; reuse, logout-all, a password reset and expiry end it; a
      failed lookup keeps open sockets and refuses new ones. Nine mutants, each
      killed by a failing test with a clean type-check.
- [x] Mobile: the token is read from the Keychain on every connection attempt;
      subscribers are kept by the service and attached to every socket it
      creates; server closes are recovered (not after `SESSION_REVOKED`). 14
      tests; six mutants killed.
- [x] Web: the hook recovers from server closes (refresh through
      `performRefreshOnce`, then reconnect; at once after `SESSION_REVOKED`,
      otherwise with backoff; cancelled on unmount). 8 new tests; six mutants
      killed.
- [x] Shared: `socketReconnectDelayMs` (exponential, capped at 30 s, full
      jitter), 13 tests.
- [x] Web traceability: no change needed; the premise was wrong
      (`release-traceability.md`, Decision 5).
- [x] Module wiring proven by booting the built API
      (`scripts/ci/boot-smoke.sh`): `WebSocketModule` now imports `AuthModule`.
- [ ] Adversarial review (four lenses).

## Decisions

1. **2026-10-13 - Option A for item 1** (table above): it is the only option
   that does not depend on clients, and old mobile builds in the field would
   lose real-time every 15 minutes under B.
2. **2026-10-13 - Logout ends the family instead of rotating one token.** For
   the refresh path nothing changes: the logged-out token was already rejected,
   now through the "non-rotation revocation" branch the code comment describes
   rather than the rotation-recovery branch. What changes is that the data now
   records that a session ended.
3. **2026-10-13 - Rotated and orphaned tokens count as live.** Treating only
   unrevoked tokens as live would read the gap inside every refresh as a logout
   and end the user's socket with `SESSION_REVOKED`. Only a terminal reason, or
   no unexpired token at all, ends a session.
4. **2026-10-13 - Item 3 needed no code.** See the correction in
   `release-traceability.md`.
5. **2026-10-13 - After `SESSION_REVOKED`, web refreshes at once; mobile
   stops.** The web refresh mutex signs the user out on 401 itself, so calling
   it is the fastest correct outcome. Mobile's socket service has no store
   access; its next API call takes the same path, and reconnecting would only be
   refused again.
6. **2026-10-13 - Reversal of the first design: tokens without `sid` are not
   ended at expiry.** The first version closed their sockets with
   `TOKEN_EXPIRED` when the token expired, so clients would reconnect with a
   session-bearing token. That broke this spec's own constraint ("each piece
   must be safe whichever deploys first"): the merchant web build in production
   does not reconnect after a server close, so every merchant online during the
   API deploy would have lost the live order feed until reloading, unless the
   web shipped first. Keeping the pre-existing account-and-version rule for
   those sockets costs only a bounded gap (sockets opened in the 15 minutes
   after the deploy, until they reconnect) and removes the ordering. The
   `TOKEN_EXPIRED` code, the token-expiry fields and the `expired` counter went
   with it; clients treat any unknown close code like `AUTH_TIMEOUT`, and both
   clients' tests now pin that. Found by re-reading the constraint before the
   review, not by a test: no test can see a deploy order.

## Open questions

None blocking.
