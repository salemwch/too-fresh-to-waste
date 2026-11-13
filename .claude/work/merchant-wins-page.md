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
the period, otherwise returning. `new + returning = total`.

## Tasks & Acceptance

- [ ] Backend endpoint + DTO + OpenAPI regenerated. Real-MongoDB HTTP spec, red
      first: month vs all; owner (all shops / one shop) vs location manager
      (pinned); a customer whose first order was last month counts as returning,
      not new; refunded and verifying orders excluded (same as the earnings
      card); no orders -> zeros, not an error; another merchant's
      `establishmentId` -> refused.
- [ ] Customer and season-shops aggregations use indexes (`explain`), no N+1.
- [ ] Web page with the five blocks, period switch, empty / loading / error
      states; nav item + `titleKey` + namespace array; keys in en / fr / ar
      (`registration-chains.test.ts`, `used-keys`).
- [ ] Earnings card label + link.
- [ ] Tests: page renders each block from a fixture; empty state; error state;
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

## Open questions

1. (non-blocking) Are funded items actually handed out, with a record (date,
   place, photo)? If yes, a later PR adds "delivered" and photos to the
   community card. Until then the page says "funded" only.
2. (non-blocking) Exact fr / ar copy: drafted by me, owner reads the ar.
