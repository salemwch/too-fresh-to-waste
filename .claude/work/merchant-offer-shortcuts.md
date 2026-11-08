---
status: done
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:all; pnpm --filter @foodwaste/web
  type-check; pnpm --filter @foodwaste/web test; pnpm --filter @foodwaste/web
  check:design; full test:db:local
---

## Intent

A merchant finds a familiar offer and publishes it again with the least effort,
without learning a new workflow. Two PRs:

- **PR A:** search that covers every offer.
- **PR B:** "Your usual offers", a reviewed "Repeat yesterday", one Tunisia
  clock for merchant dates, and order-history safeguards.

No grouping and no automatic publication.

## Verified repository facts (2026-11-07)

### Offers and reactivation

1. **Search only covers the loaded page.** The Offers page loads 10 offers
   (`apps/web/src/components/dashboard/merchant/offers-page.tsx:44`) and filters
   and sorts them in the browser (`offers-page.tsx:641-670`). The request sends
   only `page`, `limit`, `status` and `establishmentId`
   (`apps/web/src/services/dashboard.service.ts:119`).
2. **The server side already exists.** `GET /offers/my-offers`
   (`offers.controller.ts:467`) calls `findMyOffers` (`offers.service.ts:1912`).
   - That resolves the shops: owned shops for a merchant, the assigned shop for
     a location manager. A shop the caller does not own yields nothing.
   - It then calls `findAll`, which already has an escaped words search
     (`buildWordsSearch`, `regex-security.util.ts`, `:884`), `type`, whitelisted
     `sortBy` / `sortOrder`, and excludes deleted offers (`:839`).
   - None of these are passed through today.
   - `status` reaches the query **unvalidated** (`@Query('status')` is a plain
     string).
   - The sort has no tie-breaker, so pagination is not stable across equal
     `createdAt` values.
3. **Reactivation reuses the same `_id`** (`offers.service.ts:3574`).
   - It is guarded on the stored status and `NO_RESERVATIONS`
     (`offer-status-machine.util.ts:113`): a second reactivation is refused with
     `OFFER_CANNOT_REACTIVATE`, and open reservations with
     `OFFER_HAS_RESERVATIONS`.
   - It checks ownership, approval and subscription (`:3456`, `TRIAL_EXPIRED`).
4. **Publication data.**
   - `publishedAt` is stamped on each publication (`:1750`).
   - `comeback.seq` counts each return to sale after the offer ended by time or
     stock, through reactivation or an edit (`orderable.util.ts:113,158`,
     `offer.schema.ts:276,424-441`).
   - A cancelled offer brought back is not counted.

### Order history integrity

5. **Money is copied onto the order at creation and never recomputed from the
   offer:**
   - title: `items.offerTitle`;
   - unit price, original price, discount, line total: `items.*`;
   - `pricing.subtotal`, `pricing.total`, `paymentDetails.amount`;
   - pickup slot and `expiresAt`;
   - order number, QR code and pickup code.

   Sources: `orders/order.service.ts:544-643, 2593-2608`, schema 116-180.

6. **Everything downstream reads only the order:**
   - Settlement (`confirmPickup` 1650/1695 → `CommissionService`, payout
     ledger).
   - Konnect payments (`konnect-order.service.ts`).
   - Refunds (Payment document, `order.pricing`).
   - Donations (`order.pricing.subtotal`).
   - Order expiry and the pickup-code check (`order.expiresAt`).
7. **Stock release cannot corrupt a reactivated offer.** Orders that have not
   ended hold `reservedQuantity`. Reactivation is refused while it is above
   zero, and every release runs once, after a status-filtered claim. Test:
   `test/flows/offer-counts-integrity.integration.spec.ts` 355-444.
8. **Values still read live from the offer** (`buildItemsOfferLookup`,
   `order.service.ts:2413-2461`):
   - **Offer images on past order cards**
     (`packages/shared/src/utils/order.utils.ts:33`). Display only.
   - **`estimatedWeight` and `categories` in the sustainability stats**
     (`analytics.service.ts:777-807`). Editing the weight restates the kg saved
     for old orders.
   - **Admin "top offers"** (`establishment-management.service.ts:1060`) takes
     `$first` of the copied price. Old and new prices share one row; the revenue
     sums are correct.
   - **Merchant pricing stats and admin category stats** sum
     `offer.soldQuantity` (`offers.service.ts:4399-4605`,
     `admin-analytics.service.ts:1026`). Reactivation resets it, so earlier
     publications' sales leave those statistics. Order revenue is unaffected.
9. **No test** asserts that an order's title, price, totals, `expiresAt` or
   image survive an offer edit or reactivation.

### Clock

10. **Merchant date entry uses the browser clock.**
    - `ReactivateModal` and `surprise-bag-panel.tsx` (offer creation) build
      times with `getHours()` / `setHours()` and `toISOString()`
      (`offers-page.tsx:93-110, 250-270`,
      `surprise-bag-panel.tsx:64-120, 433-477`, `reactivate-window.ts:73`).
    - The reactivate modal sends the browser's zone; the create panel sends
      `Africa/Tunis`. Both send a `Z` instant, which `TimezoneUtil.toUTC` takes
      as it is (`timezone.util.ts:56-67`).
    - So a browser outside Tunisia time publishes the wrong window. Tunisia has
      no daylight saving time; Europe does.

### Query plans

11. **Measured with `explain("executionStats")`** on a scratch local database:
    50,000 offers, one shop with 5,000 (about 4.5 years at 3 a day), the
    production index set copied from the schema. Script:
    `scratchpad/explain/explain-offers.js`.

| Query                                  | Plan                                             | Keys / docs   | ms  |
| -------------------------------------- | ------------------------------------------------ | ------------- | --- |
| search, newest, page 1                 | IXSCAN `establishmentId_createdAt`, no sort      | 121 / 121     | 8   |
| search, newest + `_id` tie-break       | IXSCAN `establishmentId_status` + in-memory SORT | 5,000 / 5,000 | 47  |
| search, rare word (whole shop)         | IXSCAN `establishmentId_createdAt`               | 5,000 / 5,000 | 45  |
| search + status                        | IXSCAN `establishmentId_status_createdAt`        | 154 / 154     | 5   |
| search + sort by price                 | in-memory SORT                                   | 5,000 / 5,000 | 58  |
| no search, page 50                     | IXSCAN + SKIP                                    | 506 / 506     | 4   |
| usual, recency by `publishedAt`        | IXSCAN `establishmentId_status` + SORT           | 3,336 / 3,335 | 60  |
| **usual, recency by `availableUntil`** | IXSCAN `establishment_active_window` + SORT      | 66 / 63       | 2   |
| yesterday (window overlap)             | IXSCAN `establishment_active_window` + SORT      | 14 / 3        | 1   |

The worst shop is bounded at about 60 ms, and a typical shop (about 150 offers)
reads a few dozen documents. **No new index is justified.** Revisit
`{establishmentId, createdAt, _id}` only if a single shop passes about 20,000
offers.

## Assumptions (not verified)

- **Merchants reuse offers through Reactivate**, so copies are rare and grouping
  is not needed. To confirm, run a read-only production count with the owner's
  approval.
- **The busiest shop stays near 5,000 offers** over the next year.

## PR A - server-side search (authorized)

### Backend

- **New `offers/DTO/my-offers-query.dto.ts`**, applied with
  `@Query(strictValidation())`. Fields:
  - `status`: `IsEnum(OfferStatus)` (closes the unvalidated `status`);
  - `search`: string, trimmed, 1-100 characters;
  - `type`: `IsEnum(OfferType)`;
  - `sortBy`: `IsEnum(OfferSortField)`;
  - `sortOrder`: `IsIn(['asc', 'desc'])`;
  - `page`, `limit` and `establishmentId`: validators only, so the strict pipe
    accepts them. They stay validated by `ParseIntPipe` and `@ObjectIdQuery`, so
    an invalid id still answers `INVALID_ID`.
  - Any other parameter: 400.
- **`findMyOffers(viewer, page, limit, filters, establishmentId)`.** The shop
  resolution is unchanged. The filters are passed into the existing `findAll`.
- **Stable order.** On the merchant path only (`workedOnEstablishments` given),
  `findAll` adds `_id` as the last sort key, in the same direction as the
  primary key. That costs an in-memory sort, bounded by one merchant's offers
  (47 ms at 5,000). The public feed is unchanged.

### Web

- **`dashboard.service.ts` `getMerchantOffers`** takes
  `{ search, type, sortBy, sortOrder }`, sent with a conditional spread.
- **`useMerchantOffersFiltered`.** The filters join the React Query key, and
  `placeholderData` keeps the previous page on screen.
- **`offers-page.tsx`:**
  - remove the client filter and sort;
  - search waits 300 ms;
  - any filter change goes back to page 1;
  - the sort options map to `sortBy` / `sortOrder`.

  Status tab counts stay as totals per status.

### Tests

**Backend, real MongoDB over HTTP**
(`offers/__tests__/my-offers-search.integration.spec.ts`):

- the match is on page 2 and is found from page 1, with `total` = 1;
- a matching offer of another merchant is never returned;
- a location manager gets only the assigned shop;
- a multi-shop owner gets both shops, and `establishmentId` narrows to one;
- `status` + `search`, `type`, and `sortBy=pricing.discountedPrice` (ascending
  and descending) work;
- a search with regex characters (`a+(b`, `.*`, `\`) answers 200 and matches
  literally;
- 101 characters, an unknown `status`, `sortBy`, `sortOrder` or `type`, and an
  unknown parameter all answer 400;
- equal `createdAt` values paged 1 by 1 return every offer exactly once;
- `assertFetchContract` passes on the route.

**Web:**

- typing sends `search` after the debounce and resets to page 1;
- the search, type and sort are in the query key (a change triggers a request
  with them);
- an offer the server returns on a search is shown, with no client filter hiding
  it.

## PR B - shortcuts, Repeat yesterday, Tunisia clock (follows this plan)

### Tunisia clock (the backend stays authoritative)

- **New `apps/web/src/lib/tunis-clock.ts`:**
  - `tunisNow(now)` returns the Tunisia calendar date and minute of day, via
    `Intl.DateTimeFormat` with `timeZone: 'Africa/Tunis'`;
  - `tunisWallTime(day, 'HH:MM', overflow, now)` returns `YYYY-MM-DDTHH:MM:00`
    with **no offset**;
  - there is no hardcoded UTC offset.
- **The reactivate modal, the create panel and the Repeat modal:**
  - all read "now" and "today" from `tunisNow`;
  - all send wall-clock strings with `timezone: 'Africa/Tunis'`;
  - "now" stays a real instant.

  The server converts with Luxon (`TimezoneUtil.toUTC`), as it already does.

- **Backend:** `ReactivateOfferDto.timezone` and `CreateOfferDto.timezone` get
  `@IsTimeZone()`, so an invalid zone answers 400 rather than throwing inside
  Luxon (a 500 today).
- **Tests:**
  - Tunisia 23:59, 00:00 and 00:30;
  - a window from 22:00 to 00:00 (crossing midnight);
  - instants where the browser's date differs from Tunisia's: 23:30Z is 00:30
    the next day in Tunisia, and New York is still on the previous day;
  - a process run under `TZ=America/New_York` and `TZ=Asia/Tokyo`;
  - backend: the "yesterday" window at the Tunisia midnight boundary.

### Order history safeguards

- **Regression tests (real MongoDB):** a completed order and a pending order
  exist; the offer is edited (title, price, image), then ended and reactivated.
  Each order's items, pricing, payment amount, commission or settlement fields,
  `expiresAt` and pickup code must be unchanged, and the completed order's
  settlement row must be unchanged.
- **Copy the image and weight at order creation:** `items.offerImage` and
  `items.estimatedWeight`.
  - Order cards prefer the image copy, and fall back to the live offer for
    orders that predate it. The sustainability read of the weight copy moved to
    `historical-sustainability-integrity.md` (Decision 2026-11-08).
  - No migration: the fallback covers existing orders.
- **The `soldQuantity`-based merchant and admin statistics** move to order
  counts in a separate PR. That is an open question for the owner, because it
  changes reported numbers. It is not a money or settlement risk.

### Your usual offers

- **Candidates:** offers that are not deleted, can be reactivated now (expired,
  sold out, or active past their window; **cancelled is excluded**), have
  `comeback.seq ≥ 1`, and whose last window ended within 30 days
  (`availableUntil`; see the plan table above).
- **Ranking:** `comeback.seq` highest first. Ties go to the most recent
  `availableUntil`, then `_id`.
  - An offer with no comeback is **never** a usual offer. It has not been reused
    yet, and if it ran yesterday it appears in "Repeat yesterday".
  - One comeback is enough to qualify.
- **Size:** at most `USUAL_OFFERS_MAX = 4`. This is one backend constant; the
  web renders whatever arrives.

### Repeat yesterday

- **Yesterday's offers:** not deleted, not drafts, with a window that overlapped
  the previous Tunisia day (computed with Luxon, `Africa/Tunis`).
  - Sorted by `availableFrom`, then `_id`.
  - Capped at `YESTERDAY_OFFERS_MAX = 50`, with `truncated: true` beyond that.
- **Each row** carries `repeatable: 'yes' | 'on_sale' | 'collecting'`, from the
  same judgement reactivation uses.
- **Modal:**
  - each row shows its own quantity, price and pickup window: today, from now
    until `deriveUntilFromOffer` in Tunisia time;
  - quantity and time are editable in the row; price through **Edit** (the
    existing single modal);
  - the summary lists the selected offers, each with its quantity and window,
    and the total bag count. It never implies a shared window.
- **Publishing:**
  - Sequential calls to the existing `PATCH /offers/:id/reactivate`.
  - A row that succeeded is locked.
  - After a timeout or network error, nothing is retried blindly. The shortcuts
    and the offer are refetched:
    - an offer now on sale with the requested window counts as published;
    - anything else stays failed and can be retried.
  - An `OFFER_CANNOT_REACTIVATE` answer is reconciled the same way.

### Endpoint and safeguards

- **`GET /offers/my-offers/shortcuts?establishmentId=`** returns
  `{ usual, yesterday, truncated }`.
  - Two path segments, so it cannot match `GET /offers/:id`. A test asserts 200,
    not `INVALID_ID`.
  - Same guards and roles as `my-offers`, and the same shop resolution,
    extracted into one private method that both routes use.
  - Each card carries the shop name for owners of several shops.
  - Strict query DTO.
- **Pure functions** in `offers/utils/offer-shortcuts.util.ts` (the candidate
  rule, ranking and Tunisia day window), unit-tested over every `OfferStatus`.

### Tests

**Backend, real MongoDB:**

- ranking (seq 0 excluded, ties by `availableUntil`, then `_id`);
- the 30-day cut;
- cancelled, deleted and draft offers excluded;
- the 50 cap and `truncated`;
- the Tunisia midnight window;
- `repeatable` for on sale, collecting and ended;
- scoping for a location manager, a multi-shop owner, and another merchant;
- the route does not collide with `:id`;
- the contract check;
- the order-history regression tests above.

**Web:**

- Repeat modal:
  - preselection;
  - rows that cannot be repeated are disabled;
  - per-offer windows in the summary;
  - calls are sequential;
  - partial failure: successes locked, only the failures retried;
  - a timeout followed by a refetch counts as published when the server says so,
    with no second call;
  - `OFFER_CANNOT_REACTIVATE` is reconciled.
- the usual-offers row's states (empty, not approved, suspended);
- the Tunisia clock tests above.

## Tasks & Acceptance

- [x] PR A: server-side search. Every PR A test above passes; the unvalidated
      `status` is closed.
- [x] PR B: the Tunisia clock, order-history tests and the image and weight
      copy, the shortcuts endpoint, the usual-offers row, the Repeat modal.
      Every PR B test passes; there is no new write path.

## Decisions

- 2026-11-07: **Grouping is deferred.** Reactivation reuses one record per
  offer.
- 2026-11-07: **Repeat calls the existing reactivate endpoint once per offer,
  from the client, sequentially.** A batch endpoint is a second write path.
- 2026-11-07: **"Usual" uses existing fields; there is no new counter or
  model.**
- 2026-11-07: **No automatic weekly publication.** A reminder that opens the
  modal is the later option.
- 2026-11-07 (review 2): **Recency for "usual" is `availableUntil`, not
  `publishedAt`.** The same meaning (last time on sale), but it uses an existing
  index: 63 documents read instead of 3,335.
- 2026-11-07 (review 2): **Cancelled offers and offers with no comeback are
  never "usual".** A cancelled offer may be discontinued; one with no comeback
  has not been reused.
- 2026-11-07 (review 2): **The browser clock is replaced by Tunisia wall time
  plus a server-side Luxon conversion**, not by a fixed offset.
- 2026-11-07 (review 2): **`_id` tie-break on the merchant list only.** An
  in-memory sort bounded by one merchant's offers, rather than a new index.
- 2026-11-07 (review 2): **The offer image and weight are copied onto order
  items.** Older orders fall back to the live offer, so no migration is needed.

- 2026-11-08 (PR A review): **`page` and `limit` are bounded in the query DTO**
  (page >= 1, 1 <= limit <= 100). `ParseIntPipe` let 0 and negatives through to
  a negative `$skip` / `$limit` (500). A `sortOrder` alone sorts by creation
  time.
- 2026-11-08 (PR A review): **the web resets to page 1 when a search is sent,
  not per keystroke; clearing applies at once; rows and paging are locked while
  the previous list is shown; a page past the end moves back.** The search box
  is capped at the server's 100 characters.
- 2026-11-08 (PR A review): **`offers-openapi-params.spec.ts` holds
  `openapi.json` to the parameters every offers route declares**, built from the
  controller with no database. The contract check reads response bodies only.

- 2026-11-08 (owner): **location manager naming another shop.** Behaviour
  unchanged for now and no PR of its own. If PR B touches the shared
  shop-scoping in `findMyOffers`, a location manager who names a shop that is
  not theirs gets an empty list, as an owner does, with a regression test;
  otherwise it is left alone.
- 2026-11-08 (correction, reproduced): **the "`<5` search lists everything" note
  in Open questions was wrong.** On Express 5 (5.2.1) `req.query` is a getter
  that re-parses the URL on each read (`express/lib/request.js:217`), so
  `GlobalSanitizationMiddleware`'s query rewrite never reaches a route: search
  text arrives as typed, and `searchTokens` treats `<` and `>` as punctuation
  ("<croissant>" finds the croissants). A cleaner fix written for it was
  reverted as dead code. Two real-MongoDB HTTP tests through the middleware pin
  the behaviour; they fail when the rewrite is made effective (checked).

- 2026-11-08 (PR B start, plan checked against the code): **the shop resolution
  is extracted into one private method shared by `my-offers` and
  `my-offers/shortcuts`**, so PR B touches the shop-scoping and the owner's
  decision above applies: a location manager naming a shop that is not theirs
  gets an empty list, with a regression test.
- 2026-11-08 (PR B start): **suspended offers are in neither shortcut list.**
  Only an administrator lifts a suspension, so a merchant cannot repeat one;
  `repeatable` keeps its three values. Rejected: a fourth `suspended` value for
  a row nobody on this route can act on.
- 2026-11-08 (PR B start): **a usual offer has no open reservation**, read
  literally from "can be reactivated now". One still being collected comes back
  to the row once its orders end.
- 2026-11-08 (PR B start): **the Repeat modal preselects every `yes` row except
  cancelled ones.** Cancelled rows stay selectable. Same reason cancelled offers
  are never "usual": the merchant may have stopped making them.
- 2026-11-08 (PR B start): **a row's Edit opens the existing single
  `ReactivateModal`** (price, day, time) for that offer, which calls the same
  `PATCH /offers/:id/reactivate`. Rejected: `EditOfferModal`
  (`PATCH /offers/:id`), which edits a running offer and cannot open a new
  window on an ended one.
- 2026-11-08 (PR B start): **each call's `availableFrom` is the instant of that
  call** (and its slot start is the Tunisia time of that instant). A modal left
  open longer than the server's 2-minute grace never trips
  `OFFER_START_IN_PAST`.
- 2026-11-08 (PR B start): **reconciliation compares Tunisia wall times**: the
  Tunisia wall time of the `availableUntil` the server returns, against the wall
  time sent.
- 2026-11-08 (PR B start): **`items.estimatedWeight` is copied as a string even
  when empty** (`''`), so "copied, no weight" and "predates the copy" (field
  missing, so it falls back to the live offer) stay distinct. `items.offerImage`
  is written only when the offer has an image; a missing copy falls back to the
  live offer (display only).
- 2026-11-08 (PR B start, plan gap): **a pending order holds a reservation, and
  that reservation blocks both the edit and the reactivation**
  (`NO_RESERVATIONS`). The order-history test asserts that refusal and that the
  pending order is untouched. It then ends the order through its real path
  before reactivating, and asserts the ended order's fields are unchanged.
- 2026-11-08 (PR B review, fix wave): **the order lists project the copies.**
  `ORDER_LIST_FIELDS` did not select `items.offerImage` /
  `items.estimatedWeight`, so the lists never sent them and the mobile order
  card fell back to the live image. The fix is in the projection, with an HTTP
  test on the customer and merchant list and detail routes.
- 2026-11-08 (PR B review, fix wave): **the Repeat modal guards its run against
  time.**
  - Nothing is sent once the Tunisia day differs from the day the list was
    fetched (`dataUpdatedAt`). The modal offers Reload instead. This closes a
    `00:00` until turning into a 24-hour window after midnight.
  - A row whose until is less than `MIN_WINDOW_MINUTES` ahead at send time is
    not sent.
  - The loop stops on unmount.
  - The single modal cannot be closed while its reactivation is in flight.
  - A row whose window is still open is not preselected.
  - A lost answer counts as published when the window matches and the offer is
    `active` or `sold_out`.
  - Retry sends every selected row not yet published.
- 2026-11-08 (PR B review): **the Repeat modal is a separate chunk**
  (`next/dynamic`, fetched as soon as yesterday's list is non-empty). Statically
  imported, it put the offers route 29 KB over the `check:bundle` tolerance.
  Rejected: raising the baseline.
- 2026-11-08 (owner, PR B gate): **the inventory fixture race is fixed in PR
  B**, though it predates it.
  - The problem: `location-manager-inventory-scope.integration.spec.ts` inserted
    two orders with neither an `orderNumber` nor a `pickupDetails.qrCode`. Both
    are non-partial unique indexes, which Mongoose builds asynchronously. So the
    insert failed with E11000 (null key) whenever the build won the race: one
    full `test:db:local` passed, the next failed 133 tests.
  - The fix: the fixture awaits `orderModel.init()` and gives each order its own
    value of both keys.
  - Checked: without the values it now fails every time; with them it passed
    twice.

- 2026-11-08 (owner, PR B review): **the create panel gets an optional weight
  per bag.** `estimatedWeight` existed on the offer (schema, DTO
  `@MaxLength(50)`, shared zod) but no screen set it.
  - The field takes `1.5` or `1,5`, 0.1-50 kg, up to 3 decimals, and is sent as
    `"1.5 kg"`: the number-plus-unit form the analytics weight parser already
    reads. Empty sends nothing. Backend contract unchanged.
  - Rejected: a required field (blocks every publish for a figure most merchants
    do not know); a number on the wire (the field is a string everywhere and
    other readers parse text).
  - Not done: the Edit offer form and mobile. Known effect, recorded below: the
    sustainability pipeline multiplies this per-bag weight by the type
    multiplier (2.5 for a surprise bag).

- 2026-11-08 (owner, review of the weight field): **the type multiplier is fixed
  in PR B, the analytics weight-copy read moves out.**
  - Authorized: a weight the merchant stated (weight field, description, title)
    is the weight of one unit and takes no type multiplier; only the category
    estimate does. The pipeline's weight stage returns `{ kg, stated }`. Proved
    by `analytics/__tests__/sustainability-weight-source.integration.spec.ts`
    (every OfferType, each source, quantity, out-of-range, mixed order; red on
    master: 10 of 24). Changes past figures for offers whose weight field,
    description or title name a weight: they drop by the multiplier.
  - Moved out: the pipeline read of `items.estimatedWeight` and its three tests,
    kept as a patch in `.claude/work/patches/sustainability-weight-copy-read/`
    for the historical sustainability PR. Reason: partial, since title,
    description, type and category stayed live. The order-time copy itself
    (written at order creation, sent by the order routes) stays in PR B.
  - The weight rule is one shared module,
    `packages/shared/src/utils/offer-weight.ts` ("<kg> kg", 0.1 to 50 kg, up to
    3 decimals, '' clears), read by `CreateOfferDto` (`@IsOfferWeight`, 400
    VALIDATION_FORMAT), the zod offer schema and both web forms
    (`components/dashboard/merchant/offer-weight.ts` reads the typed box, comma
    or dot). It was free text up to 50 characters.
  - The edit dialog has the weight. The list card carries `estimatedWeight`
    (presenter, `OfferCardDto`), so the box opens on the stored value with no
    extra request. Rejected: reading `GET /offers/:id` on open, which counts the
    merchant as a viewer of their own offer (`viewCount`). The geo and
    establishment-filter projections of `findAll` were not widened: the merchant
    list reads whole offers, and no test could reach those branches.
  - Not in mobile: merchants manage offers on the web dashboard.
- 2026-11-08, adversarial review of the weight work (four lenses):
  - Fixed: the weight box refused Arabic-Indic digits and `٫` (`١٫٥`). The
    reading moved to `apps/web/src/lib/ascii-digits.ts`, shared with
    `cash-amount.ts`. The refusal printed "0.1" in French: the bounds are now
    `{min, number}` in en / fr / ar.
  - Tests added: a multipart create carrying the weight (the web sends one
    whenever an image is attached), description before title, and the form's 0.1
    and 50 kg edges counted as stated, so the form bounds and the pipeline's
    sanity range cannot drift apart (each mutation-checked).
    `MerchantOffer.estimatedWeight` is typed from the generated `OfferCardDto`.
  - Not fixed here: the text parse reads "12 galettes" as 12 g and "1,5 kg" as 5
    kg. Since this PR such a match also loses the multiplier. Recorded for
    `itemImpactOf` in `historical-sustainability-integrity.md`, which replaces
    the text parse.
- 2026-11-08, reversal of the line above (owner: "check them carefully and fix
  them if true"): reproduced on a real MongoDB first (8 cases red: "12 galettes"
  as 12 g, "1,5 kg" as 5 kg, "6 x 80g" as 80 g, "2 kilos" not read), then fixed
  in PR B. One pattern, `WEIGHT_IN_TEXT`: the unit must end the word (no letter
  or digit after it, Unicode-aware), `,` is a decimal mark, an optional pack
  count multiplies ("6 x 80 g" is 480 g), kilo(s), gr and grammes are units.
  Read by the aggregation through `weightInTextKg` (the three hand-written
  copies are gone) and by `parseWeightFromText`; both held to
  `test/helpers/weight-in-text-cases.ts`, mutation-checked. Arabic unit words
  (كغ, غرام) are still not read: such a title falls to the category estimate,
  the safe side.
- 2026-11-08, also reproduced: an edit of the offer after the sale moves the
  past order's figure (2 bags at "1 kg" read 2 kg, then 6 kg after an edit to "3
  kg", then 1.44 kg after a type change). Fix and scope are the owner's call,
  see Open questions.
- 2026-11-08, owner decision on the line above: the full fix (capture at order
  creation plus the backfill migration) is its own PR on a new branch, per
  `historical-sustainability-integrity.md`, reviewed and deployed separately so
  `db:migrate:status` runs against production first. Rejected: inside PR B (one
  oversized PR, migration tied to PR B's deploy), and new orders only (past
  orders keep drifting).
- 2026-11-08, owner: Arabic titles are read too (reverses "Arabic unit words are
  still not read" above). `WEIGHT_IN_TEXT` takes Arabic-Indic digits, `٫`, and
  كغ / كلغ / كيلو / كيلوغرام / غ / غرام / جرام; held to the same case table on a
  real MongoDB. The digit conversion now lives once in
  `packages/shared/src/utils/ascii-digits.ts` (`toAsciiDigits`, `toAsciiNumber`,
  and the pair table the aggregation walks), replacing the web
  `lib/ascii-digits.ts`, the mobile copy in `utils/handoverCode.ts`, and the
  hand-built digit list in the shared search folding.

## Open questions

- Separate PR, plan in `.claude/work/historical-sustainability-integrity.md`:
  **historical sustainability drifts with offer edits.**
- Separate PR, plan in `.claude/work/historical-sales-analytics.md`: **sales
  statistics read `offer.soldQuantity`**, and the admin category stats join.
- Non-blocking (owner, security): **`GlobalSanitizationMiddleware` never
  sanitizes query parameters** on Express 5 (see Decisions 2026-11-08). Body
  sanitizing is unaffected (`req.body` is reassigned). With the default "simple"
  query parser no nested `$ne` object can form, and DTO routes are whitelisted,
  so this check found no injection path, but tag stripping and key filtering are
  absent for every query. Making it effective touches every route and would
  first need search keys exempted (or "<pizza>" becomes an empty search). Not in
  PR B.
- Non-blocking (owner): should the merchant pricing stats and admin category
  stats count orders instead of `offer.soldQuantity`, which reactivation resets?
  The reported numbers would change.
- Non-blocking: production read-only counts (titles repeated per shop, the
  largest shop's offer count), with the owner's approval.
- Non-blocking, found by the PR A review and pre-existing (not changed by it): a
  location manager naming another shop's `establishmentId` gets their own shop's
  offers (a merchant gets an empty list); (the sanitizer note first written here
  was wrong, see Decisions 2026-11-08); the type filter has no "parcels bag"
  option and the tabs no "suspended" tab, so the "all" chip can be lower than
  the list total; the status chips count without the search (by design, totals
  per status).
- Non-blocking, noticed in PR B and pre-existing:
  - the single `ReactivateModal` caps quantity at 100 while the DTO and the
    Repeat rows allow 1000, and its quantity field turns a typed "5" into "15"
    after clearing;
  - `OrderItemResponseDto.offerId` is typed `string` but every route sends the
    populated offer;
  - `/orders/merchant-orders` still documents `establishmentId` as "ignored for
    location managers";
  - Stryker's incremental cache keeps stale survivors until `--force`, which
    `mutate-changed.sh` cannot pass;
  - a location manager assigned to a soft-deleted shop still lists its offers,
    with an empty shop name.
