# Merchant wins module

The merchant "My wins" page in one read: what selling surplus brought the shop,
from the calculations other screens already use. It computes nothing new about
money. The product rules (honest copy, no Pro gate) are in
[`.claude/work/merchant-wins-page.md`](../../../../.claude/work/merchant-wins-page.md).

## Routes

| Method | Path                                      | Roles                          | Returns                   |
| ------ | ----------------------------------------- | ------------------------------ | ------------------------- |
| GET    | `/merchant-wins?period=&establishmentId=` | `MERCHANT`, `LOCATION_MANAGER` | `MerchantWinsResponseDto` |

No `ProSubscriptionGuard`, on purpose: every merchant sees it. The query is
`MerchantSalesQueryDto` (`period` default `month`), validated strictly.

## Where each figure comes from

| Field                                         | Source                                                                                      |
| --------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `earned`, `shopValue`, `orders`, `unverified` | `MerchantSalesService.summary`: the earnings card's numbers                                 |
| `bags`, `customers`                           | `MerchantSalesService.customersAndBags`: the same orders as `earned`                        |
| `milestones`                                  | `SustainabilityService.getEsgTier`: the ESG page's tiers and its fulfilled-bag count        |
| `shopName`, `rating`                          | the establishments in scope (closed ones included, as in the sales figures)                 |
| `fund.mine`                                   | `FundLedgerService.getFundLedger`; a manager reads as the owner of the assigned shop        |
| `fund.season`                                 | `DonationsService.findCurrentStats` + distinct `merchantId` on `UserDonation`, cached 300 s |

## Data

No schema of its own. Reads `orders`, `establishments`, `userdonations`,
`donationpools` and `donationpoolsnapshots`. Writes nothing: the season reads
with `findCurrentStats`, never `getCurrentStats`, which creates a pool when none
is active.

## Jobs and events

None.

## Rules

- **Scope** is `salesScopeForRequest`: a manager is pinned to the assigned shop
  whatever `establishmentId` says; another merchant's shop gives zeros, never
  their figures.
- **Customers**: first-time = first counted order at the shops in scope falls in
  the period; for `all`, `firstTime` is customers with exactly one order and
  `returning` those with more. An order with no customer adds bags only.
- **Fund, mine**: `nextItemProgress` uses `DEFAULT_CATEGORY_PRICES`, the price
  the ledger counts whole items with. `contributed` gates the "one of N
  businesses" line on the web.
- **Partial failure**: the season or the ledger failing gives `null` for that
  part and a 200 for the page.
- **Cache**: `merchant-wins:season` holds nothing per merchant.

## Tests

`__tests__/merchant-wins.integration.spec.ts` (real MongoDB + HTTP, contract
checked against `packages/shared/openapi.json`) and `esg-tier-labels.spec.ts`
(every tier has a web label in en / fr / ar).
