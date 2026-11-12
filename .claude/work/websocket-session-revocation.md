---
status: done
scope: backend
gate: >-
  pnpm --filter @foodwaste/backend check:ts; backend unit tests; test:db
  (socket-session.integration.spec.ts against a real replica set); adversarial
  review
---

# WebSocket sessions follow the account, like HTTP requests do

## Intent

An HTTP request is authorised against the account on every call: an ACTIVE
account, at the token's revocation version, with role and email read from the
account (`auth/strategies/access-token-subject.ts`). WebSocket connections
trusted the token instead. The handshake (`websocket/websocket.gateway.ts`) and
the per-message guard (`websocket/guards/websocket-auth.guard.ts`) checked only
the signature and took the role from the token's claims, and an open socket was
never checked again. A suspended user, a user after "log out of all devices" or
a password reset, and a demoted administrator therefore kept their real-time
connection and every room it had joined. Reproduced on `84f0a81d`: a token for
an account that does not exist, claiming `role: admin`, was authenticated and
joined `role-admin`.

## Constraints

- Reuse the HTTP decision (`readAccessTokenClaims`, `decideAccessToken`,
  `UsersService.findAccessTokenSubject`) and the HTTP token rules (HS256 only;
  no token in the URL); no second rule set.
- Clients (web merchant hook, mobile `socketService`) do not reconnect after a
  server-initiated disconnect. So:
  - an expired access token is not a reason to disconnect (Decision 2);
  - a role change moves the socket's rooms in place instead of disconnecting.
- Every API process holds its own sockets; the re-check runs per process on its
  local sockets, without a cron lock.

## Tasks & Acceptance

- [x] Handshake and guard authenticate through `SocketSessionService`: one token
      extractor (handshake `auth.token`, Bearer header, access cookie; never the
      query string), signature, HS256 and expiry, access-token claims (rejects
      the MFA step token), then the account (ACTIVE, current revocation version,
      not soft-deleted). Role and email come from the account.
- [x] Registration (user and role rooms, the `authenticated` event) happens on
      connection, not in the handshake middleware: a client that leaves during
      the account lookup never connects, never fires `disconnect`, and so can
      leave no stale entry.
- [x] The guard passes an authenticated socket without another lookup and never
      rewrites its role; it authenticates and registers a socket that is not yet
      authenticated. The role changes only in `recheck`, which moves the rooms
      with it.
- [x] Open sockets are re-checked every 60 s against the account: revoked or
      inactive -> `unauthorized` event with code `SESSION_REVOKED`, then
      disconnect with the transport closed; role changed -> leave the old role
      room and any room the new role may not join, join the new role room (none
      for an account stored without a role, none for a socket that closed
      meanwhile).
- [x] A database error during the re-check keeps existing sockets (fails open)
      and is logged; a database error during authentication refuses it (fails
      closed, as HTTP does).
- [x] The 30 s authentication timeout can no longer be cancelled by the client:
      it used to be cleared by a client-sent `authenticated` event.
- [x] F-26: `admin_alerts` restricted to admins, `merchant_dashboard` to
      merchants and location managers. Before, `allowedRoles` was unset, so any
      signed-in user could join either. Latent: the only emit to `admin_alerts`
      is `WebSocketService.sendOrderStatusUpdate`, reached only through
      `OrderGateway.notifyOrderStatusChange`, whose only caller,
      `batchNotifyOrderUpdates`, has none. Nothing emits to
      `merchant_dashboard`, and nothing calls `sendToRole`.
- [x] Tests: `socket-session.integration.spec.ts` (26, real MongoDB),
      `websocket-gateway.spec.ts` (16: token extraction, the authentication
      timeout and the re-check timer started by `afterInit`, under fake timers),
      `websocket-rooms.spec.ts` (15: every role against both restricted rooms).
- [x] Mutation-checked, 2026-10-12, twelve mutants, each run against all three
      specs; every one failed at least one test:

      | Mutant                                                  | Failing (unit / integration) |
      | ------------------------------------------------------- | ---------------------------- |
      | Guard re-reads the account and rewrites the role        | 0 / 2                        |
      | Registration back in the handshake middleware           | 0 / 1                        |
      | Client-sent `authenticated` clears the timeout          | 1 / 0                        |
      | No closed-socket check in the re-check loop             | 0 / 1                        |
      | Role room joined for no role or a closed socket         | 0 / 1                        |
      | Any HMAC algorithm accepted                             | 0 / 1                        |
      | Query-string token accepted                             | 1 / 0                        |
      | Re-check never started by `afterInit`                   | 1 / 0                        |
      | Overlap guard never released (only one tick runs)       | 1 / 0                        |
      | Unauthenticated sockets re-checked                      | 0 / 1                        |
      | Transport left open on revoke (`disconnect()`)          | 1 / 1                        |
      | Guard does not register a socket it authenticates       | 1 / 1                        |

      The first version of this file claimed "dropping the admin-room
      restriction fails 3"; that run was not recorded and is not repeated
      here. The room lists are now pinned role by role in
      `websocket-rooms.spec.ts`.

- [x] End to end on the production image, 2026-10-12: the Dockerfile built from
      the working tree, booted locally with throwaway MongoDB and Redis and
      placeholder secrets, driven by a real `socket.io-client` (scratchpad
      script, not committed). The same script against the batch-1 image is the
      "before" column. The boot also proves the module wiring, including the
      guard's new `WebSocketService` dependency.

      | Scenario                                                        | Batch-1 image (master)                 | This change                                         |
      | --------------------------------------------------------------- | -------------------------------------- | --------------------------------------------------- |
      | Suspended account at the handshake                              | authenticated                          | not authenticated                                   |
      | Account suspended while connected                               | still open after 80 s                  | `SESSION_REVOKED`, closed after 48.7 s              |
      | Admin in `admin_alerts` demoted, sends `join_room`, then waits  | `get_stats` still returns admin stats  | `get_stats` refused (`Admin role required`), stays connected |
      | Anonymous socket sends `authenticated` itself                   | still open after 40 s                  | closed at 30.0 s with `AUTH_TIMEOUT`                |

- [x] Second review round (four lenses on `12ebc7e1` and `daf8a95b`), fixed
      2026-10-12: - the guard no longer registers a socket that left during its
      lookup, and no longer re-attaches one a concurrent message authenticated
      (which could leave it in two role rooms); - a registration failure in the
      guard is logged, not thrown to the client through the exception filter; -
      the authentication timeout gives a socket that presented a token one more
      attempt before closing it (Decision 7); - CI now boots the API
      (`scripts/ci/boot-smoke.sh`, in the `test` job). Proven: with
      `UsersModule` dropped from `WebSocketModule` imports in a way that
      type-checks, `check:ts` and `nest build` pass and the boot step fails with
      `Nest can't resolve dependencies of the       SocketSessionService`; -
      tests added for a multi-socket sweep (two sockets of one account, a
      suspended and a soft-deleted account in one run), a socket closing
      mid-move, the production `__Host-` cookie, two racing messages, a
      registration failure, and the timeout retry both ways. Unit 21,
      integration 29. Seven further mutants, each killed by a failing test (not
      by a compile error). - stale references fixed:
      `docs/security/csrf-design.md` and the k6 WebSocket journey comment.

## Decisions

1. **2026-10-12 - Re-check by sweep, not by event.** A 60-second sweep of each
   process's own sockets covers every way an account can stop being valid
   (logout-all, password reset, forced change, suspension from any admin path, a
   direct database edit) with one query per process per minute. Emitting an
   event from each revocation path would be faster but would miss any path not
   wired, which is the kind of gap this change exists to close. Worst-case
   delay: 60 seconds.
2. **2026-10-12 - Expired tokens do not end a socket.** Disconnecting at token
   expiry would cut every client's real-time feed every 15 minutes, since no
   client reconnects after a server-initiated disconnect.
3. **2026-10-12 - Correction to Decision 1 and to the first version of this
   file.** "Covers every way an account can stop being valid" was wrong, and so
   was the claim that a socket "outlives the 15-minute token through refresh,
   exactly as it does over HTTP". An HTTP session ends at most 15 minutes after
   its refresh token is revoked. A socket ends only when the account's status or
   revocation version changes, so these leave it open: signing out of one device
   (`rotateToken`, `auth.service.ts:1029-1054`), refresh-token reuse, which
   revokes the family without bumping the version (`:970-974`), logout without a
   refresh cookie (`:1057`), and refresh-token expiry. Acceptable for now: the
   web merchant client closes its own socket when it signs out (the hook's
   effect cleanup), the mobile client's socket never authenticates (see below),
   and every compromise path in the runbook (logout-all, password reset,
   suspension) changes the version or status. Closing it properly needs either a
   session id in the access token, so a socket can be tied to its refresh-token
   family, or clients that re-send a fresh token in-band. Both are follow-ups,
   not part of this change.
4. **2026-10-12 - The guard trusts the swept session.** Re-reading the account
   on every message cost a query per message and, by rewriting the role, hid a
   demotion from the re-check while the old rooms stayed joined (found by three
   of the four review lenses). The guard now passes an authenticated socket as
   it is; the sweep bounds how long a revoked one keeps sending messages (60 s,
   against forever before this change).
5. **2026-10-12 - A database failure at the handshake fails closed.** The socket
   connects unauthenticated; the guard retries on the client's next message, and
   the 30 s timeout closes it if that also fails. A client whose handshake lands
   in an outage longer than Mongoose's 10 s command buffer gets no real-time
   feed until it reloads, because no client reconnects after a server-initiated
   disconnect. HTTP fails the same way during such an outage.
6. **2026-10-12 - Query-string tokens dropped.** No client has ever sent one
   (every version of `socketService.ts` and `use-merchant-orders-socket.ts` in
   git history), and a token in the URL lands in proxy and platform request
   logs. HTTP never accepted one.
7. **2026-10-12 - Correction to Decision 5: one more attempt at the timeout.**
   Two things in Decision 5 were wrong. Mongoose does not buffer here
   (`bufferCommands: false`, `app.module.ts:140`); a lookup during an outage
   waits for server selection (30 s, `:127`) or fails at once. And "the guard
   retries on the client's next message" assumed a next message the web merchant
   hook never sends: it emits `join_room` once, right after connecting, inside
   the same outage. So the timeout now re-authenticates a socket that presented
   a token before closing it. A handshake caught by a short outage recovers 30 s
   later; one longer than the window still loses the feed until reload. A
   refused token costs one extra lookup at 30 s.

## Known, not changed here

- No web or mobile client listens for `unauthorized` / `SESSION_REVOKED`; a
  revoked user finds out on the next HTTP call, which returns 401.
- The mobile client connects without a token and emits `join_room` for `global`,
  which the guard refuses, so the authentication timeout closes it after 30 s.
  Pre-existing; mobile real-time is not working today.
- `websocket.service.ts` also binds raw `join_room`, `leave_room` and
  `authenticate` listeners. They are not an authorisation bypass: `joinRoom`
  enforces `requiresAuth` and `allowedRoles` against the account-derived socket
  state, and `authenticateSocket` ignores its token. The raw `join_room`
  listener expects a string, so every client join (an object) also produces an
  `Invalid room name` error event. Cleanup candidate.
- The re-check does not compare `organizationId` / `assignedEstablishmentId`; no
  socket path reads either.
- An anonymous socket cannot join `global` through `join_room`: the guarded
  handler refuses it (no token) and the raw listener expects a string. It still
  receives `broadcast()`, which emits to every socket, until the timeout closes
  it.
- Web Sentry `tracesSampleRate` and `enabled` still key off `NODE_ENV`, so a
  preview deployment now reports `preview` but samples like production, as
  before.

## Open questions

None blocking.

## Status note (2026-11-12)

Closed on code evidence in `open-work-2026-11-12.md`: every task is checked and
the work is on master. Its gate ran when it merged; it was not re-run for this
note.
