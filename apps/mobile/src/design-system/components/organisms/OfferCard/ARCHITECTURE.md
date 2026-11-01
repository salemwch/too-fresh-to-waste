# OfferCard - design decisions

What the card renders and which props it reads: `OfferCard.md`. This file keeps
the reasons behind its shape.

---

## 1. One component, one look

Every offer row (Home, Search, Favorites) uses the same card, so the rows cannot
drift apart. The card has one look, the image above the content; nothing
switches its style.

It once declared `variant` (`nearby`, `featured`, `surprise`, `default`) and
`layout` (`compact`, `standard`, `detailed`) props. The card never read them, so
every value rendered the same card, and callers passed them believing they did
something (Home even marked its urgent section `featured`). Both were removed on
2026-11-01. A real visual difference gets a real prop that the card reads, and a
test that sees it.

What does vary, and why:

- **Mascot strip** (`mascotVariant` + `mascotCopy`) - each Home section has its
  own colour and bag mascot. The copy comes from the caller's `t()`, so the
  design-system component stays out of the app's i18n instance.
- **The offer itself** - stock, start time and `status` pick the image badge
  (items left, starts at, sold out, expired); rating and logo appear when the
  shop has them.

## 2. Data: `OfferListItem` as is

The card takes the list item type (`OfferListItem` from `@foodwaste/shared`, the
type `features/offers/types` re-exports; the design system never imports a
feature) with no mapping layer. Formatting lives in exported helpers in
`OfferCard.types.ts` (`formatPickupTime`, `formatDistance`, `formatStartTime`),
tested on their own. The pickup day (today, tomorrow, a date) follows Tunis time
through `useTunisToday`, so a card left on screen past midnight updates.

## 3. Every card in a row is one height (DESIGN.md §13.4)

- The text block (title, shop, pickup line) is sized by a hidden reserve of its
  longest version, in the same type and row styles as the real lines. Its height
  follows the user's font size without measuring, and a short title or a missing
  line cannot make one card shorter than its neighbour.
- The real lines sit over the reserve from the top, so unused room is left once,
  below the text, never between two lines.
- The pickup line never wraps: the time shrinks to fit, the distance keeps its
  size.
- The card fills the height its row gives it and pins the price row to the
  bottom, so prices line up.

## 4. Title first

The title leads and the shop name sits under it: the name repeats on every card
from one shop, the title is what differs. The favourite heart sits on the title
row.

## 5. Images

`FastImage` with a shimmer until load. An offer with no image gets the
placeholder image. A failed optimised URL falls back to the raw URL once (only
when they differ); if that fails too, the shimmer stops. The shimmer and
fallback state reset when a recycled cell gets a new image.

## 6. Accessibility

The whole card is one button with a translated, generated label (title, shop,
price, discount, distance, pickup day and window, stock or start time). The
pickup clause omits the clock emoji. The shop name is plain text, never a button
inside the card button (see decision 8).

## 7. Performance

The card is wrapped in `React.memo`; derived values and handlers use `useMemo`
and `useCallback`. The StyleSheet is built in a `useMemo` keyed on what it reads
(`theme`, `imageAspectRatio`), not on every render. The memo holds only when the
caller passes stable handlers and styles, as `HomeOfferSection` does.

## 8. Decision 2026-11-01: four more props removed, styles memoised

Owner call, after the `variant` / `layout` removal turned up four more items.

- **`orientation` removed**, with the horizontal branch and its styles. No
  screen passed `'horizontal'`; every card is the vertical card, and a dead
  branch is code that ships, needs tests and can drift. Rejected: keeping it
  "for later" - a future horizontal card gets designed and tested when a screen
  needs it.
- **`onEstablishmentPress` removed.** No caller passed it. The whole card is
  already one tap target to the offer; a second target nested inside it is an
  inner button a screen reader has to reach on its own and a small, competing
  touch area. The name is now plain text (it was a disabled `Pressable`). Its
  two a11y strings (`offers.a11yViewEstablishment`,
  `offers.a11yEstablishmentHint`) went with it, in en / fr / ar.
- **`loading` removed.** No caller passed it, and it only blocked the press
  handlers. List loading is `SkeletonOfferCard` (mobile rule 4), not a card
  prop.
- **`createStyles` memoised** (performance rule 1: no new allocations per
  render). It used to build a new StyleSheet on every render of every card.
