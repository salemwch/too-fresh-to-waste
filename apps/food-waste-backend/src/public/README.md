# Public module

Read-only figures for the marketing website, the same for every caller, and the
city waiting-list form of the rollout map. No auth.

## Routes

| Route (public)         | Service                    | Notes                                                              |
| ---------------------- | -------------------------- | ------------------------------------------------------------------ |
| `GET public/impact`    | `PublicService.getImpact`  | bags and meals rescued, partners, CO2 avoided, people; 5 min cache |
| `GET public/geozones`  | `PublicService.getZones`   | the rollout map: live cities, the next to open, the queue          |
| `GET public/season`    | `PublicService.getSeason`  | season bags saved and target, or null between seasons; 5 min cache |
| `POST public/waitlist` | `WaitlistService.joinCity` | 201; 5 per minute per IP (route `ThrottlerGuard`)                  |

## Rules

- Cached in `CacheService` for 300 s (`CACHE_TTL_SECONDS`), shared by every
  caller. "No season" is cached too: it is stored wrapped, because the cache
  treats a stored `null` as a miss.
- Bags rescued count fulfilled orders
  (`orders/constants/fulfilled-statuses.constant.ts`) whose establishment still
  exists, not whether it is active: a suspended shop did not un-rescue food it
  sold. Meals and CO2 are `bagImpact` of the bag count, the function the admin
  dashboard and the merchant carbon report use, so none of them can disagree
  (CO2 to one decimal). People are consumer accounts that are not closed or
  erased (a user row is never removed).
- The season figure reads the live cycle (`isLive`); a cycle stored before the
  target existed uses the schema default, and a non-number progress reads as 0.
- A zone's establishments are found by its boundary, not by comparing city names
  (spellings, accents and languages never matched).
- Joining a city list twice is a success, never an error: the response must not
  reveal whether an address is on the list.

## Tests

- `public/__tests__/public.controller.spec.ts`
- `public/__tests__/public-service.integration.spec.ts`
