---
status: draft
scope: backend
gate:
  pnpm --filter @foodwaste/backend check:all && pnpm --filter @foodwaste/backend
  test:db:local
---

## Intent

Lifetime sales and revenue statistics come from the orders, not from
`offer.soldQuantity`. That counter is reset to 0 by reactivation
(`OffersService.reactivateOffer`), only ever goes up (`moveReservedToSold`, at
pickup or driver pickup), is never lowered by a refund, and revenue is computed
from it times today's price. Quantity and revenue are counted separately, from
order lines at their order-time prices. Read-only: settlement, commission and
the ledgers are not touched.

## Counting rules (one definition, reused)

Built on `merchant-sales/merchant-sales.expressions.ts` (`salesBaseStages`,
`COMMISSION_MOMENT_EXPR`), so the statistics agree with the merchant's earnings
page. Dated at the commission moment (pickup, or driver pickup for delivery).

| Order                                                                                    | Fulfilled quantity                 | Net revenue | Own line                         |
| ---------------------------------------------------------------------------------------- | ---------------------------------- | ----------- | -------------------------------- |
| picked_up, completed, delivered, out_for_delivery                                        | yes                                | yes         | -                                |
| delivery cancelled after the driver collected it (has a moment)                          | yes                                | yes         | -                                |
| paid or held, not yet collected (reserved, confirmed, ready_for_pickup, driver_assigned) | no                                 | no          | "in progress"                    |
| cancelled before pickup (no moment)                                                      | no                                 | no          | "cancelled"                      |
| expired                                                                                  | no                                 | no          | "expired"                        |
| refunded (status `refunded`, full)                                                       | no                                 | no          | "refunded" (quantity and amount) |
| partially refunded                                                                       | owner decision, see Open questions |             |                                  |

- Quantity: `sum(items.quantity)`. Revenue: `sum(items.totalPrice)` (food,
  order-time price), in integer millimes; delivery fees are not revenue here.
- A refund before completion has no moment and appears only as refunded.

## Plan (files)

1. `src/merchant-sales/merchant-sales.expressions.ts`: export one
   `salesLineStages(scope, range)`: `salesBaseStages`, `$unwind: '$items'`,
   per-line quantity and millimes, and the bucket of the table above. One
   source; the earnings summary is not changed.
2. `src/offers/offers.service.ts` `getMerchantPricingStats` and
   `getZonePricingStats`: sold quantity and revenue from step 1. The fill rate
   of a sale window may stay on the offer counters (per-window by design).
3. `src/admin/services/offer-management.service.ts` `getStats`: total sold and
   revenue from step 1 (today `soldQuantity x pricing.discountedPrice`).
4. `src/admin/services/admin-analytics.service.ts`:
   - `getMostPopularCategories`: join on `items.offerId` (today a top-level
     `offerId` that orders do not have), real order states, and the category of
     the line at order time (`items.impact.category` from the historical
     sustainability PR; until then the live offer's, labelled as such).
   - `getOfferAnalytics`: drop the `status: 'sold'` count (no such offer
     status); sold offers come from step 1.
5. Response DTOs and `openapi.json` only if a field is added (the "in progress",
   "cancelled", "expired", "refunded" lines).

## Tests (real MongoDB)

- One `describe.each` table of orders, one per row above (pickup and delivery
  variants), driving every reader of step 1: quantity and revenue per bucket.
- Reactivate an offer after sales: lifetime quantity and revenue unchanged.
- Edit the price after sales: revenue unchanged.
- Refund a fulfilled order: leaves sold, appears in refunded.
- Category stats: two offers in different categories, joined through
  `items.offerId`; a category edit after the sale does not move the sale.
- Settlement untouched: the commission and ledger documents before and after a
  stats call are equal.

## Decisions

- 2026-12-07 - Owner: build it (`close-open-work.md`, Wave 4). The
  partial-refund question below is asked when this work starts.

## Open questions

- Blocking, owner: **partial refunds.** No code path issues one today:
  `RefundService.processFullRefund` is the only refund writer, admin refunds set
  the order to `refunded` in full (`order-management.service.ts`), and
  `PaymentStatus.PARTIALLY_REFUNDED` exists in the enum but nothing writes it.
  Options: (a) treat it as fulfilled, revenue net of `payment.refundedAmount`
  spread over the lines by value; (b) exclude it until a partial-refund flow
  exists and show it in its own line. Recommended: (b), since there is no rule
  to mirror yet.
- Depends on: `historical-sustainability-integrity.md` for the order-time
  category (`items.impact.category`).
