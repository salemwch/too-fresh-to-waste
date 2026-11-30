# Public module

Read-only figures for the marketing website, the same for every caller, the city
waiting-list form of the rollout map, and each store's public impact page. No
auth.

## Routes

| Route (public)               | Service                         | Notes                                                              |
| ---------------------------- | ------------------------------- | ------------------------------------------------------------------ |
| `GET public/impact`          | `PublicService.getImpact`       | bags and meals rescued, partners, CO2 avoided, people; 5 min cache |
| `GET public/geozones`        | `PublicService.getZones`        | the rollout map: live cities, the next to open, the queue          |
| `GET public/season`          | `PublicService.getSeason`       | season bags saved and target, or null between seasons; 5 min cache |
| `POST public/waitlist`       | `WaitlistService.joinCity`      | 201; 5 per minute per IP (route `ThrottlerGuard`)                  |
| `GET public/merchants/:slug` | `PublicMerchantService.profile` | a store's impact page; 5 min cache by slug; 300 per minute per IP  |

## Rules

- Cached in `CacheService` for 300 s (`CACHE_TTL_SECONDS`), shared by every
  caller. "No season" is cached too: it is stored wrapped, because the cache
  treats a stored `null` as a miss.
- Bags rescued count fulfilled orders
  (`orders/constants/fulfilled-statuses.constant.ts`) whose establishment still
  exists, not whether it is active: a suspended shop did not un-rescue food it
  sold. Meals and CO2 are the sum of those orders' stored line impacts
  (`items.impact`, `orderLineImpactStages`), rounded once by `impactFromTotals`
  as the admin dashboard and the merchant carbon report do (CO2 to one decimal).
  People are consumer accounts that are not closed or erased (a user row is
  never removed).
- The season figure reads the live cycle (`isLive`); a cycle stored before the
  target existed uses the schema default, and a non-number progress reads as 0.
- A zone's establishments are found by its boundary, not by comparing city names
  (spellings, accents and languages never matched).
- Joining a city list twice is a success, never an error: the response must not
  reveal whether an address is on the list.

## Store page (`GET public/merchants/:slug`)

The page a merchant links from Instagram and prints on their door
(`.claude/work/merchant-impact-social-proof.md`). It reuses the merchant's own
calculations and adds none:

| Field                              | Source                                                                              |
| ---------------------------------- | ----------------------------------------------------------------------------------- |
| `impact`                           | `SustainabilityService.getImpact`: each order's recorded `items.impact`             |
| `tier`                             | `SustainabilityService.getEsgTier`                                                  |
| `customersServed`                  | `SustainabilityService.getCustomersServed`: the impact's orders, each customer once |
| `peopleHelped`                     | customers + items funded; both null below 50 customers                              |
| `fund`                             | `FundLedgerService.getFundLedger` (owner + store), items by `GOAL_BENEFICIARY`      |
| `testimonials`                     | `APPROVED`, 3+ stars, active reviewer, at most 3, first name + initial              |
| `partnerSince` / `foundingPartner` | `verifiedAt ?? createdAt` (Tunis month) / `foundingPartnerAt`                       |

- **Visibility** (`public-merchant-visibility.util.ts`, owner 2026-11-23):
  trading 200 with offers; a lapsed trial or paid period, or an admin suspension
  of kind `subscription`, 200 without offers; anything else 404 (pending,
  rejected, closed, deleted, suspended for cause).
- **No money**: the fund is a fixed share of sales, so its TND total would
  publish the store's turnover. Items only.
- **Cache**: by slug only (`publicMerchantCacheKey`), 300 s; only a page is
  stored (a 404 stores nothing); an admin status change or a store deletion
  deletes the key.
- **Throttle**: 300 per minute per IP on the route. Link previews crawl in
  bursts from a few addresses, and a refusal shows a blank preview.
- The address (`publicSlug`) is claimed at approval and never changes; the
  `public-store-identity` release step fills any approved store without one.

## Tests

- `public/__tests__/public.controller.spec.ts`
- `public/__tests__/public-service.integration.spec.ts`
- `public/__tests__/public-merchant.integration.spec.ts` (HTTP + real MongoDB,
  contract checked against `packages/shared/openapi.json`)
- `public/__tests__/public-merchant-visibility.spec.ts` (every store status)
