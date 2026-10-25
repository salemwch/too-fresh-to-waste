# Leaderboard module

Two rankings. The merchant leaderboard ranks establishments by bags saved
(`LeaderboardService`, read from MongoDB, served to merchants). The loyalty
ranking (consumer points) has no route here: `LeaderboardCacheService` keeps a
Redis sorted set of it that `LoyaltyService` reads. The module exports both
services.

## Routes

Controller `leaderboard`, `JwtAuthGuard` + `RolesGuard`, roles `MERCHANT` and
`LOCATION_MANAGER`.

| Route                          | Service                               | Notes                                                                                                         |
| ------------------------------ | ------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `GET leaderboard`              | `LeaderboardService.getLeaderboard`   | `limit` query, default 50, capped at 100 by the controller                                                    |
| `GET leaderboard/my-rank`      | `LeaderboardService.getMerchantRank`  | optional `establishmentId` (`@ObjectIdQuery`); a `LOCATION_MANAGER` is forced to their assigned establishment |
| `PATCH leaderboard/preference` | `LeaderboardService.updatePreference` | body `anonymous`; 404 `USER_NOT_FOUND`                                                                        |

## Data

No schema of its own. It reads `orders`, `users` and `loyalty` accounts and
writes one field, `User.leaderboardAnonymous`.

Redis keys (`leaderboard-cache.service.ts`):

| Key                                                         | Holds                                 |
| ----------------------------------------------------------- | ------------------------------------- |
| `leaderboard:merchant:scores`                               | sorted set, merchant id to bags saved |
| `leaderboard:loyalty:scores`                                | sorted set, user id to total points   |
| `leaderboard:merchant:warmed`, `leaderboard:loyalty:warmed` | warm markers, 1 hour TTL              |
| `leaderboard:merchant:counted:<orderId>`                    | once-per-order marker, 7 days TTL     |
| `leaderboard:loyalty:champion`                              | cached number one, 5 minutes TTL      |

## Jobs and events

No cron and no queue. `LeaderboardCacheService.onModuleInit` warms both sorted
sets (a failure is a warning; the caches rebuild on first read through
`ensureWarmed`). Writes come from other modules: `order-events.listener.ts`
(loyalty) calls `incrementMerchantScore` when an order completes.

## Rules

- **What counts as a bag saved** (`leaderboard.service.ts`,
  `warmMerchantCache`): the sum of `items.quantity` over orders in `PICKED_UP`
  or `COMPLETED` with `paymentStatus` `PAID` and not soft deleted.
- **Rank** (`getMerchantRank`):
  `1 + the number of establishments with more bags`, so ties share a rank; 0
  when the caller has no score. Percentile is 100 for a single participant,
  otherwise `round((1 - (rank - 1) / (n - 1)) * 100)`.
- **Anonymous** (`getLeaderboardFromDb`): `leaderboardAnonymous === true` shows
  `displayName` "Anonymous" and no `profileImage`; otherwise the establishment
  name and `profileImage`, then `avatar`, then null.
- **Redelivery** (`incrementMerchantScore`): with an `orderId`, the marker and
  the `ZINCRBY` run in one Lua script, so a redelivered `order.completed` adds
  nothing. Redis failures are swallowed with a warning.

## Tests

- `leaderboard-cache.service.spec.ts`
- Callers: `loyalty/loyalty.service.leaderboard.spec.ts`,
  `loyalty/listeners/__tests__/order-events.listener.spec.ts`,
  `loyalty/__tests__/order-once.integration.spec.ts` (real MongoDB)
