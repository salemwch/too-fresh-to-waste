# Community goal module

The community bag goal: every bag picked up counts toward one shared target.
When it is reached the cycle completes and a new one starts with the overflow.
The classes keep their old `MonthlyBagGoal*` names; the goal is not monthly.

## Routes

| Route                              | Guard                            | Service                               | Notes                                    |
| ---------------------------------- | -------------------------------- | ------------------------------------- | ---------------------------------------- |
| `GET community-goal/stats`         | public                           | `MonthlyBagGoalService.getStats`      | the active goal's progress               |
| `POST admin/community-goal/target` | `JwtAuthGuard`, `AdminOnlyGuard` | `MonthlyBagGoalService.setGoalTarget` | target, optional cause, season name, end |
| `POST admin/community-goal/reset`  | same                             | `MonthlyBagGoalService.resetGoal`     | the active goal's count back to 0        |
| `GET admin/community-goal/history` | same                             | `MonthlyBagGoalService.getHistory`    | paginated past goals                     |

## Data

`MonthlyBagGoal` (`schemas/community-bag-goal.schema.ts`): `currentCount`,
`targetCount`, `cycleNumber`, `status` (`active` / `completed` / `archived`),
`participantIds`, cause and season fields, `completedAt`. Indexes on `status`,
`cycleNumber desc`, `(status, participantIds)`.

## Jobs and events

- Counted from the loyalty order-completed listener
  (`loyalty/listeners/order-events.listener.ts` -> `incrementBagCount`).
- Every count and every completion broadcasts the stats to the global WebSocket
  room as `COMMUNITY_BAG_UPDATED`.

## Rules

- An order counts once: the listener passes its order-effect claim, which is
  taken in the same transaction as the increment, so a redelivered
  `order.completed` counts nothing (`countOnce`). No active goal aborts that
  transaction without taking the claim, a default goal is created (target 8000),
  and the count is retried.
- Completion is a conditional `ACTIVE -> COMPLETED` update, so one writer wins;
  the next cycle starts with `currentCount - targetCount` carried over, the same
  target and season name.
- A count of 0 or less changes nothing.

## Noticed, not changed

- Nothing makes "one active goal" a database rule (the `status` index is not
  unique): two counts that both find no active goal, or a count that lands
  between a completion and the next goal's insert, can each create one.

## Tests

- `community-goal/__tests__/community-goal.service.spec.ts`
- `community-goal/__tests__/community-goal-admin.controller.spec.ts`
- `loyalty/__tests__/order-once.integration.spec.ts` (counted once per order)
