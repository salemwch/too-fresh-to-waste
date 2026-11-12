---
status: done
scope: cross-app
---

# Four-lens review of 86039457..7353c784 (PR #159), 2026-10-25

Raw lens output, one agent per lens, collected before any fix. Line numbers are
at 7353c784. The fix wave and its grouping live in
`review-followups-2-2026-10.md` (Tasks: W-*).

## Lens 1 - Edge case hunter: 86039457..7353c784

Scope: backend src, web src, mobile src, packages/shared/src, scripts. Lockfile,
generated OpenAPI, snapshots, docs-only hunks and Swagger example-only hunks
were skipped. Line numbers are at 7353c784. Only paths with no explicit guard
are listed.

### Loyalty: order events (RabbitMQ / EventEmitter), login streak, purchase streak

- `apps/food-waste-backend/src/loyalty/listeners/order-events.listener.ts:54-65`:
  on the EventEmitter2 route, a step that throws after `addPoints` is logged and
  dropped. That covers `updateFriendBagCount`, `updatePurchaseStreak` (which now
  rethrows after its undo, `gamification.service.ts:1124`) and
  `updateBusinessOrderCount`. The order's business count, community goal, season
  bags and merchant leaderboard are then never applied, and nothing retries.
  Trigger: `order.completed` routed to EventEmitter2 (`RABBITMQ_ENABLED=false`,
  or `RABBITMQ_ENABLED_EVENTS` does not match `order.completed`).
  `EventBusService.emit` (`common/services/event-bus/event-bus.service.ts:73`)
  sends to one transport only, so no broker copy exists to requeue.
- `apps/food-waste-backend/src/loyalty/listeners/order-events.listener.ts:90`:
  `Nack(true)` requeues with no attempt count and no poison handling. A failure
  that happens every time (a malformed legacy message, e.g. a
  `merchantId`/`userId` that does not cast, or any repeatable write error now
  rethrown by `processOrderLoyalty`) is redelivered at the head of the queue in
  a tight loop until the 24h TTL dead-letters it.
- `apps/food-waste-backend/src/loyalty/services/gamification.service.ts:842-846, 863-889`:
  the login streak's `currentStreak`/`lastLoginDate` are committed before
  `addPoints`. When `addPoints` throws, only `seasonCountedAt` is cleared, so
  the 24h guard (`:784`) answers a retry login with 0 points. That day's points
  are never paid, but the streak day counts. Trigger: `addPoints` throws (a
  Mongo write error) on a login that earns points.
- `apps/food-waste-backend/src/loyalty/services/gamification.service.ts:879-882`:
  the compensating `$unset` of `seasonCountedAt` has no guard. If it also throws
  (the same outage that failed `addPoints`), it replaces the original error and
  leaves `pointsEarnedThisSeason` counting points that were never paid. The
  stamp stays, so the ledger recount never runs. Trigger: Mongo unavailable for
  both writes.
- `apps/food-waste-backend/src/loyalty/services/gamification.service.ts:1113-1118`:
  `undoPurchaseStreakClaim` has no guard. If the undo throws after `addPoints`
  failed, the claim stays (`completionsThisSeason`+1, bags -15) and the bonus is
  unpaid. The order's row already has `streakBagsCounted: true`, so the requeued
  message returns `notCompleted` at `:1053-1057` and never pays it. Trigger:
  Mongo write failure during both `addPoints` and the undo.

### Seasons / prizes / voting (frozen standings, season discount, locked fields)

- `apps/food-waste-backend/src/loyalty/services/prize-claim.service.ts:259-269`:
  for a season with frozen standings, the account's current state is never
  checked, whereas the live path checks `isActive` at `:295`. An account
  deactivated after the close (loyalty `isActive:false` set by
  `loyalty/listeners/admin-user-events.listener.ts:99` on suspend/block/delete)
  can still `claimDiscount`. A frozen grand-prize winner in the same state can
  still `claimPrize` (`voting-prize.service.ts`, `winnersOf`). Trigger: the
  account is suspended, blocked or deleted after `standingsFrozenAt`.
- `apps/food-waste-backend/src/voting/services/season-standings.service.ts:136`:
  `freeze` ranks on `PRIZE_RANKING_FILTER` (loyalty `isActive` and points) only,
  not on `User.status`. A winner whose user is
  SUSPENDED/BLOCKED/DELETED/ANONYMIZED while the loyalty account is still active
  takes a prize rank. The notifier settles it `ACCOUNT_CLOSED`
  (`season-winner-notifier.service.ts:697-699`) and no lower rank moves up.
  Trigger: an account closed through a path that does not deactivate its loyalty
  account, at the moment of the close.
- `apps/food-waste-backend/src/voting/services/season-standings.service.ts:104-136`:
  the whole freeze (cursor over every account with points, plus batched
  `insertMany`) runs inside one `withTransaction`. If that passes the server's
  transaction lifetime limit (60s by default) or size limits, the abort is not
  retryable. `expireCycle` then throws and the season stays ACTIVE (retried and
  failing on every cron run), or `runTally` throws and the season stays TALLYING
  (and `finishStuckTally` fails the same way). Trigger: a large number of
  accounts with points at the close.
- `apps/food-waste-backend/src/voting/voting.cron.ts:131-134`: the stuck-tally
  check keys on `updatedAt` (the schema has `timestamps: true`). `updateCycle`
  may still write `name` / `discountPercent` to a TALLYING cycle
  (`seasonFieldsLockedIn` never locks them), and each such write resets the
  10-minute wait. Trigger: an admin edits a TALLYING cycle that crashed
  mid-tally. Separately, a `runTally` that fails every time is retried on every
  run with no cap.
- `apps/food-waste-backend/src/voting/services/season-winner-notifier.service.ts:82`
  with `notifications/services/push-notification.service.ts:53`: push not
  initialised settles every owed winner as `PUSH_UNAVAILABLE` permanently, on
  the first delivery. A Firebase setup failure at the moment of the close
  (expired or missing service account at boot), fixed and redeployed later
  inside `SEASON_WINNER_NOTICE_WINDOW_MS`, never re-sends those winners.
- `apps/mobile/src/features/leaderboard/screens/LeaderboardScreen.tsx:188-191`
  with
  `apps/food-waste-backend/src/loyalty/services/prize-claim.service.ts:118`:
  with no closed season yet, the claim status sends
  `DEFAULT_SEASON_DISCOUNT_PERCENT` (10). It is a valid percent, so
  `resolveSeasonDiscountPercent(claimStatus.discountPercent, activeCycle.discountPercent)`
  never reaches the active season's own percent. The tier cards, prize info and
  discount band then show 10% for a running season set to another value. Same
  path when an older closed season exists: the running season's tier cards show
  the closed season's percent.

### Reviews (one live review per order, migration, structured reviews, moderators)

- `apps/food-waste-backend/src/reviews/reviews.service.ts:381-385`: the
  `review.created` emit runs after the commit with no guard. If it throws, a
  committed and paid review is answered with 500 `REVIEW_FAILED` (`:400-409`),
  which the mobile app maps to "try again". Trigger: `review.created` routed to
  RabbitMQ and the publish fails (`rabbitmq.adapter.ts` rethrows).
- `apps/food-waste-backend/src/reviews/reviews.service.ts:1421`,
  `database/migrations/20261025-02-one-live-review-per-order.ts:63`,
  `reviews/schemas/review.schema.ts:456`: a live review whose `orderId` is
  stored as a string is not handled by any of the three. `review.orderId` is
  `@Prop({ type: Types.ObjectId })`, which the code comments say is an uncast
  Mixed path. The duplicate check filters on an ObjectId, the migration matches
  `$type: 'objectId'` only, and the partial index covers ObjectIds only.
  Trigger: a legacy or seeded review with a string `orderId`. A second live
  review of that order is accepted.
- `apps/food-waste-backend/src/database/migrations/20261025-02-one-live-review-per-order.ts:57`:
  only reviews where `isDeleted` is absent get `isDeleted: false`. A review with
  `isDeleted: null` is live for every reader (`$ne: true`) but is outside both
  the dedupe `$match` (`:63`) and the partial index. Trigger: a stored
  `isDeleted: null`. Its order can get another live review.
- `apps/food-waste-backend/src/reviews/listeners/admin-user-events.listener.ts:162`:
  restoring cascade-deleted reviews can now fail with E11000 on
  `one_live_review_per_order`. The `updateMany` stops part way, the catch only
  logs, the rest stay deleted and `refreshShops` is skipped. Trigger: an order
  that got another live review while its original review was cascade-deleted
  (e.g. the user was restored once, review restore failed and was logged, the
  user reviewed again, then a second delete and restore).
- `apps/food-waste-backend/src/reviews/review-owner-notifier.service.ts:256-259, 292`:
  a notice whose `deliver` throws every time (one recipient with a non-permanent
  failure that persists) stays owed and is requeued on every sweep for 30 days.
  The sweep takes the oldest 100 by `ownerNotifiedAt`, so 100 or more such
  notices block every newer owed notice until they age out. The winner sweep has
  the same shape at `season-winner-notifier.service.ts:218-221, 307` (200 rows).

### Offers: bulk / admin actions and the status machine

- `apps/food-waste-backend/src/offers/utils/offer-status-machine.util.ts:86-91, 127-130`:
  a SUSPENDED offer past its window is judged as SUSPENDED, because
  `ENDS_WITH_ITS_WINDOW` holds only ACTIVE and SOLD_OUT. Its row allows a window
  move and every target, so an admin `PATCH /offers/:id` with new dates plus
  `status: active` puts it back on sale with its old
  `soldQuantity`/`reservedQuantity` and pickup-slot counters, the case
  reactivation exists for. Trigger: an admin lifts a suspension on an offer
  whose window has passed by editing it.
- `apps/food-waste-backend/src/offers/offers.service.ts:1961-1964, 2037` with
  `offers/utils/offer-stock-status.util.ts:34`: a new `totalQuantity` without
  `status` and without moving the window bypasses the status machine
  (`assertMayUpdate` judges only a status change or a window move). The sync
  then moves SOLD_OUT to ACTIVE with no window check. Trigger: a merchant raises
  the total of a SOLD_OUT offer past its window that sold every bag
  (`updateExpiredOffers` leaves those SOLD_OUT). It shows ACTIVE past its window
  until the next expiry run.
- `apps/food-waste-backend/src/offers/offers.service.ts:1672-1683`:
  `assertMayToggle` reads the stored status, not `judgedStatus`. Enable and
  disable, including the admin bulk `enable`, are accepted on an ACTIVE offer
  whose window has passed before the expiry job runs. Trigger: toggle in the
  minutes between `availableUntil` and the next expiry run.
- `apps/food-waste-backend/src/admin/services/offer-management.service.ts:569-588, 621`:
  an error that is not a refusal on offer N (a DB error, an `HttpException` of
  500 or more, or a 4xx without an `appError` code, for which `refusalCode`
  returns undefined) leaves the loop through the `finally`. Offers 1..N-1 stay
  written and the cache is purged, but `createAuditLog` (`:588`) never runs for
  them and the admin gets an error with no list of what was applied. Trigger: a
  transient Mongo failure part way through a bulk action.

### Notifications

- `apps/food-waste-backend/src/notifications/services/push-notification.service.ts:194-201`:
  a `target.userId` that is not an ObjectId now falls through to `[]`, so the
  push answers `NO_DEVICE_TOKENS` (permanent: settled as `no_device`) instead of
  `INVALID_TARGET` (`undeliverable`). Trigger: `POST /notifications/send`
  (admin) or any internal caller with a malformed user id.

### Mobile (streak row, refusal copy, leaderboard)

- `apps/mobile/src/features/leaderboard/utils/prizeTiers.ts:32` via
  `screens/LeaderboardScreen.tsx:144-148`: the tier comes from `targetReached`,
  but the server now decides the grand prize by `hasGrandPrize`
  (`winnerPrizeId`). Trigger: a COMPLETED season that met its target with no
  votes. The app marks the top ranks `grandPrize`, while the claim status says
  DISCOUNT and `claimPrize` refuses `VOTING_NO_COMPLETED_CYCLE`.
- `apps/mobile/src/features/leaderboard/utils/prizeTiers.ts:47-55`:
  `getUserTier` special-cases 0 points only. The server's other unranked case,
  points > 0 but `totalBagsSaved` < `MIN_BAGS_FOR_DISCOUNT` (`NOT_LISTED`), is
  shown on the discount tier, and `claimDiscount` then refuses
  `LEADERBOARD_NOT_LISTED`.

### Web (admin voting, admin offers, merchant offers)

- `apps/web/src/app/[locale]/(admin)/admin/voting/page.tsx:65-77`,
  `apps/web/src/app/[locale]/(admin)/admin/offers/page.tsx:1022-1043`,
  `apps/web/src/components/dashboard/merchant/offers-page.tsx:631-637, 701, 717`:
  the error toasts are created with `duration: Infinity` and a fixed id, and no
  success path dismisses that id. Trigger: a save or action fails, then the
  retry succeeds. The stale error toast stays on screen next to the success
  toast until it is closed by hand.

### Scripts

- `scripts/mutate-changed.sh:41`, `scripts/test-db-local.sh:27`: the URL-encoded
  password, and in test-db-local.sh also the username, is used directly as a sed
  regex. `encodeURIComponent` leaves `. * ( ) ' ! ~` unencoded, so with `*` or
  `.` in it the pattern no longer matches the literal credential and the
  connection string is printed unmasked. Trigger: a credential containing `*` or
  `.`.
- `scripts/mutate-changed.sh:17`: `--diff-filter=AM` drops renamed files (R), so
  a backend file renamed and edited on the branch is never mutated. If
  `merge-base "$BASE" HEAD` fails (`origin/master` not fetched), git prints an
  error, only working-tree changes are mutated, and the script gives no warning.
- `scripts/check-module-readmes.js:84`: the exact-case `readdirSync` match
  replaced `existsSync`. Trigger: a module whose doc is `readme.md` or
  `Readme.md` on a case-insensitive filesystem (Windows, macOS). It passed
  before and now fails.

## Lens 2 - Deletion check: 86039457..7353c784 (PR #159)

Scope: every file with removed or replaced lines, excluding pnpm-lock.yaml,
openapi.json, api.generated.ts, snapshots, `.env*`. Orphan greps run with
`git grep <sym> 7353c784`, excluding node_modules, dist, .next and `.env*`. The
trace was done first. `.claude/work/review-followups-2026-10.md`,
`review-followups-2-2026-10.md` and `token-reduction.md` were read only
afterwards, to see whether a retirement was intended. Each place below that
relies on them says so.

All findings are inferences from reading the code. None was run.

---

### Findings (4)

#### D1. The cross-app check of the app scheme was removed and nothing replaced it

- **Removed:** `apps/mobile/src/navigation/__tests__/linking.test.ts` at
  86039457, the `it.each` in "the links the web and backend build use a scheme
  the app accepts" (old lines ~154-179). It read three files' source and failed
  when a scheme in them was missing from `linkingConfig.prefixes`:
  - `apps/web/src/lib/mobile-app-link.ts`: `MOBILE_APP_SCHEME = '...'`
  - `apps/food-waste-backend/src/config/env.validation.ts`: `MOBILE_DEEP_LINK`
    default
  - `apps/food-waste-backend/src/payments/services/konnect-order.service.ts`:
    the `MOBILE_DEEP_LINK` fallback
- **Also removed:** the `scripts/ci/plan.sh` arms (old lines 68-75) that ran
  mobile when `env.validation.ts` or `konnect-order.service.ts` changed, and the
  matching rows in `scripts/__tests__/plan.test.mjs`.
- **Replacement:** all three sites now import `MOBILE_APP_SCHEME` from
  `@foodwaste/shared`. The new test is
  `expect(linkingConfig.prefixes).toContain(\`${MOBILE_APP_SCHEME}://\`)`. `linking.ts:40`builds`prefixes`
  from the same constant, so this assertion cannot fail.
- **Contract now missing:** "the backend Konnect return link and the web 'open
  the app' link use a scheme the app registers" is now held only by the imports.
  If any of those three files goes back to a string literal, or reads a
  different constant, no test fails. Searched: no backend spec mentions
  `MOBILE_APP_SCHEME` or `MOBILE_DEEP_LINK`, and
  `konnect-order.service.spec.ts:145` uses the literal `'toofreshtowaste'`.
- **Relied on the spec:** `review-followups-2026-10.md:424-436` says "the
  backend owns the checks against its own code" for these shared lists. That
  holds for the error-code lists (`shared-error-codes.spec.ts`,
  `review-create-error-codes.spec.ts`). Nothing does it for the scheme.
  `registration-chains.md` still names `linking.test.ts` as the proof for "A
  custom URL scheme".

#### D2. Rule files still point at content that moved to `docs/decisions/dependency-history.md`

- **Removed:** 630 lines of dated incident history from
  `.claude/rules/dependencies.md` (122dbcd8). It moved word for word into
  `docs/decisions/dependency-history.md`: every removed non-blank line is
  present there. `dependencies.md` is now 82 lines of policy and a pointer.
- **Orphaned references:**
  - `.claude/rules/work-state.md:142-144`: "This is why
    `.claude/rules/dependencies.md` reads the way it does: the corrections are
    still in the file, dated, with the wrong reasoning left visible. That file
    is the model." The dated corrections are no longer in that file.
  - `.claude/rules/work-state.md:92-94`: "See `.claude/rules/dependencies.md` -
    the note claiming a package was 'dev-only' was wrong twice". That story is
    now only in the history file. `dependencies.md:59` keeps the rule but not
    the account.
  - `.claude/rules/adversarial-review.md:163`: "See
    `.claude/rules/dependencies.md` - the `brace-expansion` override passed
    type-check and tests and broke ESLint entirely". The account is in the
    history file. `dependencies.md:20` only lists the package name.
  - `docs/security/closure-2026-09-10-remediation.md:237` and
    `docs/security/post-closure-todo.md:69` say the accepted advisories are
    documented in `.claude/rules/dependencies.md`. The per-advisory reasoning
    (for example `decode-uri-component` GHSA-vcc3-ghjq-m6fr) is now in the
    history file.
- The code-comment references were all updated in this diff: dependabot.yml,
  both jest configs, build.gradle, spacing-snapshot.mjs,
  check-manifest-overrides.mjs, deps-audit.sh and linking.test.ts. The five
  above were not.

#### D3. Two rules that applied everywhere now load only for some paths

- **Removed from CLAUDE.md:** in the old "Backend" section, "Login nests its
  tokens" (`data.tokens`, `user.userId`, not `user._id`). It moved to
  `.claude/rules/backend-architecture.md`, whose `paths:` are
  `apps/food-waste-backend/**`, `tests/k6/**`, `docker-compose*.yml` and
  `ecosystem.config.js`.
  - Before, it loaded for every task. The code that reads this shape is client
    code:
    `apps/mobile/src/features/auth/store/thunks/registration.thunks.ts:61,104`,
    `apps/mobile/src/features/auth/screens/VerifyPhoneScreen.tsx` and the web
    auth flow. Editing those files no longer loads the rule.
  - The new "Backend response envelope access" section in CLAUDE.md keeps the
    `unwrapBackendResponse` / `response.data.data` part, but not the
    token-nesting part.
- **Removed from CLAUDE.md:** "Frontend Design System - DESIGN.md is binding".
  It moved to `.claude/rules/design-system.md`, whose `paths:` cover
  `apps/mobile/src/**/*.tsx` and `apps/mobile/src/design-system/**`. They do not
  cover the two mobile style modules outside the design system:
  `apps/mobile/src/features/offers/screens/OfferDetailsScreen.styles.ts` and
  `apps/mobile/src/features/orders/screens/CheckoutScreen.styles.ts`.
  - Editing those files no longer loads the governance text: §18 self-review,
    §20 governance event, §19 exceptions.
  - CLAUDE.md Hard Rules 4 and 7 still apply.
- **Relied on the spec:** `token-reduction.md` records the path-scoping as
  intended. It does not mention either of these two gaps.

#### D4. A replaced JSDoc block was left in place, attached to nothing

- **Replaced:** the doc comment of `ReviewsService.findExistingReview` (old doc
  at 86039457, about one review per order, or per thing reviewed without an
  order).
- **Left behind:**
  `apps/food-waste-backend/src/reviews/reviews.service.ts:1398-1412` now has two
  JSDoc blocks stacked above the method. The first is a rewritten version of the
  old doc ("The live review this one would duplicate ... points are not paid
  again"). The second is the new one. Only the second attaches to the method, so
  the first is dead text. Its content is still accurate.

---

### Checked: the removed contract was re-established or retired on purpose (no finding)

- **`order-issues/__tests__/error-code-parity.spec.ts` (deleted):** every
  assertion is re-established in
  `common/errors/__tests__/shared-error-codes.spec.ts`, which also covers three
  more lists. The only references to the old path left are in `.claude/work`
  history.
- **Mobile `reviewErrors.test.ts` source scan of the backend create path, and
  its catalog-declaration check (removed):** moved to backend
  `reviews/__tests__/review-create-error-codes.spec.ts`. It uses the same scan,
  and adds a guard pinned through `RateLimitGuard` metadata. The mobile
  `Record<ReviewCreateErrorCode, ...>` makes a missing copy a type error.
- **Mobile `orderIssueErrors.test.ts` catalog check and
  `CANCEL_NOT_CANCELLABLE_CODES` (removed):** replaced by the shared
  `ORDER_ISSUE_API_ERROR_CODES` and `ORDER_NOT_CANCELLABLE_CODES`, which still
  include `CONFLICT`. The backend `shared-error-codes.spec.ts` covers them. No
  importer of the old symbol remains.
- **`VotingPrizeService.notifyWinners`, `getPrizeWinners` and
  `getLatestCompletedCycle` (removed):** `SeasonWinnerNotifier` (queue + sweep)
  and `SeasonStandingsService.winners` replace them. The push payload
  `type: 'voting_prize'` is kept (`season-winner-notifier.service.ts:259`). The
  old unit tests "survives a push failure", "names the prize" and "nobody to
  notify" have counterparts in
  `voting/__tests__/season-winner-notice.integration.spec.ts`. No caller
  remains.
- **`VotingService.updateCycle` lock lists (removed):** moved to the shared
  `seasonFieldsLockedIn` with identical lists. The web form reads the same
  table.
- **`syncSoldOutStatus` moved from `orders/utils/offer-inventory.util.ts` to
  `offers/utils/offer-stock-status.util.ts`:** the body is identical.
  `SoldOutTransition` is re-exported. The inline copy in `OrdersService.create`
  was replaced by a call, sequential instead of `Promise.all`.
- **`OffersService`: removed status, toggle, reactivate and delete guards.**
  Each is re-established, now also in the write filter: `assertMayToggle`,
  `assertMayReactivate`, `assertMayDelete`, `NO_RESERVATIONS`,
  `TOGGLABLE_STATUSES`.
  - **`update()`:** the end-before-start check now runs only when the window
    `moved`. The stored dates are kept otherwise.
  - **`reactivateOffer`:** the unconditional `isActive: true` and `publishedAt`
    now come from `statusWriteFields`. Every reactivatable judged status is not
    ACTIVE, so they are always written.
  - **`setManualFeatured`:** the featured-cache purge moved to the caller. It is
    still purged on the single route.
- **Admin bulk action, `buildBulkUpdate` (removed):** bulk unfeature no longer
  clears `isFeaturedAuto`, and bulk enable/disable now refuse what the single
  route refuses.
  - **Relied on the spec:** `review-followups-2026-10.md:339` says this is
    intended, to match the single route.
  - **Visible effect:** after a bulk unfeature, an auto-featured offer stays
    featured (`isFeatured = manual || auto`) until `autoUnfeature` drops it.
- **`restoreOffer` to DRAFT (removed):** retired on purpose. The offer is
  restored in the status the machine allows. The web key
  `actions.restoreConfirm` was removed and is not referenced anywhere (spec line
  341 confirms).
- **`OrderEventsListener.processOrderLoyalty` outer try/catch (removed):** the
  broker now Nacks and redelivers.
  - Retired on purpose; the commit title says so.
  - The missing retry delay or redelivery cap is already an open task:
    `review-followups-2-2026-10.md:62-64`.
- **`GamificationService.awardReviewPoints` `reason` field and the "loyalty
  account not found" branch (removed):** no caller reads `reason`. A missing
  account is now created by an upsert in the review transaction.
  `LoyaltyService.addPoints` no longer throws on a badge or leaderboard failure.
  That is retired on purpose: `afterPointsCredited` says why.
- **`ReviewsService.incrementShareCount` `platform` / `metadata.shares`
  (removed):**
  - No client or backend reader. Searched for `metadata.shares` / `shares:` in
    apps and packages.
  - Migration 20261025-01 removes the stored lists.
  - The controller no longer reads the body.
- **Reviews without an order (removed):** shared `CreateReviewRequest.orderId`
  and `CreateReviewSchema` are now required. The only client create path (mobile
  `ReviewModal` and the offline queue) always sends an order.
- **`ratingDistribution` keys `rating_<n>` to `'<n>'`:**
  - The web page reads both keys, and removing the fallback is an open task in
    the spec.
  - The example at `reviews/reviews.md:902-906` still shows `rating_<n>`. That
    file's top section (line ~70) records the change and states that it
    overrides the sections below.
- **`PushNotificationService.send`, `ensureFirebaseInitialized()` call
  (removed):** replaced by an `isInitialized()` check that returns
  `PUSH_UNAVAILABLE`. The method is still used by the other four call sites.
- **Removed i18n keys** (web `restoreConfirm`, `lockedNotice`) have no remaining
  reference. The mobile discount keys now take `{{percent}}`, and every call
  site passes it.
- **CLAUDE.md sections removed in 122dbcd8:** each one is now in
  `backend-architecture.md`, `domain.md`, `web.md`, `mobile.md` or
  `design-system.md`. The scope changes are in D3.
- **`backend.md` Domain-First block (removed):** condensed into the CLAUDE.md
  "Domain-First Development" paragraph.
- **`queue-concurrency.spec.ts` sum and `.env.example` checks (rewritten):** the
  pool-share and `.env.example` assertions are still there, now counted per
  handler.
- **Backend `eslint.config.js` ignore `**/migrations/**` became
  `scripts/migrations/**`:** this newly lints `src/database/migrations`, as
  intended. `test/migrations` is no longer ignored, but the `lint` script only
  covers `src`.

## Lens 3 - Claims check, 86039457..7353c784 (PR #159)

Claims checked: ~72. Falsified: 5 (F5 depends on how "arm" is read). Line
numbers are at 7353c784. Verified claims are not listed.

### F1 - The urgent list does not filter `isActive`

- Claim: "Both lists hold only visible offers (`isActive: true`), so showing or
  hiding one changes both." Sources: the comment above
  `DISCOVERY_LISTS_CHANGED_BY` in
  `apps/food-waste-backend/src/offers/offers.service.ts:408-409`, and
  `.claude/work/review-followups-2026-10.md:352`: "both lists filter
  `isActive: true`".
- Falsified by: `offers.service.ts:2857` `fetchExpiringOffers` (the urgent
  list). Its filter at `:2869-2872` is
  `{ status: ACTIVE, availableUntil: { $lte, $gte } }`, with no `isActive`. Only
  the featured query (`:2594`) has `isActive: true`. The urgent list therefore
  keeps a hidden ACTIVE offer even after it is rebuilt.

### F2 - The stock-status sync does not follow every availability write

- Claim: "this must follow every write that changes availability ... The one
  rule for all of them". Source:
  `apps/food-waste-backend/src/offers/utils/offer-stock-status.util.ts:8-14`.
- Falsified by: `offers.service.ts:2116`/`:2141` `reserveQuantity`
  (`$inc reservedQuantity`) and `:2212`/`:2214` `cancelReservation`
  (`$inc reservedQuantity: -quantity`). Neither calls `syncSoldOutStatus`. Both
  can be reached over HTTP, at `offers.controller.ts:956` and `:988`. A
  reservation that takes the last bag leaves the offer ACTIVE, and a cancelled
  reservation leaves it SOLD_OUT.

### F3 - "The broker's copy of the same event is requeued"

- Claim: "EventEmitter cannot retry ... the broker's copy of the same event is
  requeued and finishes the order." Source:
  `apps/food-waste-backend/src/loyalty/listeners/order-events.listener.ts:55-57`.
  Commit ad795b5a says the same: "processOrderLoyalty throws so RabbitMQ
  requeues ... the in-process handler logs".
- Falsified by:
  `apps/food-waste-backend/src/common/services/event-bus/event-bus.service.ts:75-80`.
  `emit` sends each event to RabbitMQ or to EventEmitter2, never to both. When
  the in-process handler receives an event, no broker copy of it exists. A
  failure there is only logged, and nothing redelivers it.

### F4 - An over offer can go back on sale without reactivation

- Claim: "An offer that is over (expired or cancelled) goes back on sale only
  through reactivation". Source:
  `apps/food-waste-backend/src/offers/utils/offer-status-machine.util.ts:45-46`.
  The spec says the same at `.claude/work/review-followups-2026-10.md:69-70`
  ([x]): "an expired offer cannot be put back on sale".
- Falsified by: `offers.service.ts:1599` `assertMayUpdate`. It judges the window
  only `if (window?.moved)` (`:1614`). Take a SOLD_OUT offer whose
  `availableUntil` has passed, so `judgedStatus` treats it as over, and send an
  `update` that changes only `totalQuantity`. It passes the guard. Then
  `statusFollowsQuantity` (`:1961`) routes the write through `syncSoldOutStatus`
  (`:2037`), which moves SOLD_OUT to ACTIVE. The offer is back on sale, with no
  reactivation, no new window and no reset counts.

### F5 - "One cross-read arm" (interpretive)

- Claim: commit 95b9c322 says "plan.sh keeps one cross-read arm (shared codes
  now live in packages/shared)". `.claude/work/review-followups-2026-10.md:438`
  says "only the AASA arm is left".
- Falsified by: `scripts/ci/plan.sh:62-80`. The cross-read block still has three
  arms: AASA at `:69`, `apps/mobile/src/i18n/locales/*` (mobile+backend) at
  `:73`, and `apps/web/src/messages/*` (web+backend) at `:77`. The claim is only
  true if "arm" means a backend-to-mobile arm.

### Not verified (not reported as findings)

- The test counts and Stryker survivor counts in the PR body, the commits and
  the spec (for example "200/200 green", "28 killed, 21 equivalent", "check:docs
  38 of 38"). Checking them would mean running the suites. None were
  contradicted by the code I read.

## Lens 4 - Verification gap: `git diff 86039457..7353c784` (PR #159)

Scope read: every behavioral hunk of the backend (loyalty, voting, reviews,
offers, admin offers, notifications, orders, sustainability, migrations,
constants), web (admin offers, admin voting + winners, CycleFormDialog,
VotingDashboard, merchant offers, merchant reviews, types, lib), mobile
(StreakCard, prize tiers, leaderboard components and screen, error maps,
linking), packages/shared (code lists, season utils, app scheme), root
package.json overrides, knip, Stryker config, scripts (plan.sh,
check-module-readmes, mutate-changed, test-db-local). Screened out as
non-behavioral: module READMEs, `.claude/` docs, Swagger `example`/description
text (itself checked by `api-response-examples.spec.ts`), comment-only path
renames, type-only `CycleStatus` typing.

Tests read (not just named): loyalty `streak-season-caps`, `order-once`,
`point-reason-codes`, `prize-claim-place` (integration),
`prize-claim.service.spec`; voting `season-standings`,
`season-discount-percent`, `season-field-locks`, `season-winner-notice`
(integration), `voting.cron.spec`, `season-predicates.spec`; reviews
`review-create-structured`, `review-moderators`, `review-access`,
`review-analytics-scope` (integration), `review-create-error-codes.spec`;
database `one-live-review-per-order`, `review-metadata-shares`; offers
`offer-update-lifecycle` (integration), `test/flows/offer-counts-integrity`,
`offer-status-machine.util.spec`, `offer-management-bulk.spec`; orders
`order-idempotency` (new section); notifications `notification-send-admin-only`,
`notification-queue`, `owed-notice-registration`; `shared-error-codes.spec`; web
`admin-offers-bulk`, `voting-page-save`, `cycle-form-locks`,
`season-discount-percent`, `offers-page-errors`, `reviews-page`; mobile
`StreakCard`, `PrizeTierCards`, `prizeTiers`, `DiscountClaimModal`,
`reviewErrors`, `orderIssueErrors`; `scripts/__tests__/plan.test.mjs`,
`check-scripts.test.mjs` (both run, 53/53 pass).

Mutation run: one (below), against real MongoDB via `test:db:local`; file
restored from a byte copy, `git diff --quiet` clean, `git status` clean.

---

### Regression gaps

#### RG-1 Admin restore of a deleted offer: the DRAFT branch and the status guard

- Behavior: `OfferManagementService.restoreOffer`
  (offer-management.service.ts:706-731) (a) restores to DRAFT when the status
  machine row allows DRAFT (a deleted offer stored in ACTIVE / SOLD_OUT
  in-window / DRAFT / SUSPENDED), else keeps the stored status; (b) writes only
  `{ isDeleted: true, status: offer.status }` and answers 409 `OFFER_CHANGED`
  when the offer is still deleted but its status moved between read and write.
- Smallest regression, applied together: line 707 always keeps `offer.status`
  (DRAFT branch dead), and line 711 drops `status: offer.status` from the filter
  (the 409 branch becomes unreachable, a concurrent status change is written
  over).
- Result: `test/flows/offer-counts-integrity.integration.spec.ts` +
  `src/offers/**` integration: 7 suites, 399 tests, all pass. Every restore test
  seeds a CANCELLED deleted offer (whose row has no DRAFT exit) and the race
  tests only flip `isDeleted`, which the remaining `isDeleted: true` filter
  still catches. No unit spec references `restoreOffer` (searched
  `src/**/*.spec.ts`).

#### RG-2 Cross-module wiring of the new constructor dependencies

- Behavior: `OfferManagementService` now injects `OffersService` (AdminModule
  imports OffersModule); `PrizeClaimService` (LoyaltyModule) injects
  `SeasonStandingsService` (VotingModule now exports it); `VotingService` /
  `VotingPrizeAdminService` inject `SeasonStandingsService`,
  `SeasonWinnerNotifier` and the PrizeClaim model.
- Smallest regression: remove `SeasonStandingsService` from
  `VotingModule.exports`, or `OffersModule` from `AdminModule.imports`. Nest
  fails at boot.
- Would anything fail: no. Every spec that builds these classes uses a
  hand-listed `TestingModule` or `new X(...)`;
  `database/__tests__/mongoose-options.spec.ts` states "Nothing boots AppModule
  in a test"; the only module-metadata assertions are
  `owed-notice-registration.spec.ts` (NotificationsModule exports BullModule,
  processors and sweeps in providers) and `order-issues.module.spec.ts`; CI
  `build-image.sh` only smoke-tests native modules in the image, it does not
  start the app. Not mutated (DI wiring; inferred from the search above).

#### RG-3 Web admin winners page: the claim's discount percent

- Behavior: `admin/voting/winners/page.tsx` shows a discount claim's percent
  (`resolveSeasonDiscountPercent(selectedClaim.discountPercent)`) only when
  `prizeType === 'discount'`.
- Smallest regression: drop the `prizeType === 'discount'` guard (a grand-prize
  claim shows "10%"), or render `selectedClaim.discountPercent` raw (a legacy
  claim shows an empty percent).
- Would anything fail: no. No web test imports `winners/page` (searched all
  `*.test.ts(x)` for the path, `PrizeClaimsSection`, `discountValue`); only the
  keys' existence is covered by the used-keys / locale checks.

#### RG-4 Mobile LeaderboardScreen and PrizeInfoModal: percent source and the 0-point tier

- Behavior: `LeaderboardScreen` resolves the percent from
  `claimStatus.discountPercent` first, then `activeCycle.discountPercent`, and
  passes it to PrizeTierCards, PrizeInfoModal, DiscountClaimModal and the
  `discountBand` cutline; it now derives `userTier` through `getUserTier` (0
  points -> `none`). `PrizeInfoModal` prints the percent in `prizeDiscount` /
  `prizeDiscountDesc`.
- Smallest regression: swap the two candidates (an ended season's claim screen
  shows the new season's percent), omit `discountPercent` on `<PrizeInfoModal>`
  (always 10), or keep the old `getRowTier(userEntry.rank, ...)` call (a 0-point
  user inside the top ranks is marked on the grand-prize card the server refuses
  with PRIZE_NO_POINTS).
- Would anything fail: no. No test renders `LeaderboardScreen` or
  `PrizeInfoModal` (searched by symbol; `LeaderboardRow.test.tsx` and
  `countdown.test.ts` both say the screen "had no tests"). `getUserTier`,
  `PrizeTierCards` and `DiscountClaimModal` are tested in isolation only.

#### RG-5 Credential masking in the new local-DB scripts

- Behavior: `scripts/test-db-local.sh` and `scripts/mutate-changed.sh` read
  MONGO_ROOT_USERNAME / PASSWORD from the root `.env` and mask them in the
  output with `sed "s#${PE}#***#g"` (URL-encoded form only).
- Smallest regression: drop the `sed` mask, or mask the raw instead of the
  encoded value. The live password reaches the agent transcript.
- Would anything fail: no. Neither script is referenced by any test
  (`scripts/__tests__/*` cover plan.sh, check-* scripts and merge-test-shards
  only) and neither runs in CI.

---

### Missing-adoption gaps

#### MA-1 New response fields hand-mirrored instead of using the generated types

- Behavior: the PR adds `BulkOfferActionResultDto` (`failedReasons`,
  `failedCount`) and `discountPercent` on the season and the prize claim, and
  regenerates `api.generated.ts` with them (`BulkOfferActionResultDto` at
  :10622). The clients read them through hand-written types instead: web
  `types/admin.ts` `BulkOfferActionResult`, web `types/voting.ts`
  `VotingCycleRow.discountPercent` / `PrizeClaimRow.discountPercent`, mobile
  `voting.types.ts` `VotingCycleData.discountPercent`.
- Smallest regression: the backend renames `failedReasons` (or the web type
  misspells it). The admin page then labels every refusal "other" and keeps
  going.
- Would anything fail: no. `admin-offers-bulk.test.tsx` mocks
  `useBulkOfferAction` and feeds `onSuccess` a hand-built result; the backend
  suites assert the backend's own reply. This is the "backend type <-> frontend
  type" chain that `registration-chains.md` lists as having no proof, extended
  by this PR where a generated type was available.

#### MA-2 `ORDER_NOT_CANCELLABLE_CODES` has no thrown-code check

- Behavior: the shared list now drives mobile `isNotCancellable` ("can no longer
  be cancelled" copy). `REVIEW_CREATE_ERROR_CODES` got a create-path scan
  (`review-create-error-codes.spec.ts`); this list got only the catalog-presence
  check in `shared-error-codes.spec.ts`.
- Smallest regression: the cancel path (`order.service.ts:1657`,
  `order-cancellation.util.ts:52`) answers another catalog code instead of
  `ORDER_NOT_CANCELLABLE`; the app falls back to the generic copy.
- Would anything fail: no. No backend test asserts `ORDER_NOT_CANCELLABLE` is
  thrown (searched `src` and `test` specs; the other three codes in the list are
  asserted in `cancel-window.integration.spec.ts` and
  `delivery-inventory.integration.spec.ts`).

---

### Broken-verification gaps

None found in the tests read. (`voting.cron.spec` stuck-tally cases are
mock-call checks, but `season-standings.integration.spec.ts` "a tally left in
TALLYING" covers the real path; `admin-offers-bulk.test.tsx` mocks the hook,
folded into MA-1.)

---

### Checked and dropped (covered by a test that would fail)

Listener Nack/requeue and the legacy log-not-throw path; `afterPointsCredited`
never throwing; login-streak `seasonCountedAt` unset on a failed credit;
season-guarded purchase undo; review points in the review transaction and
account upsert; one live review per order (+ migration, index build, deleted
review frees the order); moderator routes and admin-only delete; share count
without `metadata.shares`; rating distribution keys (backend + web fallback);
frozen standings, claimable season, `hasGrandPrize`, 0-point refusal (frozen and
live), discount percent (create, default, change, lock after claim, legacy claim
reads 10); updateCycle status-guarded write (409); stuck tally resume; admin
bulk offer actions (counts, reasons, order, dedupe, purge, audit); offer status
machine on every route; `syncSoldOutStatus` parity for order creation;
location-manager streak; notification send routes 403; Firebase-off settles,
device-token ObjectId cast; processor `onFailed` early return; owed-notice
registration; StreakCard season cap row; mobile/web error-code maps; plan.sh arm
removal (scan test); check-module-readmes; web admin voting save, cycle locks,
merchant offers errors. Not verified: whether removing the root `@babel/core`
devDependency fails the mobile suite (lockfile not mutated); Stryker itself has
no CI run but fails loudly when invoked, so not a silent gap.

## Status note (2026-11-12)

A findings record for PR #159. Its fix waves merged; what stayed open is carried
in `review-followups-2-2026-10.md` and `open-work-2026-11-12.md`.
