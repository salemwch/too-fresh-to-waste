# WebSocket module

The Socket.IO server (namespace `/`) that pushes order status, nearby offers and
notifications to open clients. There are no HTTP routes. A socket is authorised
against the account behind its token, the way an HTTP request is, and is
re-checked while it stays open. Event names, room definitions, close codes and
payload types live in `@foodwaste/shared` (`constants/websocket.constants.ts`),
so the apps import the same contract; `interfaces/websocket.interface.ts`
re-exports them and adds the backend-only `AuthenticatedSocket`.

The session rules are owned by
[`.claude/work/websocket-session-revocation.md`](../../../../.claude/work/websocket-session-revocation.md).

## Client messages

`WebSocketGateway` (`websocket.gateway.ts`), filtered by
`WebSocketExceptionFilter` (errors reach the client as an `error` event with a
code, `INTERNAL_ERROR` by default).

| Message                                                       | Guard                | Does                                                                               |
| ------------------------------------------------------------- | -------------------- | ---------------------------------------------------------------------------------- |
| `join_room` / `leave_room` (`WebSocketEvents`)                | `WebSocketAuthGuard` | joins or leaves a room from `WEBSOCKET_ROOMS`; answers `room_joined` / `room_left` |
| `ping`                                                        | none                 | answers `pong`                                                                     |
| `get_stats`                                                   | `WebSocketAuthGuard` | admin only: connection stats; others get `UNAUTHORIZED`                            |
| `subscribe_location_updates` / `unsubscribe_location_updates` | `WebSocketAuthGuard` | joins or leaves room `location_<lat>_<lng>_<radius>`                               |

Rooms (`WEBSOCKET_ROOMS`): `global` (no auth), `user_notifications`,
`order_updates`, `nearby_offers`, `merchant_dashboard` (merchant and location
manager), `admin_alerts` (admin). `WebSocketService.joinRoom` refuses a room
that needs authentication for an unauthenticated socket and a room whose
`allowedRoles` excludes the socket's role. A registered socket is also in its
`user-<id>` room and a role room, which `sendToUser` / `sendToRole` use.

## Server side API

Other modules inject the exported services and emit; nothing here listens to
events. Today `orders/order.service.ts` and
`community-goal/community-goal.service.ts` are the importers.

| Class                 | Surface                                                                                                                                                                                  |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WebSocketService`    | `sendToUser`, `sendToRoom`, `sendToRole`, `broadcast`, `sendOrderStatusUpdate`, `sendNearbyOfferUpdate`, `sendNotification`, `getConnectionStats`, `isUserOnline`, `getRoomParticipants` |
| `OrderGateway`        | order status changes (confirmed, ready, completed, cancelled, expired), pickup reminder, batch                                                                                           |
| `OfferGateway`        | nearby, featured, expiring, sold out, followers, flash sale, price drop, performance, batch                                                                                              |
| `NotificationGateway` | single, bulk, system, maintenance, promotion, merchant, location based, reminder, achievement, mark as read, custom                                                                      |

## Data

None persisted. State is in memory per process (the socket registry and room
participants in `WebSocketService`), plus Socket.IO's Redis adapter in
production.

## Jobs and events

- `SocketSessionService.startRechecking` runs a timer every
  `SOCKET_SESSION_RECHECK_MS` (60 s) over this process's own open sockets. It is
  a timer, not a `@Cron`.
- Close codes (`SOCKET_CLOSE_CODES`): `SESSION_REVOKED`, `AUTH_TIMEOUT`.
- Adapters (`main.ts`): in production `RedisIoAdapter` reuses the shared Redis
  client so several instances share rooms and broadcasts, and falls back to the
  in-memory adapter (single instance) if Redis fails; outside production
  `SecureIoAdapter` is used.

## Rules

- **Handshake** (`websocket.gateway.ts`, `socket-session.service.ts`): the token
  is the handshake `auth.token`, a Bearer header or the access-token cookie,
  never the query string. A socket without a valid session still connects, but
  receives only broadcasts, cannot join rooms, and is closed after
  `AUTH_TIMEOUT_MS` (30 s) unless a second attempt authenticates it. Only the
  server marks a socket authenticated; a client-sent `authenticated` event does
  nothing.
- **Session decided like HTTP** (`SocketSessionService.authenticate`): same keys
  and algorithms as HTTP, an `ACTIVE` account, the token's revocation version,
  and a live session (`sid`). Any failed lookup refuses.
- **Re-check** (`recheck`): an account that is gone, inactive or past its
  revocation version, or a session that ended, is told why and disconnected; a
  role change moves the socket's rooms instead of disconnecting it. A failed
  lookup leaves the sockets as they are until the next run.
- **Role changes only in `recheck`**: `attach` is for the first authentication;
  anything else rewriting the role would leave old rooms joined.
- **Origins**: `CORS_ORIGINS` (comma separated, `regex:` prefix for a pattern),
  else a localhost and Capacitor default list.

## Configuration

- `CORS_ORIGINS` (read from `process.env` in `websocket.gateway.ts`)
- `JWT_SECRET` (required, `WebSocketModule` throws without it), `JWT_EXPIRES_IN`
  (default `15m`)

## Tests

`__tests__/`: `websocket-gateway.spec.ts`, `websocket-rooms.spec.ts`,
`websocket-send-to-user.spec.ts`; real MongoDB / replica set:
`socket-session.integration.spec.ts`, `socket-contract.integration.spec.ts`.
