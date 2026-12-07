# Sustainability module

The merchant's impact pages: ESG tier, monthly bag goal, carbon and social
impact figures, a downloadable carbon balance PDF, the listing streak, and the
community fund ledger (what the shop's sales have funded). All figures are for
one merchant, optionally narrowed to one establishment.

The ledger's design is in
[`.claude/work/merchant-fund-ledger-plan.md`](../../../../.claude/work/merchant-fund-ledger-plan.md).

## Routes

Controller `sustainability` (`controllers/sustainability.controller.ts`),
`JwtAuthGuard` + `RolesGuard` + `ProSubscriptionGuard`, roles `MERCHANT` and
`LOCATION_MANAGER`. `ProSubscriptionGuard` answers 403 `PRO_PLAN_REQUIRED`
unless every establishment the request reads holds a Pro plan in force (the Pro
tier, paid, its period not ended): a location manager's assigned establishment,
otherwise the caller's own, narrowed to the one `establishmentId` names among
them. A `LOCATION_MANAGER` is always pinned to their assigned establishment,
whatever `establishmentId` the query carries.

| Route                                       | Guard note        | Service                                        | Notes                                                                                                                                     |
| ------------------------------------------- | ----------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `GET sustainability/tier`                   | pro               | `SustainabilityService.getEsgTier`             | tier and ring progress from all-time bags saved                                                                                           |
| `GET sustainability/monthly-goal`           | pro               | `SustainabilityService.getMonthlyGoal`         | the current Tunis month                                                                                                                   |
| `PATCH sustainability/monthly-goal`         | pro               | `SustainabilityService.updateMonthlyGoal`      | body `targetBagsPerMonth`; upsert per merchant                                                                                            |
| `GET sustainability/carbon-metrics`         | pro               | `SustainabilityService.getCarbonMetrics`       | query `period` (wins) or `since`, `establishmentId`                                                                                       |
| `GET sustainability/social-impact`          | pro               | `SustainabilityService.getSocialImpact`        | same query                                                                                                                                |
| `GET sustainability/streak`                 | `@SkipProGuard()` | `StreakService.getStreakData`                  | a location manager sees the owner's streak; none when the establishment has no owner                                                      |
| `GET sustainability/fund-ledger`            | `@SkipProGuard()` | `FundLedgerService.getFundLedger`              | a location manager reads it as the owner, scoped to their establishment; 404 `COMMUNITY_FUND_NO_ESTABLISHMENT` when that does not resolve |
| `GET sustainability/reports/carbon-balance` | pro               | `PdfReportService.generateCarbonBalanceReport` | `application/pdf` attachment `bilan-carbone-<Tunis day>.pdf`                                                                              |

## Data

| Collection (schema)             | Key fields and indexes                                                                |
| ------------------------------- | ------------------------------------------------------------------------------------- |
| `MerchantGoal`                  | `merchantId` (unique), `targetBagsPerMonth` (default 300, min 10, max 10,000)         |
| `users` (read and written)      | streak fields `listingStreak`, `longestStreak`, `lastListedDate`, `streakFreezeCount` |
| `orders`, `UserDonation` (read) | bags saved; donations by `merchantId` and `goalCategoryAtContribution`                |

## Jobs and events

| Job                                  | Schedule                         | Lock (`CronLockName`) | Does                                                                        |
| ------------------------------------ | -------------------------------- | --------------------- | --------------------------------------------------------------------------- |
| `StreakService.processNightlyBreaks` | `1 0 * * *`, zone `Africa/Tunis` | `STREAK_ROLLOVER`     | merchants with a streak who did not list yesterday spend freezes or lose it |

No event consumed here. `OffersService` calls `StreakService.recordListing`
(fire-and-forget) with the owning merchant whenever a shop publishes an offer
(`offers/offers.service.ts`).

## Rules

- **ESG tiers** (`sustainability.service.ts`, `ESG_TIERS`): thresholds on
  all-time bags saved of 0, 50, 150, 300 and 500 (`Apprenti`, `EcoActeur`,
  `Ambassadeur`, `AmbassadeurElite`, `Legende`). Bags are the sum of
  `items.quantity` over the merchant's `PICKED_UP` or `COMPLETED` orders, not
  soft deleted.
- **Impact figures** (food kg, CO2, water, and the meals, car-km, tree-years,
  packaging and energy derived from them) are summed from each order line's
  impact fixed at order time (`items.impact`), through the line expression
  shared with platform analytics
  (`analytics/utils/order-line-impact.pipeline.ts`; a line with none counts as
  `LINE_WITHOUT_IMPACT`), never bags x an average bag (owner, 2026-11-23). One
  aggregation (`impactTotals`) gives bags and the three totals; the figures come
  from `impactFromTotals` (`analytics/utils/bag-impact.util.ts`), the one
  rounding rule of every impact surface (a card may round further, as whole
  tree-years). `getImpact` is the all-time figure set for the public store
  profile.
- **Factors**: `IMPACT_METHODOLOGY` in `@foodwaste/shared`, each with its source
  (FAO 2013 CO2e and blue water, 1 kg a bag, WRAP 420 g a meal), the same object
  the website's copy is tested against. A line stores the factors it was written
  with (`methodVersion`); lines of an older method are restated by the
  `order-line-impact` release step. CO2 is one factor for every food (method 3,
  owner 2026-11-24); only the estimated weight depends on the category. The
  PDF's method note is built from it and says the figures are estimates, not
  audited or certified.
- **Dates in Tunis**: a `period` is resolved by `resolveSalesPeriod`
  (`merchant-sales`), the monthly goal's month and the "since" label are read in
  `Africa/Tunis`.
- **Streak** (`utils/listing-streak.ts`): consecutive days with a listing,
  counted per Tunis calendar day. A freeze covers one missed day; one is earned
  every 7 streak days (`FREEZE_EVERY_N_DAYS`), up to 3 (`MAX_FREEZES`). Freezes
  are settled from the dates, so `recordListing`, `getStreakData` and the
  nightly job reach the same result whether or not the job ran. A write matches
  the streak it read and re-reads up to 3 times if another write moved it.
- **Fund ledger** (`services/fund-ledger.service.ts`): donations grouped by goal
  category; items per category are floored, never rounded up. The ledger keys on
  the owner's id because donations are written with the owner as `merchantId`; a
  location manager never falls back to their own id.

## Configuration

None read by this module.

## Tests

`__tests__/`: `fund-ledger.spec.ts`,
`sustainability-fund-ledger.controller.spec.ts`,
`sustainability-metrics-period.controller.spec.ts`,
`carbon-balance-report-tunis-day.spec.ts`; real MongoDB:
`listing-streak.integration.spec.ts`,
`sustainability-metrics-period.integration.spec.ts`,
`sustainability-tunis-periods.integration.spec.ts`.
