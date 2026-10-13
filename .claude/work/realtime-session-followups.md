---
status: done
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
- Sockets check it at the handshake and in the 60 s re-check (two queries per
  process per minute, whatever the number of sockets). Ended ->
  `SESSION_REVOKED`. Lookup failure -> fails closed at the handshake and open in
  the re-check, as for the account.
- A token without `sid` (issued before the deploy) is checked by account and
  version only, as every socket was before (Decision 6). Such a token is at most
  `JWT_EXPIRES_IN` old at the handshake (15 minutes unless the environment
  overrides it), so only sockets opened in that window after the deploy lack the
  session check, until they reconnect.

Alternatives considered:

| Option                                                       | For                                                                                                                | Against                                                                                                           |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| **A. `sid` + session re-check (chosen)**                     | Works with every client as it is; two queries per minute per process; ends a socket within 60 s of any session end | Adds a claim and two queries                                                                                      |
| B. Disconnect at access-token expiry, clients reconnect      | No new claim                                                                                                       | Every client reconnects every 15 min; clients that do not reconnect (old app versions) lose the feed every 15 min |
| C. Clients send a fresh token in-band (`auth:refresh` event) | No reconnects                                                                                                      | Needs a new protocol in both clients and the server; still needs B's expiry rule for old clients                  |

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
- [x] Adversarial review, four lenses, on `988d26a4..cb6b8934`. Every finding
      below was fixed, or is recorded under Known: - **Sign-out (security,
      pre-existing).** A browser's sign-out ended nothing server-side, and the
      app's ended every device (Decision 8). The controller now resolves the
      session from verified tokens. Six HTTP tests through the real route,
      against MongoDB. - **Sign-out racing a refresh** of the same session undid
      the sign-out (Decision 9). Two tests place a real sign-out just before and
      just after the real rotation; the racing refresh is refused and leaves no
      usable token. - **A rotation whose successor was never stored** read as
      live for two days (Decision 10). - **Web**: a 400 refusal from
      `/auth/refresh` (no refresh cookie, or an invalid or expired one) kept a
      dead session signed in, and the socket hook retried the refresh forever
      (Decision 12). Backoff now resets only on `authenticated`; unmount during
      an in-flight refresh is covered. - **Mobile**: transport retries stopped
      after 10 attempts; backoff reset on any connect; `on()` while connected
      and `off(event, handler)` were untested; `App.tsx`'s socket effect (the
      only caller) had no test and is now `useRealtimeSocket`, asserted across
      every `AuthFlowState`. - **Contract**: a real Socket.IO server and client
      (4 tests) prove the close reason arrives before a server-initiated
      disconnect, that the client re-reads its `auth` when reconnected by hand,
      and that a token naming its session passes the real handshake. - Mutation
      checks for this round: backend 7 (sign-out and races), the close order 1,
      the session-lookup await 1, web 4, mobile 5 + 1; every one killed by a
      failing test with a clean type-check.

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
7. **2026-10-13 - Correction to the Intent (item 2) and to `3b233b94`'s message:
   "mobile real-time never worked" is unproven.** The server sets the
   access-token cookie on every login and refresh, React Native's XHR sends
   credentials by default, and its Android WebSocket module adds the cookie
   jar's `Cookie` header to the handshake, which `extractToken` reads. The
   mobile socket may therefore have authenticated through the cookie all along.
   What is proven: it sent no explicit token, did not keep subscribers across
   sockets, and did not recover from server closes. The commit message is pushed
   and stays; this entry corrects it.
8. **2026-10-13 - Sign-out ends exactly the session presented.** Found by the
   review, pre-existing: `POST /auth/logout` read the user from the
   Authorization header only. The web client sends cookies only, so a browser's
   sign-out revoked nothing (its refresh token stayed valid for 30 to 365 days);
   the app sends no refresh token, so its sign-out took the all-devices branch.
   Now (`AuthController.resolveLogoutTarget`): the refresh cookie, verified,
   names the session; otherwise an access token (header, or the access cookie
   where the refresh cookie is path-scoped, as in development) ends its `sid`;
   an access token without `sid` keeps the all-devices behaviour, which revokes
   more, never less. Cookies are `SameSite=Lax`, so a cross-site POST cannot
   carry them. This also makes Decision 2's "single-device logout" true for
   browsers, which it was not.
9. **2026-10-13 - A refresh racing a sign-out cannot undo it.** Three parts:
   `endFamily` also marks the family's rotated tokens (the end then survives a
   rotation, and an old token presented later is refused); rotation and orphan
   marking update a token only while it is unrevoked, so they never overwrite a
   terminal reason; and `refreshTokens` checks the family after storing the new
   token, ending it and refusing the refresh if it was ended meanwhile.
   Rejected: claiming the old token atomically at validation, which would also
   fail two tabs refreshing at once and sign the user out.
10. **2026-10-13 - A rotated token keeps its session live for 60 s only
    (`ROTATION_GRACE_MS`).** Decision 3 counted any unexpired rotated token, so
    a refresh that revoked the old token and then failed to store the new one
    left a family no client can refresh reading as live until the revoked token
    was purged two days later. The window inside a refresh is milliseconds; 60 s
    also covers rotation recovery's orphan-then-reissue.
11. **2026-10-13 - Correction to Decision 2.** "The logged-out token was already
    rejected, now through the non-rotation branch" was false in the rotation
    recovery case: logging out with a parent whose child was never received left
    the child unrevoked, so a later refresh with the parent was re-issued. With
    `endFamily` marking every unrevoked and rotated token (Decision 9), that
    path is closed and a test pins it.
12. **2026-10-13 - Clients stop retrying what cannot succeed.** Web: a 400
    `SESSION_EXPIRED` or `REFRESH_TOKEN_MISSING` from `/auth/refresh` now signs
    out, like a 401. Both clients reset their backoff on `authenticated`, not on
    `connect`, because a refused handshake also connects. Mobile's Socket.IO
    transport retries are unbounded (capped at 30 s), instead of stopping
    after 10. Correction to Decision 5: after `SESSION_REVOKED` the app signs
    out at its next token refresh, not its next API call; the access token can
    keep working over HTTP until it expires.

13. **2026-10-13 - Merged as !116 (`3677a48d`), live on Render at 09:47 UTC**
    (deploy `dep-db6vpvjm8hqs73f4jgo0`; the boot log names the commit). Status
    set to done. The HTTP gap recorded under Known is handled in
    `session-access-revocation.md`.

## Known, not changed here

- HTTP access tokens are not checked against their session: after a sign-out, an
  already-issued access token keeps working for HTTP until it expires
  (`JWT_EXPIRES_IN`, 15 minutes by default), as before. Sockets and refresh are
  cut at once. **Closed 2026-10-13** on
  `fix/session-revocation-and-lint-determinism`: see
  `session-access-revocation.md`.
- A mobile app version that predates this change still sends no explicit token;
  whether its cookie-jar handshake authenticates (Decision 7) is unverified on a
  device.

## Open questions

None blocking.
