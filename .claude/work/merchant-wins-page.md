---
status: in-progress
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:all && pnpm --filter @foodwaste/web
  type-check && pnpm --filter @foodwaste/web test && pnpm --filter
  @foodwaste/web check:design
---

## Intent

Merchants should feel the platform makes them win, in plain words, with every
number true. A new "My wins" tab, open to every merchant (not behind Pro), shows
in one screen: the money food headed for the bin brought in (against 0), the
shop value of that food at their own prices, that no commission ever left their
pocket, the customers it won them, their next milestone, and what the community
fund bought this season with their shop counted in it. Owner chose concept A
("scoreboard") with concept B's handwritten opening line on 2026-11-13 (preview:
`%TEMP%\merchant-wins-preview\index.html`).

## Constraints

- **Every figure is true and matches the till.** "Earnings" is only money the
  merchant received. The price before discount is shown as "shop value of the
  food you saved", never as earnings or as a loss avoided (owner, 2026-11-13).
- **Merchant copy rule** (`merchant_pricing_copy_rule` memory): "Commission paid
  from your pocket: TND 0" and "you keep 100% of every bag's price" are true;
  never "free", never "0 commission" (the 19% exists, taken in food). Merchants
  pay a subscription, so never "TND 0 out of pocket" in general.
- **Fund copy:** "your sales funded", never "you donated" (the money is 0.95% of
  the subtotal, from the platform's margin). The fund share of one shop is small
  (a t-shirt is 10 TND of fund money, about 1,050 TND of sales), so the headline
  is what all shops funded this season, and the merchant's own part is shown as
  items funded plus progress toward the next one. "Funded", never "delivered" or
  "a child finished school because of you", until a delivery record exists (open
  question 1).
- "New customers" means a customer whose first fulfilled order at this shop
  falls in the period ("ordered from you for the first time"). Never "found you
  through us": we cannot know they did not know the shop.
- Same population and scope as the dashboard earnings card:
  `MerchantSalesService` (`summary`), `salesScopeForRequest` (a location manager
  is pinned to the assigned shop; an owner sees all shops or one via
  `establishmentId`). Tunis time periods (`SALES_PERIODS`).
- One request for the page (performance rule 3). `staleTime` on the query.
- DESIGN.md tokens only; Caveat annotation face for the one handwritten line
  (§13.13); gold on the teal card, `#017C6E` on light (§2.2); `tabular-nums` on
  every figure; no em dash. Empty, loading (skeleton after 300 ms) and error
  states. en / fr / ar with RTL.
- Web only: the mobile app has no merchant screens.

## Design

### Page (`/merchant/wins`, sidebar "My wins", every merchant role)

Top to bottom, period switch "This month" (`month`) / "Since you joined" (`all`)
at the top; milestones and the community card ignore it (always all time /
current season).

1. Handwritten line: "Bravo, {shopName} - this month you gave {bags} bags a
   second chance" (all time: "...since you joined you gave...").
2. Hero: "Food that was headed for the bin became **TND {earned}** in your till.
   Without selling it, it would have brought TND 0."
3. Three tiles: shop value of the food you saved (`originalValue`, "{bags} bags,
   at your normal prices"); commission paid from your pocket TND 0 ("We take our
   19% in food on later orders, never in cash. You keep 100% of every bag's
   price."); customers won (total, new, came back, average rating).
4. Milestones: the existing ESG tiers (`SustainabilityService` tiers, 0 / 50 /
   150 / 300 / 500 bags) as badges, reached ones filled, the next dashed, and
   "{n} bags to {nextTier}" with a progress bar. At the last tier: "You reached
   Légende" and no bar.
5. Community card (dark teal): "This season, our shops' sales funded {count}
   {items} for {beneficiaries}." plus "Your shop is one of the {shops} shops
   behind it." and the goal order (t-shirts, trousers, shoes, school kits,
   medicine for elderly people). Then "Your sales so far: {n} {items} funded,
   the next one {p}% closer" with a bar.

Empty state (no fulfilled order yet): the hero says "Your first sale starts
this", tiles hidden, milestones and the community card still shown.

### Dashboard

- The earnings card's "Paid off by settlement orders" becomes "Already taken in
  food on your orders" (en / fr / ar) and the card links to "See my wins".

### Backend: `GET /merchant-wins?period=&establishmentId=`

One endpoint, merchant roles only, response DTO documented for the OpenAPI
contract (`assertFetchContract` in its HTTP spec). It composes, it does not
recompute:

| Field                                        | Source                                                           |
| -------------------------------------------- | ---------------------------------------------------------------- |
| `earned`, `shopValue`, `orders`              | `MerchantSalesService.summary` (`total.earned`, `originalValue`) |
| `bags`                                       | the sustainability bags count, same scope and range              |
| `customers.{total,new,returning}`            | **new** aggregation over the same order population               |
| `rating.{average,count}`                     | establishments in scope, weighted by review count                |
| `milestones.{current,next,bagsToNext,tiers}` | `SustainabilityService` tier (all time)                          |
| `fund.mine.{items,totalItems,progress}`      | the fund ledger (merchant), progress in the current category     |
| `fund.season.{category,items,shops}`         | current donation pool + **new** distinct-establishment count     |

`customers`: group the period's fulfilled orders by `customerId`; a customer is
new when their first fulfilled order at the shops in scope (all time) is inside
the period, otherwise returning. `new + returning = total`. For `all`, every
customer is new by that rule, so `returning` means "ordered from you more than
once".

## Plan

Lean: interfaces and test cases here, no code (owner's lean-process rule).

**Backend - new module `src/merchant-wins/`** (relative imports only):

- `merchant-wins.module.ts`: imports `MerchantSalesModule`,
  `SustainabilityModule`, `DonationsModule` (its `MongooseModule` export gives
  `UserDonation` and the pool models), `MongooseModule.forFeature` for `Order`
  and `Establishment`. Registered in `app.module.ts`.
- `merchant-wins.controller.ts`: `@Controller('merchant-wins')`,
  `@UseGuards(JwtAuthGuard, RolesGuard)`, `@Roles(MERCHANT, LOCATION_MANAGER)`,
  **no** `ProSubscriptionGuard`. `GET /` with `MerchantSalesQueryDto` (`period`
  default `month`, `establishmentId`) and
  `salesScopeForRequest(req.user, query.establishmentId)`.
- `merchant-wins.service.ts`:
  `wins(scope, period, requester): Promise<MerchantWinsResponseDto>`, the reads
  run in parallel (`Promise.all`):
  - `MerchantSalesService.summary(scope, period)` -> `earned`, `shopValue`
    (`total.originalValue`), `orders`, `currency`.
  - `customersAndBags(scope, range)`: one aggregation on
    `MerchantSalesService.baseStages(scope, { from: null, to })`, matched to
    `_population: 'earnings'`, grouped by `customerId` with first moment, orders
    in range and bags in range (`$sum` of `items.quantity` when the moment is in
    range). Bags therefore count exactly the orders the earnings count.
  - `SustainabilityService.getEsgTier(scope)` -> milestones.
  - fund mine: `FundLedgerService.getFundLedger(ownerId, establishmentId)`; a
    location manager reads as the owner of the assigned shop
    (`resolveEstablishmentOwnerId`); no owner -> `fund.mine: null` (the card
    hides that line), never a 404 for the whole page.
  - fund season: `DonationsService.getCurrentStats()` (`categoryProgress`,
    `activeGoalCategory`) +
    `UserDonation.distinct('establishmentId', { donationPoolId, isDeleted: { $ne: true } })`
    count. No active pool -> `fund.season: null`.
  - rating: `Establishment.find(scope)`
    `.select('averageRating totalReviews').lean()`, average weighted by
    `totalReviews`, `null` when no review.
  - `shopName` for the opening line: the scoped establishment's name when one,
    otherwise the owner's business name (the first establishment's name when
    they own exactly one, else null and the line says "Bravo").
- `dto/merchant-wins-response.dto.ts`: classes with explicit `@ApiProperty`
  types (`api-property-types.spec.ts`), nested DTOs for customers, rating,
  milestones, fund. `openapi.json` + generated types regenerated; web uses
  `ApiSchemas['MerchantWinsResponseDto']`, no hand-written type.

**Web:**

- `services/dashboard.service.ts`: `getMerchantWins(period, estId)`.
- `hooks/use-merchant-wins.ts`: `useMerchantWins(period)`, key in
  `dashboardKeys`, `staleTime` 60 s, active establishment from `useAuthStore`.
- `components/dashboard/merchant/wins/`: `wins-page.tsx` (period switch, states)
  and one file per block: `wins-hero.tsx`, `wins-tiles.tsx`,
  `wins-milestones.tsx`, `wins-community.tsx`.
- `app/[locale]/(merchant)/merchant/wins/page.tsx` (no `ProGate`).
- `config/navigation.config.ts`: `titleKey: 'wins'`, `href: '/merchant/wins'`,
  both roles, placed first after the dashboard.
- Copy under `dashboard.merchantWins` (namespace `dashboard` is already in
  `MERCHANT_NAMESPACES`) and `dashboard.nav.wins`, en / fr / ar.
- `earnings-card.tsx`: new `commission.settled` copy + "See my wins" link.

**Backend test cases (real MongoDB, HTTP, red first):**

1. month: earned / shopValue equal the summary's for the same seed.
2. bags count only earnings orders in range (refunded, verifying, pending
   excluded).
3. customers: first order last month + one this month -> returning; first order
   this month (two orders) -> new, counted once; `new + returning = total`.
4. `all`: returning = customers with 2+ orders.
5. owner with two shops: all vs `establishmentId` of one.
6. location manager: pinned to the assigned shop whatever `establishmentId`
   says; fund mine read as the owner.
7. another merchant's `establishmentId`: zeros, `rating: null`, never their
   figures.
8. no orders: zeros, milestones at Apprenti, no error.
9. no active pool: `fund.season: null`. Season shops counts distinct shops.
10. a merchant without Pro gets 200 (no Pro guard). Consumer / driver -> 403.
11. `assertFetchContract` on the 200 body.

## Tasks & Acceptance

- [x] Backend endpoint + DTO + OpenAPI regenerated, cases 1-11 above.
- [x] Customer and season-shops aggregations use indexes (`explain`), no N+1.
- [x] Web page with the five blocks, period switch, empty / loading / error
      states; nav item + `titleKey` + namespace array; keys in en / fr / ar
      (`registration-chains.test.ts`, `used-keys`).
- [x] Earnings card label + link.
- [x] Tests: page renders each block from a fixture; empty state; error state;
      last tier has no bar; ar renders RTL.
- [ ] Gate + `check:bundle` (new route) + adversarial lenses.

## Decisions

- 2026-11-13 (owner): price before discount = "shop value of the food you
  saved", not earnings. Rejected: "you would lose X" at full price (overstates
  the loss: unsold food brings 0, and the merchant knows his till).
- 2026-11-13 (owner): a new tab open to every merchant, not Pro-gated, plus a
  link from the dashboard. Rejected: dashboard card only (no room), inside Pro
  Analytics (hides it from the merchants most likely to leave).
- 2026-11-13 (owner): concept A + B's opening line. Rejected: B alone (long
  sentences x3 languages), C (less room for the community).
- 2026-11-13: milestones reuse the existing ESG tiers instead of new badges, so
  the shop has one ladder, not two.
- 2026-11-13: the community headline is the season total across shops, the
  shop's own share shown as progress. Reason: one shop's share is usually less
  than one item a month; "your sales funded 4 school kits" would be false.
- 2026-11-13: the greeting is in the heading face (`font-heading`), not the
  handwritten one. Reason: DESIGN.md §13.13 keeps `font-annotation` to the
  marketing annotation, never dashboards.
- 2026-11-13: "businesses whose sales feed this fund" counts distinct
  `merchantId` on all non-deleted `UserDonation` rows, not per pool as the plan
  said. Reason: the copy says "feed this fund", not "this season", so the
  all-time count is the true one. The items line stays "this season" (the pool
  snapshots reset each season).
- 2026-11-13: the season block (pool stats + business count) is cached 300 s
  under `merchant-wins:season`, the same for every merchant; a failed read gives
  `fund.season: null`, the page says the figures are unavailable and the rest
  still renders.
- 2026-11-13: tier labels are built at runtime (`tiers.${name}`), so the backend
  `esg-tier-labels.spec.ts` holds the en / fr / ar keys to the exported
  `ESG_TIERS` names; the used-keys checks cannot see a runtime key.
- 2026-11-13 (review wave, four lenses run once): the season reads with a new
  read-only `DonationsService.findCurrentStats()` (null with no active pool).
  Reason: `getCurrentStats()` creates a season-1 pool when none is active, so a
  merchant opening the page during a season awaiting approval would have started
  one. A failed ledger read now gives `fund.mine: null`, not a 500.
- 2026-11-13: next-item progress uses `DEFAULT_CATEGORY_PRICES`, the price the
  ledger counts whole items with, not the admin-editable snapshot price, so the
  item count and the bar never disagree.
- 2026-11-13: `unverified` (orders still being verified) is in the response; the
  hero says they are being checked instead of only "no sale".
- 2026-11-13: `mine.contributed` gates "your business is one of N"; a shop that
  has not fed the fund reads "the sales of N businesses feed this fund", and the
  line is hidden at 0. Arabic says "تاجر" (merchant), not "محل" (shop): the
  count is merchant accounts.
- 2026-11-13: for `all`, `firstTime` is customers with exactly one order and the
  web says "ordered from you once"; a customer line with 0 is hidden.
- 2026-11-13: shops for the name and rating include closed ones, as the sales
  figures beside them do.
- 2026-11-13 (kept, not changed): greeting bags count the orders the earnings
  count (paid for, incl. OUT_FOR_DELIVERY and deliveries cancelled after the
  driver collected); milestones keep the ESG page's fulfilled-bag count, so the
  ladder matches the ESG page. The two can differ by those edge orders. A
  customer whose earlier orders were all refunded counts as first-time. The
  earnings card link opens on `month` whatever the card's period; the page shows
  its own switch. `Intl.ListFormat` has no fallback (baseline since 2021).

- 2026-11-13 (measured): the customer aggregation opens with the earnings
  summary's `$match` (`merchantId` / `establishmentId` + `status`), served by
  `{merchantId,status,createdAt}` / `{establishmentId,status,createdAt}`. The
  business count (`distinct merchantId`, `isDeleted $ne true`) is FETCH > IXSCAN
  over every live donation: 20,000 rows, 23 ms locally, and a
  `{merchantId, isDeleted}` index did not change the plan (`$ne`). Kept: one
  shared read per 5 minutes. Revisit past ~500k donations (keep a count on the
  pool, or an equality filter with that index).
- 2026-11-13: the real-MongoDB run found the spec's pool fixture stored
  `'ACTIVE'` (the value is `'active'`): the old `getCurrentStats` had been
  creating a fresh pool and hiding it. The fixture uses the enum now.
- 2026-11-13: nullable nested objects (`rating`, `fund.mine`, `fund.season`) are
  inline schemas via the shared `common/dto/nullable-object.ts` (moved out of
  the driver report DTO, its first user): `{ nullable, allOf: [$ref] }` still
  checks `null` against the object, so the contract check refused it.

## Open questions

1. (non-blocking) Are funded items actually handed out, with a record (date,
   place, photo)? If yes, a later PR adds "delivered" and photos to the
   community card. Until then the page says "funded" only. Found while building:
   `DonationPool.distributionHistory` (`beneficiaryOrganization`,
   `distributedAt`) already exists, so a "delivered" line has a data source once
   admins record hand-outs there.
2. (non-blocking) Exact fr / ar copy: drafted by me, owner reads the ar.
3. (non-blocking, outside this PR) The public `GET /donations/stats` and the
   admin stats call `getCurrentStats()`, which creates a season-1 pool when none
   is active, including while a season waits for admin approval. Should a read
   ever create a pool? Recorded in `open-work-2026-11-12.md`.
