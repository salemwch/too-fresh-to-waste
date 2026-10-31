# OfferCard

Organism that shows one food offer in a row of cards: the Home carousels, Search
and the Favorites establishment rows. Callers usually render it through
`FavoriteOfferCard` (`features/favorites`), which adds the favourite toggle.

The card has one look. There are no variants or layouts: the `variant` and
`layout` props were removed on 2026-11-01 because the card never read them. What
changes the card is its orientation, the optional mascot strip and the offer
data itself.

---

## What it renders

Top to bottom (vertical orientation):

1. **Image** (`imageAspectRatio`, default `4/3`) with a shimmer until it loads.
   No image means the placeholder image; a failed optimised URL falls back to
   the raw URL once. Overlays on the image:
   - top start: items-left badge (`showItemsLeft`, only when stock > 0)
   - top end: establishment rating, when it is above 0
   - bottom start: establishment logo, or its first letter (`showEstablishment`)
   - centred: one status badge - "starts at" (not started), "sold out" (no
     stock) or "expired" (`offer.status === 'expired'`)
2. **Mascot strip** (only when both `mascotVariant` and `mascotCopy` are set): a
   coloured strip with the bag mascot and the caller's translated copy. Home
   sets it per section (`urgent`, `hottest`, `today`, `tomorrow`).
   `mascotVariant` alone also sets the price colour.
3. **Text block** with a fixed height (DESIGN.md §13.4):
   - title (two lines at most) with the favourite heart beside it
     (`showFavorite`)
   - establishment name (`showEstablishment`)
   - pickup line: day and window ("Today 10:47 - 00:00"), a dot, then the
     distance (`showPickupTime`, `showDistance`); one line, the time shrinks
     rather than wraps

   A hidden reserve of the longest version (two title lines, shop line, pickup
   line) sets the block's height, so every card in a row is one height whatever
   the copy. Missing lines leave their room once, below the text.

4. **Price row**, pinned to the bottom: the original price struck through when
   discounted, then the discounted price.

The card fills the height its row gives it (`flexGrow: 1`).

**Horizontal orientation** (`orientation='horizontal'`) lays the image (120
wide, square) beside the content instead of above it. No screen uses it today.

---

## Props

`OfferCard.types.ts` is the source of truth. Every prop it declares is read:

| Prop                                       | Default         | Effect                                                     |
| ------------------------------------------ | --------------- | ---------------------------------------------------------- |
| `offer`                                    | required        | `OfferListItem`                                            |
| `orientation`                              | `'vertical'`    | `'vertical'` or `'horizontal'`                             |
| `imageAspectRatio`                         | `4/3`           | Image ratio (vertical)                                     |
| `showEstablishment`                        | `true`          | Logo on the image, name line, its reserve line             |
| `showPickupTime`                           | `true`          | Pickup line and its reserve line                           |
| `showDistance`                             | `true`          | Distance on the pickup line                                |
| `showItemsLeft`                            | `true`          | Items-left badge                                           |
| `showFavorite`                             | `true`          | Heart beside the title                                     |
| `isFavorite`                               | `false`         | Filled heart and its screen-reader label                   |
| `onPress` / `onFavorite`                   | -               | Card tap / heart tap, both receive the offer               |
| `onEstablishmentPress`                     | -               | Makes the name a button (no caller passes it today)        |
| `favoriteButtonRef`                        | -               | Ref to the heart, for focus return                         |
| `disabled` / `loading`                     | `false`         | Both block the press handlers; `loading` shows no skeleton |
| `mascotVariant` / `mascotCopy`             | -               | Mascot strip, see above                                    |
| `style` / `imageStyle` / `contentStyle`    | -               | Style overrides                                            |
| `testID`                                   | `'offer-card'`  | Prefix for the inner test IDs                              |
| `accessibilityLabel` / `accessibilityHint` | translated text | Overrides of the generated label and hint                  |

The card is disabled when it is sold out (and has started). Its screen-reader
label is built from translated strings: title, shop, price, discount, distance,
pickup day and window, then stock or start time.

---

## Tests

`__tests__/`:

- `OfferCard.rowHeight.test.tsx` - text-block reserve, fill, pickup line
- `OfferCard.mascotStrip.test.tsx` - strip shown only with variant and copy
- `OfferCard.pickupLine.test.tsx` - pickup day and window
- `OfferCard.price.test.tsx` - price formatting
- `OfferCard.imageFallback.test.tsx` - image URL fallback
- `OfferCard.a11yLabel.test.tsx` - screen-reader label
- `OfferCard.favoriteButtonRef.test.tsx` - heart ref
- `offerCardHelpers.test.ts` - `formatPickupTime`, `formatDistance`,
  `formatStartTime`

`src/__tests__/offerCarouselCardHeights.test.tsx` checks the one-height rule in
the real carousels.
