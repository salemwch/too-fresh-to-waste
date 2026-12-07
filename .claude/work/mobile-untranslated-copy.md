---
status: done
scope: cross-app
gate:
  pnpm --filter @foodwaste/mobile type-check && pnpm --filter @foodwaste/mobile
  test && pnpm --filter @foodwaste/backend check:ts && pnpm --filter
  @foodwaste/backend test && pnpm --filter @foodwaste/backend test:db (orders)
---

## Intent

Testing PR #156 in Arabic on a release build (2026-10-23) showed English to an
Arabic user: the offline banner and "1 offer" (fixed in 4e78b4ad). The four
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
- [x] Remove `AppError.userMessage` (nothing writes it since 4e78b4ad)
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
- [x] Device: release build in ar, every screen above - moved to
      docs/owner-checklist.md (2026-12-07)

Device finding (2026-10-23)

- [x] Home filter sheet: the floating tab bar covered "Apply filters" and took
      its taps. Now a Modal (4e917a26), footer clears the system bar

Review findings (four lenses on 45ad79ee + c4c68521, 2026-10-23)

- [x] L2-1 authService: ECONNREFUSED / ENOTFOUND / ECONNRESET / EAI_AGAIN
      reached UNKNOWN with translated copy, so a refresh failure ended the
      session. Now NETWORK by code; refresh test runs in French
- [x] L1-1 ordersService wraps the categorized object in `new Error(message)`;
      the message is now translated, so the word fallback classifies a timeout
      as NETWORK in en and UNKNOWN in fr/ar. Classification must not depend on
      the language
- [x] L1-2 / L3-11 loyalty, leaderboard, prizeClaim, votingPrize, voting turn it
      into English 'An unexpected error occurred' (UNKNOWN); offers and
      nearbyOffers into English 'Network error...' (NETWORK even for a 5xx);
      LeaderboardScreen shows prizeClaim's message in two modals
- [x] L1-3 ordersService puts the status on `httpStatus`; httpStatusOf reads
      only `response.status`, so a 404 shows a toast
- [x] L1-4 one banner copy for every NETWORK cause: a slow server or a backend
      that is down reads "check your internet connection"
- [x] L3-2/3/4/5 claims: apiClient rejects the categorized object only for
      network + 5xx; every 4xx is the raw AxiosError. 15 test cases drive shapes
      that never arrive. Fix the comments, drive the real shapes
- [x] L1-5 / L3-7 count keys with one form (`offers.a11yItemsLeft`,
      `offers.bagsLeft` and 22 more predating this), and a ternary on 1 in
      OfferDetailsScreen (`slotLimit` / `slotLimitPlural`). Add the check: every
      `t(key, { count })` resolves to plural forms
- [x] L1-9 fr has no `_many`; CLDR has it for fr, so 1000000 falls back to
      English. Check: every plural key carries each locale's CLDR categories
- [x] L1-8 ERROR_MESSAGE_KEY lookup without an own-property check
- [x] L2-4 a tier the app does not know reads "Bronze"; the leaderboard shows
      the server's name for the same case
- [x] L2-2 the AST ratchet lost three shapes the regex caught (ternary copy in a
      variable, template or quoted literal in a prop outside TEXT_PROPS)
- [x] L2-3 `feedbackTextError` style is dead
- [x] L3-8 "17" establishment types in two headers; there are 18
- [x] L3-9 establishmentTypeLabel says the rail puts an unknown type under
      "Other"; no chip filters for it
- [x] L3-1 / L3-6 commit-message claims to correct ("English copy is unchanged",
      "broken in every language", "Arabic backend message"). The commits are
      pushed, so the corrections go in the PR #156 body
- [x] L1-6 leaderboard "Anonymous" / "Unknown" are written by the backend.
      Backend sends `isAnonymous`; the app shows `leaderboard.anonymousName`
      (e303d45a)
- [x] L1-7 pickup date: backend `buildPickupDate` uses the server's zone; check
      whether a late slot shows one day off. Confirmed and worse: every slot an
      hour late on the UTC server, and an order placed 00:00-01:00 in Tunis
      dated the day before. Slots read in Africa/Tunis (d3f0ba97)
- [x] L2 side note: a 5xx is now captured twice in Sentry as two exceptions.
      Real for a query rejecting with apiClient's categorized object (plain
      object, then its AxiosError); the caches and ErrorHandler now report the
      same Error, which Dedupe collapses (9f1002ac)
- [x] Found while fixing L1-7: day boundaries built with `setHours(0, 0, 0, 0)`
      on the UTC server. Owner's decision applied (d14f38e4, c2cd99b1): driver
      earnings (today, week, month), favourites day stats and the moderation
      daily report count Tunis days; Twilio usage is explicitly UTC
- [ ] Found by that pass, owner decision needed: more day boundaries in the
      server's zone (admin analytics, analytics controller and service,
      sustainability, the merchant commission period) and `$dateToString` /
      `$hour` groupings with no timezone across analytics, reviews and offers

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

- 2026-10-23: the remaining review findings closed in 8eb24e4e (mobile copy and
  checks), 9f1002ac (Sentry), e303d45a (leaderboard), d3f0ba97 (pickup time).
- 2026-10-23: developer text is marked with an `i18n-exempt: <reason>` comment
  on the statement, declaration or member. A marker with no reason does not
  exempt anything, so each exemption says why. Rejected: a path allowlist, which
  exempts a whole file, copy included.
- 2026-10-23: tier names match case-insensitively (the API sent "silver"). A
  tier the app does not know shows the server's name, as the leaderboard already
  did, instead of reading "Bronze".
- 2026-10-23: checkout shows a refusal the backend coded, or a network failure,
  as sent; anything else gets the generic copy. Safe because the backend no
  longer sends English per-offer reasons: it throws `ORDER_OFFERS_UNAVAILABLE`,
  localized by Accept-Language.
- 2026-10-23: the icon-font scan skips test files. A word in a test ("copy" in
  the i18n scanner) is not an icon the app can render. The font is not
  regenerated: it stays a superset.
- 2026-10-23: HeroWallSettings' fr/ar cases were vacuous: they queried English
  names, which matched because no fr/ar bundle had loaded. Once errorHandler
  imported @/i18n they loaded, and the cases now query the translated names.
- 2026-10-23: leaderboard names. The backend adds `isAnonymous` and keeps the
  English placeholder in `firstName` for older apps (expand/contract). Rejected:
  matching the English word in the app (classifying by words again, and wrong
  for a player really named "Anonymous"); translating on the server by
  Accept-Language (the champion is cached once as JSON for every viewer).
- 2026-10-23: pickup slots are read in a fixed Africa/Tunis. Establishments and
  offers store no zone; the geozone default and offer entry use the same one.
  Revisit with per-geozone zones if a second country opens.
- 2026-10-23 (owner): `EstablishmentDetailsScreen` deleted with its route
  (`MainStack`, `MainStackParamList`) and its `navigation.establishmentDetails`
  label in en/fr/ar. Nothing navigated to it and no deep link targeted it. The
  hardcoded-copy backlog is now empty.
- 2026-10-23 (owner): `PointTransaction.reason` is fixed for new rows only. New
  transactions carry a reason code and parameters the apps translate, and still
  write the English `reason` for older apps (expand). Stored rows keep their
  English until the owner approves a separate backfill. Rejected for now: a
  migration rewriting production rows on deploy.
- 2026-10-23 (owner): the server-side day boundaries count Tunis days (driver
  earnings, favourites stats, the moderation daily report). Twilio usage stays
  in UTC, because Twilio counts its days in UTC.

## Open questions

- Resolved 2026-10-23: `PointTransaction.reason`, new rows only (see Decisions).
  The backfill of stored rows is open, and needs the owner's authorization.
- Resolved 2026-10-23: `EstablishmentDetailsScreen` deleted (see Decisions).
- Resolved 2026-10-23: server-sent leaderboard names (see Decisions).

## Closed (2026-12-06 audit)

Code in master; mobile tests green on 2026-12-06. The Arabic device pass is an
owner step; the analytics day-boundary question moved to the open-work list as a
code item. What is left is in `open-work-2026-11-12.md` (owner steps and code
items), not here.
