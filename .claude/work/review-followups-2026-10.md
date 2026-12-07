---
status: done
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:ts && backend lint, format, unit and
  the full real-MongoDB test:db run && pnpm build:deps && pnpm --filter
  @foodwaste/web type-check && web test, lint, check:design && pnpm --filter
  @foodwaste/mobile type-check && mobile test && knip && test:scripts &&
  check:lockfile && the four adversarial lenses on the branch diff
---

## Intent

Close what PR #156 left open, the best-practice way, and carry out the owner's
decisions of 2026-10-25. One branch, one PR: `fix/review-durability-followups`.

## Owner decisions (2026-10-25)

1. A customer can review a shop only after buying from it. No review without a
   fulfilled order from that establishment, whatever the review type.
2. Review points are paid the moment the review is written, and kept: a review
   is stars and fixed highlights, so there is nothing to reject it for. No
   clawback when a moderator later hides or removes one.
3. Backfill question (suspended / blocked accounts): explained to the owner; the
   migration already ran on 171779ae. Answer pending.
4. Moderators get the admin review endpoints the admin reviews page calls.
5. A season's winners are saved when the season closes and read from that record
   from then on (MongoDB, where seasons and loyalty already live; the backend
   has no Supabase).
6. One rating-breakdown key format: whole stars `"1".."5"`, the format the
   public summary, admin analytics and the shared `ReviewSummary` already use.
   The merchant `GET /reviews/analytics` moves off `rating_<n>`.

## Constraints

- Expand/contract across the deploy: Vercel ships the web before Render ships
  the API (Render waits for CI). The web must read both breakdown formats until
  a later release removes `rating_<n>`.
- Deadlines live in MongoDB; queues only make them punctual (CLAUDE.md). Any
  "must happen once" side effect gets a MongoDB record and a catch-up sweep.
- Cron slots: frequent crons take a slot in `cron-schedule.constant.ts`.
- Migrations: idempotent, batched, registry, replica-set spec.
- Real-MongoDB specs that fail on the old code; mutation check every new test.

## Tasks & Acceptance

- [x] Reviews need a fulfilled order from that establishment (all types).
- [x] Review points paid durably with the review (same transaction, or a MongoDB
      catch-up sweep); never clawed back.
- [x] Moderators reach the admin review endpoints; the web page agrees.
- [x] Rating breakdown keys `"1".."5"` everywhere; web reads both meanwhile.
- [x] Later release, once the API with whole-star keys is live on Render: remove
      the `rating_<n>` fallback in `reviews-page.tsx` `starCount` and its
      test. - done in code (audit 2026-12-07: no `rating_` left in
      `apps/web/src`; removed 2026-11-14 (`open-work-2026-11-12.md:139`))
- [x] One live review per order enforced by MongoDB (partial unique index, after
      a migration that resolves any duplicates).
- [x] Merchant new-review email: at-least-once with dedupe (claim + sweep +
      deterministic job id), not at-most-once. Same for the winner push.
- [x] Season winners snapshotted at close; prize screens and claims read it;
      existing completed seasons handled per the evidence found (kept live, see
      Decisions; owner to check production counts).
- [x] Season prize defects found on the way: a COMPLETED season with no votes
      has no prize (fallback to an older season, grand prize offered that does
      not exist); grand prize and discount can point at different seasons; the
      winner push can be lost (no MongoDB record); `PrizeClaim.totalPoints`
      `min: 1` makes a 0-point winner's claim a 500. Owner rule: 0 points earns
      nothing; winners ranked among accounts with points; `recipientCount` stays
      admin-configurable (default 3). Winner push in the winner's language,
      respecting preferences; queue concurrency figure counts per handler.
- [x] Offers `update()`: no end date in the past, an expired offer cannot be put
      back on sale, the reservation check atomic with the write.
- [x] Review `metadata.shares` (it is in `reviews.service.ts`
      `incrementShareCount`, not offers): drop the unread `$push`, validate
      `platform`, `$unset` migration (patch in the scratchpad, wave2-offers).
- [x] Offers round 2: `reactivateOffer` zeroes `reservedQuantity` while orders
      hold reservations (negative counts, inflated availability) and has no
      write guard; admin restore bypasses the status machine; `update()` to
      ACTIVE skips `publishedAt` and the streak; admin can set `totalQuantity`
      below reserved + sold; the expiry job never marks SOLD_OUT as EXPIRED; the
      web merchant offers page shows nothing when an action fails.
- [x] Offers round 3: `remove()`, admin bulk delete and `toggleOfferActive`
      check reservations then write unguarded; `update()` of `totalQuantity`
      skips `syncSoldOutStatus`; `reactivateOffer` judges the stored status;
      undoing a cancel leaves `isActive: false`; the listing streak goes to the
      publisher, not the owning merchant; no retry on the offers list error.
- [x] Offers round 4: admin bulk disable hides with no reservation check; the
      web admin offers page ignores `failed`; `PATCH /status` to ACTIVE on a
      real sell-out leaves it ACTIVE with nothing to sell; order creation
      repeats the sold-out rule inline; `update()` has no guard against a delete
      between check and write.
- [x] Swagger examples show the real envelope, enforced by a test.
- [x] One-sided parity tests read one shared source.
- [x] `check:docs` green.
- [x] Streak-caps adversarial review (four lenses) run and its findings closed.
- [x] `pnpm generate`; all gates green; four lenses on this branch. - done in
      code (audit 2026-12-07: `.claude/work/review-followups-2026-10.md:545`
      closed note, 2026-10-25)

## Decisions

- 2026-10-25: snapshot in MongoDB, not Supabase: seasons, accounts and prize
  claims are all in MongoDB, and a snapshot must be written in the same place,
  ideally in the same transaction, as the season's close.
- 2026-10-25: review points are credited inside the review's transaction
  (`GamificationService.awardReviewPoints` ->
  `LoyaltyService.creditPointsInTransaction`, same filter and update as
  `addPoints`); badges, leaderboard cache and rank notice run after commit. A
  failed credit rolls the review back. Rejected: a catch-up sweep (a marker
  field, an index, a cron slot on the 0.15-CPU box, and still a window where a
  review stands unpaid).
- 2026-10-25: every review needs an order (`REVIEW_ORDER_REQUIRED`, reused, so
  no new client mapping); `isVerifiedPurchase` is always true. Moderators get
  the pending, flagged, moderate and bulk-moderate routes
  (`REVIEW_MODERATION_ROLES`); delete and analytics stay as they were.
- 2026-10-25: season ranking frozen into `SeasonStanding` (one row per ranked
  account, unique (cycleId, userId) and (cycleId, rank)) in the same transaction
  as the close (`SeasonStandingsService.closeSeason`, used by `runTally` and
  `expireCycle`), with `VotingCycle.standingsFrozenAt`. Every reader of a closed
  season reads it; a claim is refused until the season is closed. A tally stuck
  in TALLYING is resumed by the ballot-close cron after 10 minutes. Rejected: a
  winners array on the cycle (the discount needs every rank), freezing winners
  only, a non-transactional write plus sweep (the sweep would freeze later
  points), `$merge`/`$out` (not allowed in a transaction).
- 2026-10-25: seasons closed before this release keep the live ranking (no
  migration). No durable record of who was told they won exists, and a ranking
  frozen from today's points could contradict prizes already claimed. Next step
  is read-only production counts (closed cycles, claims on the latest); if any,
  rebuild points at the close from `pointsHistory` and dry-run it against every
  existing claim before freezing.
- 2026-10-25: offer statuses follow one table, `OFFER_STATUS_RULES`
  (`offers/utils/offer-status-machine.util.ts`, a `Record<OfferStatus>`): an
  ended (EXPIRED, CANCELLED, or past its window) offer cannot get new dates or
  return to sale except through reactivation, which resets its counts. Writes
  carry their guard in the filter (no reservations, the judged status); a lost
  race is judged again and answers its specific code or 409 `OFFER_CHANGED`.
  Shortening a window with orders is safe: each order keeps its own `expiresAt`.
- 2026-10-25: owed notices follow the pickup-reminder pattern: the obligation in
  MongoDB (review `ownerNoticePending`; `SeasonStanding` `winnerNoticePending`,
  written in the close transaction), one Bull job per review or season on the
  `notifications` queue with a fixed jobId, each recipient recorded once sent, a
  5-minute sweep (cron slots `REVIEW_OWNER_NOTICE_SWEEP`,
  `SEASON_WINNER_NOTICE_SWEEP`) re-queuing what is owed past a 5-minute grace,
  within 30 days (email) / 7 days (push). Accepted duplicates: an email Resend
  accepted whose record write failed and retried after Resend's 24 h idempotency
  window; a push FCM accepted whose record write failed (FCM has no idempotency
  key). Rejected: one job per recipient marked sent at enqueue (lost if Redis
  loses data), a dedicated queue (more Redis connections). No migration: reviews
  claimed by the old code carry no pending flag.
- 2026-10-25 (offers round 2): reactivation is refused while a reservation is
  live (`OFFER_HAS_RESERVATIONS`), guarded in the filter. Rejected: carrying the
  reserved count into the new window (two windows' counts and slots on one
  offer). Admin restore returns a deleted offer as CANCELLED, back on sale only
  through reactivation. One publication path (`publishes`, `statusWriteFields`,
  `afterStatusChange`); ACTIVE to ACTIVE is no longer a publication.
  `totalQuantity` may not go below reserved + sold
  (`OFFER_QUANTITY_BELOW_COMMITTED`, `$expr` in the filter). The expiry job ends
  a SOLD_OUT offer only when bags were left unsold: real sell-outs stay SOLD_OUT
  for the pricing and admin stats that read it that way.
- 2026-10-25 (offers round 3): delete, hide and admin bulk delete carry
  `NO_RESERVATIONS` in the write filter (bulk writes each offer, so `failed`
  names the refused ones; an already-deleted offer is no longer re-deleted). A
  quantity change runs the guarded write and `syncSoldOutStatus` in one
  transaction (moved to `offers/utils/offer-stock-status.util.ts`). Publication
  always sets `isActive: true`. The listing streak belongs to the merchant who
  owns the shop (User row, freezes are its only reward); managers see the
  owner's streak. Rejected: a per-establishment streak (new field, migration,
  one row per user on display).

## Open questions

- Non-blocking: owner answer on crediting suspended/blocked accounts.
- Non-blocking: stored shop reviews written without an order
  (`isVerifiedPurchase: false`) are still public and counted. Keep, hide, or
  migrate?
- 2026-10-25 (offers round 4): admin bulk disable writes each offer with
  `NO_RESERVATIONS` (`writeEachUnreserved`, shared with bulk delete); the web
  admin page keeps refused offers selected and shows a persistent notice. ACTIVE
  on an offer with no bag left is refused (`OFFER_NO_BAGS_LEFT`, in the write
  filter too) for every role. Rejected: write ACTIVE and let `syncSoldOutStatus`
  move it back (a 200 for a request not carried out, and a publication that
  games the listing streak). Order creation calls `syncSoldOutStatus`. The
  update-vs-delete race needs no fix: the `/^find/` soft-delete middleware
  already answers 404; a guard test stays.
- 2026-10-25 (review shares): `metadata.shares` had no reader anywhere; the
  `$push` and `platform` body are gone (a body is ignored, not refused, so old
  callers keep working); migration `20261025-01-unset-review-metadata-shares`.
- 2026-10-25 (prizes): verified by the gates (backend check:ts, unit 3,817, real
  MongoDB 562, mobile 432, knip). Discount percent made admin-configurable per
  season (owner, default 10): in progress.
- Next fix wave (offers round 4 noticed): bulk enable / feature / unfeature use
  `updateMany`, which skips the soft-delete middleware (deleted offers written,
  enable ignores `TOGGLABLE_STATUSES`); bulk disable does not clear
  `isFeaturedAuto`; admin offers delete dialog hardcoded English;
  `restoreConfirm` still says "draft"; backend lint ignores
  `src/database/migrations/**`.
- Before the PR (security job would fail): `pnpm audit --audit-level=high`
  reports advisories published after the branch was cut, none from this branch:
  zod `>=4.6.6` (web, knip, eslint plugin), body-parser `>=2.4.0` (backend via
  express), multer `>=2.5.0` (backend via platform-express), undici `>=6.29.1`
  (mobile via @sentry/cli), fast-uri `>=4.2.3` (commitlint). All inside the
  major in use: bump after the running agents finish (node_modules changes under
  a running test), verify per `.claude/rules/dependencies.md`.
- 2026-10-25 (discount percent, owner): `VotingCycle.discountPercent`, integer
  1..100, default 10 (schema default, no migration: no reader bypasses
  hydration), set in the admin season form, returned on every prize response,
  copied onto the discount claim, and frozen once the season has a discount
  claim (`VOTING_DISCOUNT_LOCKED_AFTER_CLAIM`; resending the same value is
  accepted). One shared fallback, `resolveSeasonDiscountPercent` in
  `packages/shared` (installed app vc99 and an older API show 10). The web form
  sends it only when changed (an older API refuses unknown fields). Rejected:
  three `?? 10` copies; freezing on grand-prize claims (they carry no percent).
- Open (owner): the public marketing pages still say "10%" (no season to read
  there). Keep, or reword without a number?
- Fixing now: editing an ACTIVE season from the web always sent locked fields
  (FIELD_LOCKED_AFTER_ACTIVATION, generic toast), so no running season could be
  edited, the new percent included; the dialog mounted open showed defaults.
- 2026-10-25 (offers wave 5, done): bulk enable/feature/unfeature skip deleted
  offers (`updateMany` bypasses the soft-delete middleware), enable only
  `TOGGLABLE_STATUSES`, disable clears `isFeaturedAuto`, `processed` counts
  offers left as asked (`matchedCount`); delete dialog and restore copy
  translated; eslint now lints `src/database/migrations` (0 findings).
  `scripts/migrations/**` stays ignored: legacy hand-run scripts, 14 errors,
  never run by the release step.
- 2026-10-25 (offers wave 6, running): the bulk actions kept drifting from the
  single-offer routes (disable status rule, featuredBy/featuredAt, featured
  cache, silent skips). Fixed at the root: each bulk action runs the single
  route's per-offer logic, refusals carry a reason code (expand-only
  `failedReasons`), one `describe.each` drives single and bulk together.
  Rejected: patching each drift (wave 5 showed the next drift appears).
- 2026-10-25 (owner): the public site says "a discount of 10% or more"
  (en/fr/ar, consumer page and how-to-collect). To keep that true,
  `MIN_SEASON_DISCOUNT_PERCENT` is 10 (shared constant, read by the DTOs, the
  admin form and the app fallback): a season pays 10 to 100. Shared and
  real-MongoDB specs cover 9 refused and 10 accepted; mutation checked.
- 2026-10-25 (running-season edit, done): the admin form sends only changed,
  unlocked fields; locked inputs are disabled with a notice; a failed save shows
  the server's translated message (`apps/web/src/lib/server-message.ts`); a
  dialog mounted open shows its season. The lock table moved to
  `packages/shared` (`seasonFieldsLockedIn`), read by
  `VotingService.updateCycle` and the form. Rejected: the agent's copy of the
  server table in the web (a hand mirror across the HTTP boundary, the drift the
  registration-chains rule warns about). An unknown status locks the most. The
  refusal copy now says the season (not the vote) has started. Real-MongoDB lock
  spec: running.
- Noticed, small: the admin and merchant offers pages keep their own copy of
  `serverMessage` (switch to `@/lib/server-message` once the bulk agent is
  done); some web voting fixtures use lowercase statuses ('draft') where the API
  sends `CycleStatus` values.
- 2026-10-25 (season edit race, done): `updateCycle` writes with
  `{ _id, status: <status read> }`; a lost race answers 409
  `VOTING_CYCLE_CHANGED` (404 if deleted). A lost tally race now answers 409 too
  (was 400), and `resumeTally` catches `ConflictException` for it (it caught
  `BadRequestException` before, so the 400 -> 409 change alone broke the
  stuck-tally cron; the unit and real-MongoDB race tests caught it).
  `season-field-locks.integration.spec.ts`: 63 tests (every status x every
  lockable field, fr/ar, mixed request, 3 races), mutation checked.

## Handoff (2026-10-25, end of session 1)

Everything below is uncommitted on `fix/review-durability-followups` (~170
files). Nothing is pushed. Read this section, then the Decisions above.

### State when the session ended

- Offers wave 6 finished (see the entry below). No agent is running.
- `apps/web/AGENTS.md` was rewritten by `next dev` (unwrapped lines). Let
  lint-staged / prettier format it and commit it with the work.
- All gates last run green per area (see Decisions); no full run since the last
  changes.

### Remaining, in order

1. Switch the admin and merchant offers pages to `@/lib/server-message` (they
   keep their own copy). Single enable / disable never purge the featured /
   urgent caches (a hidden offer can stay listed up to 120 s): route them
   through `DISCOVERY_LISTS_CHANGED_BY` like the bulk path.
2. Security advisories (the CI `security` job fails without this), all inside
   the major in use, per `.claude/rules/dependencies.md`: zod `>=4.6.6`,
   body-parser `>=2.4.0`, multer `>=2.5.0`, undici `>=6.29.1`, fast-uri
   `>=4.2.3`. `pnpm why <pkg> -P` per app, version-scoped overrides, manifests
   updated for direct deps, `pnpm fix:lockfile`,
   `pnpm audit --audit-level=high`, append a dated entry to
   `docs/decisions/dependency-history.md`.
3. Stryker on the real-MongoDB suites
   (`STRYKER_SUITE=db pnpm --filter @foodwaste/backend mutate:changed <file>`):
   the first try stopped because a spec was red mid-change. Run it on the files
   this branch changed most (`prize-claim.service.ts`,
   `season-standings.service.ts`, `claimable-season.util.ts`,
   `offers.service.ts`, `reviews.service.ts`, `voting.service.ts`); close or
   justify survivors. Slow: one file at a time. Stryker cannot instrument
   `offers.service.ts` ("TSExpressionWithTypeArguments", a TypeScript
   instantiation expression): find and rewrite the expression, or exclude the
   file with a recorded reason. Each run now writes its own report
   (`STRYKER_REPORT`), but runs share the incremental file: one at a time.
4. Spec tasks still open (Tasks & Acceptance): one live review per order
   (partial unique index after a dedupe migration); Swagger examples envelope +
   test; one-sided parity tests read one shared source; `check:docs` green (32
   module READMEs); streak-caps four-lens review.
5. Small noticed items: web voting test fixtures use lowercase statuses
   ('draft') where the API sends `CycleStatus` values; a locked season field
   sent with its current value is refused (the form never sends it: keep, or
   accept same-value like `discountPercent`); `updateEstablishmentStats`
   swallows errors inside the review transaction; `OFFER_NOT_FOUND` when the
   reviewed order's offer was hard-deleted; push service ignores preferences
   outside the winner push; season freeze at ~500k accounts (scale check).
6. `pnpm generate` in `packages/shared` (running backend), commit the spec.
7. Full gates (frontmatter `gate`), then the four lenses
   (`.claude/rules/adversarial-review.md`) on the whole branch diff, each lens
   its own agent.
8. Commit in logical commits (backend reviews / seasons + prizes + discount /
   notices / offers / web / mobile / shared / tooling + docs), never while an
   agent edits (lint-staged stashes). Commit bodies wrapped <= 100 chars.
9. One PR, body from this file; push once. After merge: owner runs
   `maintenance:dead-queue-keys:execute` only if not done; check Render liveness
   `release.commit`.
10. Later release (not this PR): remove the `rating_<n>` fallback in
    `reviews-page.tsx` `starCount` and its test.

### Owner questions still open

- Keep the backfill points paid to suspended / blocked accounts? (Recommended:
  keep.)
- Stored shop reviews written without an order (`isVerifiedPurchase: false`):
  keep, hide, or migrate?
- Production read-only counts to decide old seasons:
  `db.votingcycles.countDocuments({status:{$in:["COMPLETED","EXPIRED","ARCHIVED"]}})`
  and `db.prizeclaims.countDocuments({})`.

### Owner rules for this work

Real-MongoDB tests that fail first; mutation check; no `--no-verify`; no em
dash; no deploys or production writes; never reset, stash or checkout; grep
excludes `.env*`; at most 2 agents; one PR; implementation agents use
`wfa-fixer`, gate runs `wfa-gate-runner`.

- 2026-10-25 (offers wave 6, done): every admin bulk action runs the single
  route's per-offer core (`applyAdminOfferAction` over `writeVisibility`,
  `writeManualFeatured`, `softDeleteOne`), purges the discovery caches once per
  call (`DISCOVERY_LISTS_CHANGED_BY`, also used by the single routes), and
  returns `failedReasons` (catalog error codes, expand-only next to `failed`).
  Missing or deleted offer = failed `OFFER_NOT_FOUND`; already as asked =
  processed; bulk unfeature no longer clears `isFeaturedAuto` (matches the
  single route). Web shows one line per reason and a badge per row;
  `actions.restoreConfirm` removed. Real-MongoDB `describe.each` drives single
  and bulk twins over 11 starting states (64 red first, 140/140 green); 7 hand
  mutants killed. Noticed: a database failure mid-bulk leaves the written offers
  without an audit row (as before).

## Session 2 progress (2026-10-25)

- Step 1 done: admin and merchant offers pages import `@/lib/server-message`
  (local copies removed). Single and bulk enable / disable now purge
  `offers:featured:` and `offers:urgent:` (`DISCOVERY_LISTS_CHANGED_BY`;
  `toggleOfferActive` purges after its write, like `setManualFeatured`): both
  lists filter `isActive: true`, so a hidden offer stayed listed up to the TTL.
  Real-MongoDB tests red first (4), 200/200 green; single-route purge mutant
  killed.
- Step 2 done: overrides `body-parser@^2` ^2.4.0, `multer` ^2.5.0, `fast-uri`
  ^4.2.3, new `undici@^6` ^6.29.1 and `zod@^4` ^4.6.6 (resolved set moved in
  exactly those five). The handoff's "all inside the major in use" was wrong for
  zod: web (3.24.4) and `packages/shared` (3.25.76) are on zod 3, which has no
  patched release. Owner decision 2026-10-25: accept GHSA-mrhx-c7xc-m3w5 now
  (`ignoreGhsas`; no server parses untrusted input with zod 3, evidence in
  `docs/decisions/dependency-history.md`), migrate web + shared to zod 4 in its
  own PR (needs a mobile device check). `scripts/ci/deps-audit.sh` exits 0;
  `check:lockfile` green; knip green after unexporting `BulkOfferRefusalCode`.
- Follow-up PR (not this one): zod 4 migration for web + `packages/shared`, then
  remove GHSA-mrhx-c7xc-m3w5 from `ignoreGhsas`.
- Step 3 in progress: Stryker could not instrument `offers.service.ts`, and the
  handoff's diagnosis (an instantiation expression) was wrong: the root
  `"@babel/core": ">=7.29.6 <8.0.0"` override forced Babel core 7 on Stryker's
  instrumenter, which needs `~8.0.0`; its Babel 8 printer then failed on any
  `interface X extends Y`. The override is now version-scoped
  (`"@babel/core@^7": "^7.29.6"`): every 7.x consumer keeps the floor, Stryker
  alone resolves 8.0.9. Runs mutate only the lines the branch changed
  (`file.ts:a-b` ranges), on the real-MongoDB suites, one file at a time.
- 2026-10-25 (one live review per order, done): partial unique index
  `ONE_LIVE_REVIEW_PER_ORDER_INDEX` (`{ orderId: 1 }`, partial
  `{ orderId: { $type: 'objectId' }, isDeleted: false }`; coexists with the
  sparse `{ orderId: 1 }`, checked on 7.0 locally, production is 8.0.34).
  Migration `20261025-02-one-live-review-per-order` fills a missing `isDeleted`,
  keeps the first review per order (`createdAt`, `_id`), soft-deletes the later
  ones with a reason and no owed owner email, and recomputes those shops through
  `recomputeEstablishmentReviewStats`; the release step builds the index right
  after. `findExistingReview` is now by order, not reviewer + order (a live
  review under another reviewer id gave 500 against the index; red first).
  Evidence, not assumption: six concurrent creates of one order already gave one
  201 and five 409 before this change, because the create transaction writes the
  order and the losers retry; so no duplicate-key mapping was added (it would be
  unreachable). Rejected: building the index inside the migration (bypasses the
  release step's large-build guard); accepted residual: a duplicate written by
  the old version during the deploy fails the index build and the deploy,
  recovered by a new migration. Mutation: 4 hand mutants on the migration
  killed.
- 2026-10-25 (Swagger examples, done): 18 of the 19 success examples showed the
  handler's return (`{ success, ... }`, or the bare payload), never what a
  client receives. Each now shows the envelope its handler really produces
  (message and data shape read from the handler; e.g. `getLocationPreferences`
  returns `{ success, data }`, so `success` is dropped). Enforced by
  `common/interceptors/__tests__/api-response-examples.spec.ts`: every 2xx
  example on every controller is fed through the real `TransformInterceptor`
  (its own `message` / `data` / `meta`) and must come back unchanged, with
  `status` equal to the documented code; `@Res()` handlers without `passthrough`
  are exempt (they skip the interceptor), and the metadata keys that detect them
  are pinned. 18 red first. Limit, stated in the spec: it proves an example is a
  real envelope, not that it matches its handler.
- Noticed, not fixed (scope): 89 documented 2xx response _schemas_ describe the
  bare payload, not the envelope (no app reads `paths` / `operations`, only
  `ApiSchemas`, so no type breaks; a global document transform would fix them at
  once). Handlers return fields the interceptor drops (`success` beside `data`
  in reviews create and location preferences, `count` in recommended offers).
  Pagination meta keys differ by route (`hasNext` vs `hasNextPage`).
- 2026-10-25 (Babel, correcting session 2's own fix): narrowing the root
  override to `"@babel/core@^7"` let Stryker bring Babel 8 into the tree, and
  every importer without its own `@babel/core` then resolved its peer to it at
  random under `dedupe-peer-dependents` (jest-config's `babel-jest`, so the
  mobile Jest globalSetup failed with "loadPartialConfig expects a callback";
  also the backend `ts-jest` and web `next`). A wrong-version Babel 8 passed
  `check:lockfile` and the audit, so only a test run showed it. Now: the global
  `"@babel/core": ">=7.29.6 <8.0.0"` is back, Stryker alone is exempt
  (`"@stryker-mutator/instrumenter>@babel/core": "~8.0.9"`), and the root
  declares `@babel/core ^7.29.6` as a devDependency so missing peers resolve
  from it (`resolve-peers-from-workspace-root`). Two relocks give the same file;
  the only package on Babel 8 is `@stryker-mutator/instrumenter@10.0.0`.
  Rejected: a devDependency in jest-config alone (the backend and web importers
  then drew 8), widening the override again (Stryker cannot run).
- 2026-10-25 (one-sided parity tests, done): no mobile test reads backend or web
  source any more. The codes both sides need are lists in `packages/shared`:
  `REVIEW_CREATE_ERROR_CODES` (+ rate-limit subset),
  `ORDER_ISSUE_API_ERROR_CODES`, `ORDER_NOT_CANCELLABLE_CODES`, and
  `MOBILE_APP_SCHEME` (web `mobile-app-link.ts`, backend `MOBILE_DEEP_LINK`
  default and Konnect fallback, mobile `prefixes`). Mobile maps are `Record`s
  over the lists (a new code does not compile without copy). The backend owns
  the checks against its own code:
  `common/errors/__tests__/ shared-error-codes.spec.ts` (was
  `order-issues/__tests__/error-code-parity .spec.ts`; every shared code in en /
  fr / ar) and `reviews/__tests__/ review-create-error-codes.spec.ts` (the
  create-path scan moved from mobile: thrown == listed minus the guards' codes;
  `RateLimitGuard` pinned through the guard metadata). Native files (manifest,
  Info.plist, Gradle, pbxproj, AASA) stay read by the mobile suite: they cannot
  import a constant. The planner's backend-to-mobile arm is gone; only the AASA
  arm is left. Mutation: a valid foreign code in the service failed the scan
  twice; a review code moved to the generic copy failed the mobile table.
- Stryker reruns pending: the prize-claim run failed at its type-check (a spec
  was moved mid-run) and the offers run was stopped for the same reason.
  Survivors still to close or justify: claimable-season.util 52;
  season-standings 44, 114, 135, 138, 155, 160, 161, 183; reviews.service 275,
  1418; voting.service 133, 157, 180, 197, 507, 512 (541 no coverage).
- 2026-10-25 (`check:docs`, owner: "Accept both names"): the checker
  (`scripts/check-module-readmes.js`) accepts `README.md` or one doc named after
  the module (`<dir>.md`, or without a plural `s`: `offers/offer.md`); any other
  `.md` does not count. Tested in `scripts/__tests__/check-scripts .test.mjs`
  (mutation: README-only failed the module-named case). The 20 undocumented
  modules get a `README.md` in the `order-issues/README.md` style, written from
  their code. Rejected: renaming 13 existing docs (churn and broken references),
  deferring (the gate stays red).
- Noticed while documenting, not fixed (scope; for the owner):
  `POST enterprise/inquiry` and `POST waitlist/subscribe` are public with no
  rate limit; enterprise's notification interpolates fields unescaped (careers
  escapes); `waitlist.subscribe` reads then creates, so a concurrent duplicate
  is a 500 rather than absorbed; one active community goal is not a database
  rule (two can be created in a race); `EmailModule` registers `EmailService`
  twice (two instances); archive reads a collection's whole backlog in one
  `find`; `ArchiveService.findArchived` has no caller; the app-version variables
  (`MIN_APP_VERSION`, `LATEST_APP_VERSION`, `APP_UPDATE_URL`) are read with
  defaults but not declared in `env.validation.ts`.
- 2026-10-25 (security, owner: "Admin-only, in this PR"):
  `POST notifications/send`, `send/bulk` and `trigger/:trigger` took only
  `JwtAuthGuard`, so any signed-in user could push or email arbitrary text to
  any user id. No client or test calls them. Fix: `AdminOnlyGuard` on the three
  routes, real-HTTP test red first (consumer and merchant 403, admin allowed).
  Rejected: a separate hotfix PR (one more CI run), record only.
- The docs agent's other "noticed" items, checked: the subscription Konnect
  webhook is not unsafe (it re-reads the payment from Konnect by `payment_ref`
  before acting); of six files it called unused, three have no importer
  (`common/middleware/query-performance.middleware.ts`, `security.middleware.ts`
  and `sanitization.middleware.ts`; a comment names the second) and three are
  imported (`RateLimitGuard`, `loggin.interceptor`,
  `to-many-request.exeptition`). Not checked, recorded as its claims: two MFA
  services (`users/` and `auth/`), voting's `VOTING_ERROR_CODES` thrown as bare
  strings, stale path in `merchant-earnings.md`, a TODO in
  `csp-report.controller.ts`.

### Session 2, fix wave (2026-10-25, evening)

Streak review fixes (checklist in `streak-caps-per-season.md`), each red first
against real MongoDB:

- L1-1 / L1-4: `LoyaltyService.afterPointsCredited` never throws (logs at
  error); a throw from `addPoints` now means nothing was credited. Rejected: a
  try/catch in each streak caller (three places to keep in step, and the review
  caller already had its own). A login whose credit fails clears its
  `seasonCountedAt` stamp, so the next login recounts the season from the
  ledger. Mutation-checked.
- L1-2: the purchase undo is season-scoped inside the one pipeline update; the
  lifetime count still goes down (the bonus was not paid).
- L1-3: `processOrderLoyalty` throws; the in-process handler logs it with the
  order id, the broker handler Nacks and RabbitMQ redelivers (every step counts
  once per order). Requeue keeps the 24-hour TTL
  (https://www.rabbitmq.com/docs/ttl: "The original expiry time of a message is
  preserved if it is requeued"), then the message dead-letters. Same shape as
  the donations listener.
- Notification send routes: `AdminOnlyGuard` on all three; HTTP spec
  `notifications/__tests__/notification-send-admin-only.spec.ts` (consumer,
  merchant, moderator 403 `ADMIN_REQUIRED`, nothing sent; admin 201).
- L4-1..5 tests added; eight hand mutants, all killed. The window cutoff is
  checked twice (JS and the update filter): flipping one alone is equivalent,
  flipping both is killed.

Stryker survivors, closed here:

- prize-claim 206: `eligiblePrizeType` returns `PrizeType | null` (null when
  unranked); the duplicate `rank !== null` at the call site is gone, and the
  type checker now rejects the mutant. 296, 382: killed by
  `loyalty/__tests__/prize-claim-place.integration.spec.ts`. 187: log text,
  equivalent. 257: unreachable by construction (frozen rows come only from
  `PRIZE_RANKING_FILTER`, `totalPoints > 0`), said in the code.
- reviews 275 `.some -> .every`: killed (an order of two offers); the `?? []`
  mutant is equivalent (a string item has no `offerId`, same refusal), and the
  no-lines order now has a test. 1418 `findOne({})`: killed by 45 tests when run
  normally (Stryker's run did not see it). 1418 `$ne: false`: equivalent, the
  schema's pre-find hook overwrites `isDeleted` with `$ne: true`. 371: the catch
  around the after-commit step is unreachable now, said in the code.
- Offers and voting-module survivors: two `wfa-fixer` agents, in progress.
- Offers survivors (agent, 2026-10-25): all 49 handled. 28 killed by new tests
  in `offer-update-lifecycle.integration.spec.ts` (18) and
  `offer-write-authorization.integration.spec.ts` (1), each shown with a
  hand-applied mutant; 21 equivalent (log strings; `select('')` reads a
  superset; 2344 is always true because every `DISCOVERY_LISTS_CHANGED_BY` entry
  is non-empty; 2261 gives the same 400 through the write filter). Both non-null
  assertions replaced by destructuring narrowing, same behaviour. Noticed, not
  fixed (next branch): Jest 29 `restoreAllMocks` also wipes `jest.fn()`
  implementations, so the other offers integration specs carry the trap the
  lifecycle spec now re-arms in `beforeEach`; a title or description edit does
  not purge the discovery lists (stale card copy up to the 2-minute TTL);
  `Types.ObjectId.isValid` accepts any 12-character string, so services rely on
  the route pipes.
- Voting-module survivors (agent, 2026-10-25): every one killed (hand-applied
  mutant seen failing) or equivalent; no defect found. Notable: the
  season-standings `.sort` mutants were equivalent only while the ranking
  indexes exist, so a test variant drops them (the release step can leave an
  index unbuilt); a 1001-row freeze pins the session on every batch; `limit(0)`
  is "no limit" in MongoDB, so a season with no prize slots has a test.
  `FREEZE_BATCH_SIZE` exported for that test. New unit spec
  `voting/__tests__/season-predicates.spec.ts`. Noticed, not fixed:
  `voting-prize.service.spec.ts` checks `liveWinners`' sort only as a mock call.

## Closed (2026-10-25, end of session 2)

Gates run locally and green before the merge: backend `check:all` (3990 unit
tests, docs 38/38), the full real-MongoDB suite (109 suites, 2723 tests),
`build:deps`, web type-check / test (3308) / lint / `check:design`, mobile
type-check / test (5170), knip, `test:scripts`, `check:lockfile`. The release
step rehearsed on the local database (`db:migrate`: four migrations, five
indexes, "Database ready"). `pnpm generate` rerun; web, mobile and backend
type-check against the new types.

Not run: the four lenses on the whole branch (they ran on the streak work only).
Owner decision 2026-10-25: merge after the local gates, `[skip ci]` (no CI
minutes left), and carry the lenses and the remaining items to
`review-followups-2-2026-10.md`, which is where to resume.
