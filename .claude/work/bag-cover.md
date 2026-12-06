---
status: done
scope: cross-app
gate:
  pnpm build:deps && pnpm --filter @foodwaste/shared test && pnpm --filter
  @foodwaste/backend check:ts && pnpm --filter @foodwaste/mobile type-check &&
  pnpm --filter @foodwaste/mobile test && pnpm --filter @foodwaste/web
  type-check && pnpm --filter @foodwaste/web check:design && pnpm knip:strict
---

## Intent

An offer with no photo never shows a grey box or an external placeholder. Every
offer card shows, in this order: the offer's own photo (`images[0]`), else the
shop's own photo (`Establishment.images[0]`), else an automatic cover drawn by
the app from the shop's type and name: look "B - Cream and ink" (owner,
2026-12-06). Nothing is stored: the offer's images stay empty.

## Constraints

- One decision function in `packages/shared` (`offerVisual`) used by web and
  mobile; one icon set (SVG path data, viewBox 0 0 24 24) for both.
- DESIGN.md first (§20): the cover is a component rule.
- Tokens only: `brand-cream` ground, `brand-green` icon (stroke 1.8, round
  caps), `primary-500` Comfortaa bold name (2 lines), Caveat type label in
  `brand-green`; Arabic sets the label in the body font.
- Card image area 4:3, radius 10, same as a photo. A photo that fails to load
  falls back to the cover.

## Tasks & Acceptance

- [x] DESIGN.md: cover component rule, Caveat and Comfortaa rules amended
- [x] shared: `offerVisual` + `establishmentTypeIcon`, table tests over every
      case and every `EstablishmentType`
- [x] backend: every route feeding an offer card carries the shop's first photo
      and type; DB specs red first; OpenAPI regenerated
- [x] mobile: `OfferCover` in the design system; `OfferCard` uses `offerVisual`;
      `PLACEHOLDER_IMAGE` removed; other offer image sites use the function
- [x] web: merchant dashboard offer / bag thumbnails use `offerVisual` + cover
- [x] tests per client: offer photo, shop photo, cover, broken URL, Arabic, RTL
- [x] gates green (see frontmatter, plus mobile `check:release-bundle`,
      `test:perf`, web `check:bundle`)

## Decisions

- 2026-12-06 Owner: fallback order offer photo > shop photo > cover; look B.
- `offerVisual` takes the URLs that failed to load and skips them, so a broken
  offer photo falls to the shop photo, then the cover - rejected: a broken photo
  straight to the cover (loses a usable shop photo).
- "First image" is `images[0]` only, as the API card's `$arrayElemAt`: an empty
  first entry is no photo, a later one is not promoted. `getEstablishmentImage`
  and `getOfferImage` now use the same `firstImageOf` (fixes their recorded
  gaps: `''` returned as a photo, a null populate threw).
- Mobile type label: a per-type `establishmentTypes.*` namespace in en/fr/ar
  (copy taken from web's `dashboard.adminShared.establishmentTypes`) - rejected:
  the 9 rail categories (a fruit shop would read "Other" under an apple).
- Mobile bundles Caveat SemiBold (subset, 142 KB) for the label - the owner's
  pick; Arabic uses `coverTypeBody` (Noto SemiBold 12).
- Web has no customer-facing offer card (bags are reserved in the app only), so
  web ships only the compact cover (dashboard thumbnails under 120px).

- Mobile search cards: `nearbyOfferToListItem` / `mapOfferSummaryToListItem`
  carry the proximity fields `establishmentImage` / `establishmentType` (offers)
  and `image` / `type` (map shops) into `establishment.image` / `.type`; an
  older API without them leaves both out and the cover reads `other` - rejected:
  `profileImage` as the shop photo (it falls back to the owner's picture).

- Backend: one aggregation expression `firstShopPhoto` (common/utils) gives the
  shop's first photo or leaves the field out (`$$REMOVE`), used by every card
  pipeline - rejected: checking it again in TypeScript per caller. The card
  keeps `profileImage` (owner picture) for compatibility; the shop photo is
  `image`. The dead `establishment.profileImage` projections in the filter,
  nearby and recommended pipelines now give `image` (the presenter never sent
  them on, so no client read them).
- Routes carrying image + type: GET /offers (plain, establishmentTypes,
  lat/lng), /offers/establishment/:id, my-offers, pickup-today/tomorrow,
  featured, urgent, expiring, nearby, recommended, GET /offers/:id, GET
  /favorites, POST /proximity-search/offers; map-establishments gets `image`.
  `offer-card-shop-photo.integration.spec.ts`: 10 of 14 red on the old code.
- 2026-12-06 gates: build:deps, shared test, backend check:all (after the
  revalidation spec fix below), DB specs (new spec, favorites, geolocation), web
  type-check / jest / check:design / build, mobile type-check / jest /
  check:release-bundle, check:lockfile, knip:strict - all green. `test:perf` and
  web `check:bundle`: run by the implementing agents, not rerun.
- `store-page-revalidation.service.spec.ts` failed once under the full run: a
  300 ms timeout made a slow local answer a retry, so one request became two.
  The tests now use the real 5 s timeout; only the hang case sets 300 ms.

## Open questions

Non-blocking, outside this change (noticed by the backend agent, not
reproduced):

- Redis-cached discovery pages (featured, urgent, expiring) carry no image /
  type until their TTL runs out after the deploy; the apps draw the cover
  meanwhile.
- Order create and its idempotent replay populate the shop without `images`, so
  a fresh order card shows the cover until the order is fetched again.
- `my-offers/shortcuts` has its own card mapper, not checked for the shop photo.
- `POST /proximity-search/map-establishments` documents no response schema, so
  its `image` is not contract-checked.
- Favourited-establishment ids may reach an aggregate `$in` as strings against
  ObjectId (suspected never to match; not reproduced).
