---
status: in-review
scope: mobile
gate:
  pnpm --filter @foodwaste/mobile type-check && pnpm --filter @foodwaste/mobile
  test
---

## Intent

Testing PR #156 in Arabic on a release build (2026-10-23) showed English to an
Arabic user: the offline banner and "1 offer" (fixed in 855c4e0d). The four
review lenses and a scan for the same defect found more: copy in object
literals, raw enum values on screen, single-word text nodes, hand-made plurals,
English error messages that `getErrorMessage` shows as is, and an error
classifier that reads English message text. Make every string a French or Arabic
user can see come from the locale files, and make the checks fail when one comes
back.

## Constraints

- Translations are atomic: en, fr and ar in the same commit (CLAUDE.md).
- No production data change. Server-written text is out of scope here.
- Plurals use i18next `_one/_other` (+ ar `_zero/_two/_few/_many`), never a
  ternary on 1.
- Option lists carry i18n keys, not English (the `establishmentCategories`
  pattern).
- French and Arabic are unreviewed by a native reader (same caveat as the
  2026-09-24 sweep in `hardcodedStrings.test.ts`).

## Tasks & Acceptance

Screens (each: the string renders from a key in en/fr/ar)

- [x] OfferDetailsScreen `offer.type.replace('_', ' ')` x2 -> `offers.types.*`
- [x] EstablishmentBottomSheet `item.type` -> establishment category label (it
      is the establishment type, not the offer type; see Decisions)
- [x] DiscountClaimModal `est.type` -> its establishment category label
- [x] FilterBottomSheet "Filters", "Clear", section titles, option labels
- [x] ActiveFilterChips chip labels (offer type, cuisine, category)
- [x] BadgeScroll "Badges" and badge titles
- [x] PremiumPointsCard / ProfileScreen `{currentTier}` -> tier name
- [x] ImpactStatsRow "IMPACT" and card labels
- [x] StreakCard value badges (plural) and details lines
- [x] OrderCard "{n}x Bag(s)" (plural), "Today"/"Tomorrow" and the date
- [x] ReviewModal star a11y label: one plural key, not `star > 1`
- [x] ReferralBottomSheet "Share", PrivacyScreen "Legal"
- [x] ResetPasswordScreen a11y label "Error: ..."
- [x] SecurityScreen: 10 keys under `profile.security.*` never existed
      (`profile.security` is the string "Security"), so the screen showed raw
      key paths in every language since 076e6fe9. Now `profile.securityScreen.*`
- [x] ProfileScreen "Follow us": the key was missing, `defaultValue` showed
      English in fr/ar
- [x] Leaderboard, voting, password strength, location, biometric prompt, driver
      list, AuthStack titles, MorphingButton, LocationPromptBanner

Errors

- [x] errorCategorization messages and ERROR_MESSAGE_MAP from the locale files
- [x] ErrorHandler classifies a categorized API error by category/status, not by
      English message text (favourites network errors reach the banner; an
      Arabic backend message is still classified)
- [x] authService TIMEOUT / OFFLINE / UNKNOWN messages from the locale files
- [x] Remove `AppError.userMessage` (nothing writes it since 855c4e0d)
- [x] Correct the COPY_KEY and jest.setup.js comments (claims lens)

Checks

- [x] Ratchet on the TypeScript AST: hand plurals, single-word text nodes, enum
      `.replace('_', ' ')`, English in text props and copy objects
- [x] `usedKeys.test.ts`: every literal `t('key')`, `i18n.t`, `Trans i18nKey`
      and `...Key: 'a.b'` table entry exists in en.json (found SecurityScreen)
- [x] errorHandler.messages: every ErrorType and 11 API failures in en/fr/ar
- [x] FavoriteEstablishmentRow render test in en/fr/ar; authService messages in
      en/fr/ar (what LoginScreen resend, VerifyPhone and ResetPassword show)
- [x] sentryStub: the stub is active; named imports and JSX members scanned
- [x] Mutation-checked: classifier by words (11 fail), hand plural on the row
      (8), English timeout message (3), banner emits English (17)
- [ ] Device: release build in ar, every screen above

## Decisions

- 2026-10-23: `PointTransaction.reason` (loyalty activity list) is English
  written by the backend into each stored transaction, with no code. Not fixed
  here: it needs a reason code on the schema, a migration rewriting stored
  production records, and web + mobile rendering. That is a production data
  change, which needs the owner's authorization. Recorded as NOT FIXED.
- 2026-10-23: option lists move from `label` to `labelKey`, as
  `establishmentCategories` already does, so no English sits in a constant.
- 2026-10-23: EstablishmentBottomSheet's `item.type` is `$establishment.type`
  (shared `MapEstablishment.type`), so it uses the establishment category labels
  with "Other" for an unmapped type, not `offerTypeKey`, which would have
  labelled every business "Offer".
- 2026-10-23: the mobile offer-type filter keeps three types. `parcels_bag`
  exists in the shared enum, but the merchant dashboard can only create
  surprise_bag / specific_items / meal_deal (`offers-page.tsx`), so there is
  nothing to filter.
- 2026-10-23: deleting `EstablishmentDetailsScreen` (unreachable placeholder, 6
  English strings, ratchet backlog) was refused by the session's permission
  check when editing `navigation/types.ts`. Left in place, backlog set to the 6
  hits the AST detector sees, and raised with the owner.
- 2026-10-23: ImpactStatsRow card ids are `bagsCard` / `co2Card` / `waterCard`:
  `'water'` is an Ionicons glyph name, and the icon-font scan counts every
  matching literal as a used icon.

## Open questions

- Non-blocking: owner decision on the `PointTransaction.reason` change above.
- Non-blocking: owner decision on deleting `EstablishmentDetailsScreen`.
- Non-blocking: server-sent display names ("Anonymous", "Unknown") on the
  leaderboard are English from the backend.
