---
status: done
scope: mobile
gate:
  pnpm --filter @foodwaste/mobile type-check && pnpm --filter @foodwaste/mobile
  test && pnpm --filter @foodwaste/mobile check:release-bundle
---

## Intent

Remove the three checkout dead ends the design C review found
(`checkout-design-c.md`, open questions). Delivery never waits on GPS: the map
is there at once and the customer can set the point by hand. Leaving the screen
is blocked only while an order is being placed. A failed offer load says what
happened and offers the action that fixes it.

## Constraints

- GPS only pre-fills the delivery point: a point is confirmed by a GPS fix or by
  the user moving the map, never by the start position alone. A fix that arrives
  after the user moved the map does not override them.
- Permission: the platform's own (iOS when-in-use, Android fine location), the
  one the location slice already uses. Asked only when the user chooses
  delivery, never on launch. Blocked: an "Open settings" link, and a re-check
  when the app comes back.
- `getCurrentPositionOnce` only (mobile rule 12).
- Leaving: React Navigation's `usePreventRemove` (Android back and `goBack`;
  native-stack applies it to the iOS swipe), only while the request is in
  flight. Checkout has no header; its close button is disabled instead.
  Idempotency and "Continue payment" on OrderDetails already exist; nothing to
  add there.
- Offer load: 404 / 410 means the API no longer has it (no retry); anything else
  is retryable. The offer details cache is reused (one query key), so the usual
  path shows at once; it is fetched again behind it on every open.
- en / fr / ar for every key; no technical text reaches the user.

## Tasks & Acceptance

- [x] Permission helpers shared by the location slice and checkout
- [x] `useDeliveryPoint`: map start (stored location, else the shop, else
      Tunis), GPS pre-fill, user drag wins, denied / blocked / failed states,
      retry, settings + re-check on return
- [x] Checkout: map shown at once in delivery; a status line with its action;
      fee and CTA wait for a confirmed point
- [x] `usePreventRemove` while placing; a test with a real navigator
- [x] Checkout reads `useOffer` (shared key); gone vs failed error states with
      "See other offers" / "Retry"; key users of `['offer', id]` moved
- [x] Keys in en / fr / ar; DESIGN.md §19-E44 updated
- [x] Tests red on the old code where it applies; mutation pass (27 / 27
      killed); gate
- [x] Four review lenses; findings fixed in one wave (mutation: 21 / 21 on the
      wave, 6 / 6 retargeted)
- [x] Seen on a device: Android (`pm revoke` for the permission paths) and iOS -
      moved to docs/owner-checklist.md (2026-12-07)

## Decisions

- 2026-10-28 Owner: "go ahead use the best practice" for all three.

- 2026-10-28 Checkout reads the offer through `useOffer`
  (`['offers', 'detail', id]`), the key offer details already filled, instead of
  its own `['offer', id]`. That old key was also what checkout and
  `usePaymentConfirmation` invalidated after an order, so those invalidations
  reached no cache at all; both now use `offerDetailQueryKey`.
- 2026-10-28 The permission helpers moved out of the location slice into
  `services/location/locationPermission.ts`, one source for the slice and
  checkout. Rejected: a second copy in the hook.
- 2026-10-28 `react-native-permissions` is mocked globally in `jest.setup.js`
  with the library's own mock (grants everything): it is a TurboModule and
  crashes at import. Suites that need another answer set it per test.
- 2026-10-28 `offers.offerNotFound` deleted from en / fr / ar: checkout was its
  last user. `reviews.errors.offerNotFound` is a different key and stays.

- 2026-10-28 Correction to the entry above (lens 3): the old `['offer', id]`
  invalidations did reach a cache - checkout's own query. What they missed was
  offer details' `['offers', 'detail', id]`.
- 2026-10-28 Review wave (lenses 1-4), fixed:
  - `getCurrentPositionOnce` held the native slot only until a JS timeout, but
    Play Services keeps the callback until a fix (no cancel), so "Try again"
    after a timeout registered a second one: the rule 13 crash. The slot is now
    held until the native side answers; each caller has its own timer. Its old
    test asserted the second request; replaced. Applies to every caller (the
    location slice, the driver heartbeat, driver order detail, checkout).
  - Checkout's offer is fetched again on every open
    (`refetchOnMount: 'always'`): offer details' copy is up to 5 min old and
    persisted to MMKV, and its price and end time feed the total and the expiry
    check.
  - A 404 shows the gone screen even over that copy; a load paused offline shows
    "Couldn't load" instead of the skeleton forever.
  - "See other offers" goes to Home (`popTo('MainTabs', { screen: 'Home' })`):
    from OrderDetails' "order again", `popToTop` landed back on Orders.
  - Gone copy: the backend answers 404 only when the offer is no longer there;
    sold out or ended still answer 200. "It sold out or ended" became "It was
    taken down".
  - The address sent for one point is kept across retries: the backend's
    idempotency fingerprint covers the whole `deliveryAddress`, so a retry
    carrying the street found in between would have made a second order.
  - Once confirmed, the point follows the map wherever it rests (pin = point); a
    rest more than ~11 m from where the map opened counts as the user's even
    with no gesture flag (iOS, a zoom).
  - Map held still while placing; map events and permission answers that land
    after pickup was chosen are dropped; a drag in progress is forgotten with
    its map; the return from the settings also handles "denied" and turns a
    blocked permission that became askable into "Use my location".
  - A shop with half a location no longer puts the map (and the distance) at
    0,0.

## Open questions

- Non-blocking: still not seen on a device (none connected). Location flows need
  `pm revoke` on a real phone (BlueStacks pre-grants permissions).
- Non-blocking, out of scope: checkout and `usePaymentConfirmation` also
  invalidate `['nearby-offers']` and `['featured-offers']`, while the nearby
  root key is `['nearbyOffers']`. Those may be dead keys as well; not traced or
  changed here.
- Non-blocking, found by the review, not fixed:
  - Play Services also keeps the callback after an `onLocationAvailability`
    "unavailable" error (`PlayServicesLocationManager.java`), and RN drops the
    later success, so JS cannot tell when that slot frees. A new request after
    that error can still double-register. Needs a device repro before a fix.
  - Coarse-only permission (Android 12+, precise off) reads as refused; iOS
    "restricted" and Android "unavailable" read as blocked, offering settings
    that cannot change them. Same mapping as the location slice.
  - A GPS fix landing mid-drag moves the map under the finger; the point is
    still the one shown.
  - Offer details still retries a 404 twice and has no gone state; two observers
    of one key with different `retry` use whichever fetched.
  - Not provable in Jest: the iOS swipe guard, Android hardware back, and
    whether iOS sends `onPanDrag` while scrolling (the 11 m rule covers it).

## Closed (2026-12-06 audit)

Code in master: `useDeliveryPoint` and `usePreventRemove` in
`CheckoutScreen.tsx`. The device pass (Android, iOS) is an owner step. What is
left is in `open-work-2026-11-12.md` (owner steps and code items), not here.
