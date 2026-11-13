# Merchant sales module

The one computation behind every merchant earnings figure. Dashboard, Payments,
Analytics and My wins (`merchant-wins/`) all read `MerchantSalesService`; none
keeps its own copy. It has no controller: `OrdersController`,
`PaymentController` and `AnalyticsService` import `MerchantSalesModule` and call
it. The rules are owned by
[`.claude/work/merchant-earnings.md`](../../../../.claude/work/merchant-earnings.md)
("Definitions"). This file says where they live in code.

## Routes

None. The callers' routes are in `orders/order.controller.ts`,
`payments/payments.controller.ts` and `analytics/`.

Service surface (`merchant-sales.service.ts`):

| Method                                                           | Returns                                                                                                          |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `summary(scope, period, now?)`                                   | `MerchantSalesSummary` for a named period                                                                        |
| `summaryForRange(scope, range, diagnosticsPeriod?, { report? })` | the same for an explicit range; `report: false` silences the integrity report                                    |
| `chart(...)`                                                     | `MerchantSalesChart` built from the same population, so slots add up to the summary; empty slots are 0           |
| `rows(...)`                                                      | one Payments tab, newest first, paged by a `${momentMs}.${orderId}` cursor; a bad cursor is 400 `INVALID_CURSOR` |
| `customersAndBags(scope, period, now?)`                          | bags and the customer split (first-time / returning) over the same orders as `summary`, for My wins              |
| `baseStages(scope, range)`, `cutoff()`                           | the shared pipeline stages and the commission cutoff, for other aggregations                                     |

Query DTOs (`dto/merchant-sales-query.dto.ts`): `period` (default `month`),
`establishmentId`, and for rows `tab`, `after`, `limit` (default 20, max 50).
Periods and tabs come from `@foodwaste/shared` (`SALES_PERIODS`: `today`, `7d`,
`30d`, `month`, `all`; `EARNINGS_TABS`: `earnings`, `refunded`, `verifying`).

## Data

No schema of its own: it aggregates `orders` (`Order` schema), reading
`merchantId`, `establishmentId`, `status`, `deliveryMode`, `paymentProvider`,
`commission` (the frozen decision), `pickedUpAt`,
`pickupDetails.actualPickupTime` and `driverPickedUpAt`. Amounts are integer
millimes.

## Jobs and events

None. One side effect: the integrity report (see Rules), deduplicated through
`CacheService.acquireOnce` and sent to Sentry.

## Rules

- **Scope** (`merchant-sales.scope.ts`): a `MERCHANT` is matched on
  `merchantId`, optionally narrowed by `establishmentId` (400 `INVALID_ID` when
  malformed); a `LOCATION_MANAGER` is pinned to their assigned establishment
  whatever the query says (`salesScopeForRequest`); any other role, or a manager
  without an assignment, is scope `none` and matches nothing. There is no "all
  orders" scope.
- **Periods** (`merchant-sales.period.ts`): resolved on the server in
  `Africa/Tunis`. `today` is hourly, `7d`, `30d` and `month` daily, `all`
  monthly. `salesSlots` fills every slot, so an empty hour, day or month is a 0
  bar.
- **Which orders count** (`merchant-sales.expressions.ts`): statuses
  `PICKED_UP`, `COMPLETED`, `DELIVERED`, `OUT_FOR_DELIVERY`, `CANCELLED`
  (`COMMISSION_COMPLETED_STATUSES`); a `REFUNDED` order goes to the `refunded`
  population. A delivery cancelled before the driver collected it has no
  commission moment and drops out.
- **Commission moment** (`COMMISSION_MOMENT_EXPR`): `driverPickedUpAt` for
  delivery, `pickedUpAt` then `pickupDetails.actualPickupTime` for pickup. Not
  `commission.appliedAt`.
- **Three cases** (`salesCaseExpr`): `CURRENT` (the order carries a commission
  decision), `LEGACY` (no decision, moment before the cutoff, split under the
  old model), `UNVERIFIED` (no decision, moment at or after the cutoff: an
  integrity failure, listed in the `verifying` tab, never estimated). The cutoff
  is exact (`>=`).
- **Payment line** (`PAYMENT_LINE_EXPR`): `online` when `paymentProvider` is
  `konnect`, else `cashDelivery` for delivery or `cashStore` for pickup.
- **Food only**: the delivery fee never enters merchant earnings.
- **JS mirror**: `merchant-sales.expressions.ts` also holds a plain-JS mirror
  for the single-order "Your earnings" row;
  `merchant-order-earnings.integration.spec.ts` drives both from the same table.
- **Integrity report** (`MerchantSalesService`): unverified orders are logged as
  an error and sent to Sentry as `MERCHANT_EARNINGS_UNVERIFIED_ORDERS`, at most
  20 order ids, once per scope and period per hour.

## Configuration

- `COMMISSION_MODEL_EFFECTIVE_AT`: the cutoff instant, ISO with an explicit
  offset. Required in production and staging (`config/env.validation.ts`); when
  unset elsewhere the model is inactive and nothing is `UNVERIFIED`.

## Tests

`__tests__/`: `merchant-sales.period.spec.ts`, `merchant-sales.scope.spec.ts`,
`merchant-sales.summarise.spec.ts`, `merchant-sales-query.dto.spec.ts`; real
MongoDB: `merchant-sales.integration.spec.ts`,
`merchant-sales.expressions.integration.spec.ts`,
`merchant-order-earnings.integration.spec.ts`,
`merchant-sales-report-dedupe.integration.spec.ts`. Callers:
`orders/__tests__/merchant-sales-controller-scope.spec.ts`,
`payments/__tests__/get-my-payments-controller-scope.spec.ts`,
`analytics/__tests__/business-metrics-earnings.integration.spec.ts`.
