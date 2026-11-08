---
status: draft
scope: backend
gate:
  pnpm --filter @foodwaste/backend check:all && pnpm --filter @foodwaste/backend
  test:db:local
---

## Intent

A past order's kg saved, CO2 and water must not change because a merchant later
edits the offer. Today the merchant sustainability figures
(`AnalyticsService.calculateSustainabilityMetrics`) read the offer's title,
description, weight, type and first category live at query time. Capture the
impact inputs on each order line when the order is created, and read only those.

## Constraints

- One calculation, in TypeScript, used at order creation and by the backfill.
  The aggregation stops parsing text; it multiplies stored numbers.
- Store the calculation's inputs and its result per line, with a methodology
  version, so a later formula change does not restate history unless a
  deliberate migration says so.
- Expand/contract: the running version must work against the migrated database
  and the migrated version against old orders (`backend-architecture.md`).
- No production data changes without the owner's go-ahead (`db:migrate:status`
  first).
- Out of scope: the separate `bagImpact` figures (1.5 kg per bag) used by admin
  analytics, the public impact numbers and the carbon report. They count bags
  and do not drift; aligning the two methods is a product decision.

## Plan (files)

1. `src/analytics/utils/item-impact.util.ts` (new): `itemImpactOf(offer)`
   returns
   `{ methodVersion, kgPerUnit, weightSource, offerType, category, multiplier, carbonPerKg, waterPerKg }`.
   Port of today's pipeline rules (weight field > description > title > category
   estimate, sanity range, multiplier for estimates only, category coefficients)
   from `constants/sustainability.constants.ts`. `weightSource`:
   `weight_field | description | title | category_estimate | legacy_estimate`.
2. `src/orders/schemas/order.schema.ts`: `items.impact` subdocument (all fields
   optional, explicit `type:` per prop).
3. `src/orders/utils/order-item-copies.util.ts` + `src/orders/order.service.ts`:
   write `items.impact` at creation from the offer already read (add
   `description`, `categories`, `type` to that projection). Every other place
   that creates orders gets the same (grep `orderModel.create`, `insertMany`).
4. `src/analytics/services/analytics.service.ts`: the pipeline sums
   `kgPerUnit x quantity x multiplier` and the stored coefficients. A line with
   no `impact` (an order written by the old version during the deploy) is
   counted with the category default and reported in a log counter, never
   re-read from the live offer.
5. Backfill migration
   `src/database/migrations/2026MMDD-NN-backfill-order-item-impact.ts` plus
   `migrations/index.ts`: batched by `_id`, only lines with no `impact`
   (idempotent, a rerun changes nothing), `weightSource: 'legacy_estimate'` and
   `basis: 'current_offer'` for every backfilled line. A rerun in the next
   release catches lines written during the deploy.
6. The moved PR B code, `.claude/work/patches/sustainability-weight-copy-read/`:
   superseded by `impact`; its three tests become cases under Tests below.

## Recovering original offer data (investigated 2026-11-08)

- No offer change history exists: no audit collection or event stores previous
  offer values (`admin-audit-log` records admin actions only).
- Order lines already keep `offerTitle` from order time, so a weight written in
  the title is recoverable. Description, weight field, type and categories are
  not: they are only on the live offer.
- Lines created after PR B carry `items.estimatedWeight` (the order-time copy).
- So the backfill uses the order-time title and copied weight where present, and
  the live offer for the rest, and marks every such line `legacy_estimate`.
  Nothing claims it is the exact historical offer.

## Tests

- Unit: `itemImpactOf` table over every OfferType x weight source x
  out-of-range, the multiplier only on estimates.
- Real MongoDB: an order created, then the offer's title, description, weight,
  type and category edited: kg, CO2 and water unchanged. A coefficient change
  under a new `methodVersion` leaves old lines alone.
- Migration (`database/__tests__`, replica set): fills only missing lines,
  second run writes nothing, a batch interrupted half way then rerun ends equal
  to one clean run, `legacy_estimate` on every backfilled line.

## Rollback

- Code: redeploy the previous version; it never reads `items.impact`, so the
  added fields are inert.
- Data: forward-only. If the backfill must be undone, a new migration unsets
  `items.impact` where `basis: 'current_offer'`; order-time lines are kept.

## Decisions

## Open questions

- Owner: show "estimated" next to figures built mostly from `legacy_estimate`
  lines?
- Non-blocking, found by the PR B review (2026-11-08): the text parse has no
  word boundary and no decimal comma. "12 galettes" reads as 12 g, "Lot de 10
  gaufres" as 10 g, "1,5 kg" as 5 kg. Since PR B a parsed weight counts as
  stated (no type multiplier), so a false match now also drops the 2.5 / 1.8.
  `itemImpactOf` should parse with a unit followed by a word boundary, read `,`
  as the decimal mark, and get a table of such titles in its unit test.
- Context: PR B removes the multiplier from stated weights, so on deploy every
  past order of an offer with a parsed weight shows less (÷2.5 surprise bag,
  ÷1.8 meal deal). That is the authorized correction, not drift; the backfill
  here records it per line.
