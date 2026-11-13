---
status: done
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

## Tasks & Acceptance

- [x] `itemImpactOf` (`analytics/utils/item-impact.util.ts`),
      `IMPACT_METHOD_VERSION = 1` in the constants; unit table over every
      OfferType x source x range (`item-impact.util.spec.ts`, incl.
      `WEIGHT_IN_TEXT_CASES`).
- [x] `items.impact` sub-schema (`order.schema.ts`, explicit types,
      `_id: false`).
- [x] Written at creation (`OrdersService.validateAndBuildOrderItems`, the only
      order write path; projection adds `description type categories`).
- [x] Pipeline reads only `items.impact`; no offer `$lookup`; a line without
      impact counts as `itemImpactOf({})` and is logged
      (`sustainability-stored-impact.integration.spec.ts`).
- [x] Offer edited after the order: kg, CO2, water unchanged
      (`order-item-offer-copy.integration.spec.ts`, real
      `OrdersService.create`).
- [x] Migration `20261108-01-backfill-order-item-impact` + registry; replica-set
      spec: fills only missing lines, rerun writes nothing, interrupted + rerun
      equals a clean run past one batch, `updatedAt` kept.
- [x] Owner: `db:migrate:status` against production (read-only), 2026-11-08:
      host `toofreshtowaste.puzhwhb.mongodb.net/toofreshtowaste` (Atlas), would
      run only `20261108-01-backfill-order-item-impact`, 0 indexes, ready.
- [x] Next release: register the same backfill under a new id to catch lines
      written by the old version during this deploy
      (`20261112-01-backfill-order-item-impact-again`, same `up`; replica-set
      case through `runMigrations`: a line written after the first run was
      recorded is filled, the earlier line is unchanged; red when the new id
      repeats the old one).

## Decisions

- 2026-11-08: the two category tables of the old pipeline (12 groups for the
  weight estimate, 5 narrower ones for carbon/water) are ported as they were,
  not unified, so no figure moves on capture. Unifying them is a methodology
  change: a new `methodVersion`, owner's call.
- 2026-11-08: `category` stores the offer's first category as written (the
  input), not the matched coefficient key; the coefficients themselves are
  stored beside it.
- 2026-11-08: a line with no impact counts as `itemImpactOf({})` (0.4 kg, one
  item, default footprint), derived from the one calculation, never from the
  live offer. Rejected: falling back to the old live read (keeps the drift this
  PR removes).
- 2026-11-08: `weightInTextKg` (the aggregation's copy of the text parse) and
  the dead `_estimateWeightWithRules` are deleted: nothing reads offer text in
  an aggregation any more.
  `.claude/work/patches/sustainability-weight-copy-read/` removed: superseded by
  `items.impact`, its three tests are cases in the order-copy and stored-impact
  specs.
- 2026-11-08: backfilled lines keep the calculation's coefficients and
  multiplier but are marked `weightSource: 'legacy_estimate'`,
  `basis: 'current_offer'` (as planned); how the weight was read is not kept for
  them.

## Open questions

- Owner: show "estimated" next to figures built mostly from `legacy_estimate`
  lines?
- Resolved in PR B (2026-11-08, owner asked): the text parse misread counts ("12
  galettes" as 12 g) and decimal commas ("1,5 kg" as 5 kg). It is now one
  pattern, `WEIGHT_IN_TEXT` in `constants/sustainability.constants.ts`, read by
  the aggregation (`utils/weight-in-text.expression.ts`) and by
  `parseWeightFromText`, held to one table
  (`test/helpers/weight-in-text-cases.ts`). `itemImpactOf` reuses
  `parseWeightFromText` and that table.
- Context: PR B removes the multiplier from stated weights, so on deploy every
  past order of an offer with a parsed weight shows less (÷2.5 surprise bag,
  ÷1.8 meal deal). That is the authorized correction, not drift; the backfill
  here records it per line.
- 2026-11-08, review wave (four lenses, one fix pass):
  - Text read with a no-break space ("2 kg", French typography) now counts as
    stated. MongoDB's `\s` did not match it, JavaScript's does; the JS reading
    is the one `parseWeightFromText` always had and is the correct one, so it
    stays, pinned in `WEIGHT_IN_TEXT_CASES`. Backfilled lines with such text
    move from estimate x multiplier to the stated weight. Rejected: narrowing
    `\s` to ASCII for strict parity (keeps a misreading).
  - "No figure moves" is only true on capture. The backfill also moves lines
    whose offer was edited (the order-time title / weight copy now wins) or
    deleted (the order's title is read), as "Recovering original offer data"
    intended.
  - The plan's "all fields optional" is the subdocument: `items.impact` itself
    is optional; inside it the calculation's fields are `required`, since only
    `itemImpactOf` writes it.
  - Backfill reads `impact: null` as missing, and an offer id that is not an
    ObjectId as a gone offer. Its write guard is
    `items.N.impact: { $not: { $type: 'object' } }`, not `null`: a null match on
    a positional path also matches through the array, which replaced an impact
    written between the read and the write (caught by the new spec case).
  - Sustainability cache key renamed (`sustainability_metrics:stored_impact`) so
    the old and new versions never serve each other's cached figures.
  - `WEIGHT_ESTIMATION_RULES.getCategoryWeight` deleted (its only caller was the
    dead `_estimateWeightWithRules`). The unknown-type multiplier is
    `OFFER_TYPE_MULTIPLIERS.specific_items`, not a literal 1. The
    `OFFER_WEIGHT_KG` / `formatOfferWeight` "form range counts as stated"
    contract moved to `item-impact.util.spec.ts`.
  - The "Resolved in PR B" open question's mention of
    `utils/weight-in-text.expression.ts` is superseded: that file is deleted, no
    aggregation reads offer text.
  - Not changed, by construction: partial or non-numeric `items.impact`
    (schema-required, written only by `itemImpactOf`), non-string offer text
    (schema `String`), `parcels_bag` estimate at x1 (same as before).
