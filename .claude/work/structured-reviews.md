---
status: done
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:ts && backend unit + reviews/loyalty
  test:db specs + the backfill migration spec on a replica set && pnpm
  build:deps && pnpm --filter @foodwaste/mobile type-check && pnpm --filter
  @foodwaste/mobile test && pnpm --filter @foodwaste/web type-check && pnpm
  --filter @foodwaste/web test && pnpm --filter @foodwaste/web check:design
---

## Intent

A review is stars plus highlight chips, nothing else (owner, 2026-10-24). The
consumer cannot write text, and the merchant cannot reply. The API must accept
only what the product offers, so there is no free text to moderate, and the
bad-word moderation goes. The sentence a reader sees is written from the
structured review in the reader's own language, on every screen and in the
merchant's email. Every reviewed order earns the review points; past reviewers,
never paid (fixed in ab71a9fd), are credited once.

## Constraints

- Old app versions send `comment`, `tags`, `detailedRatings`, `isRecommended`.
  The global ValidationPipe rejects unknown fields, so those stay accepted and
  are ignored or derived server-side (deprecated), never trusted. `title`,
  `images`, `reviewerLocation` are sent by no client and are removed.
- Highlights are a closed set: `food`, `value`, `staff`, `packaged`, `pickup`,
  `eco` (mobile `HIGHLIGHT_OPTIONS`). `detailedRatings` stays derived the way
  the app derives it today (each picked highlight = the overall rating), now
  server-side, so review analytics keep working.
- Stored reviews keep their `comment` (expand/contract): a review with a stored
  comment shows it; one without is written from rating + highlights. `comment`
  stops being required on the schema.
- Points: 10 per reviewed order, once (existing dedup ledger), no word count.
- Backfill: a data migration in `src/database/migrations` (idempotent, batched,
  registry), crediting balance and lifetime points (so tiers update) once per
  reviewed order; closed seasons' leaderboards untouched; the current season
  counts only reviews written in it.
- ProGate: remove `BYPASS_FOR_VIDEO`; Pro pages gated again.

## Tasks & Acceptance

- [x] Backend: create DTO accepts only rating, highlights, ids, type (+ the
      deprecated ignored fields); `comment` never stored from the client.
- [x] Backend: ReviewModerationService and every auto-moderation path removed; a
      new review is APPROVED; reports/flagging by moderators stay.
- [x] Backend: `POST /reviews/:id/response` and its service removed.
- [x] Backend: PATCH cannot set free text.
- [x] Backend: merchant email renders the highlights sentence per recipient
      language (en/fr/ar); a review with no highlights quotes its stored
      comment, whitespace collapsed and cut at 140 characters (the apps show it
      whole).
- [x] Backend: review points per reviewed order, no word count; backfill
      migration with a replica-set spec.
- [x] Mobile: stops sending `comment` (modal and offline queue).
- [ ] Mobile: no screen lists review text today, so `reviewDisplayText`
      (rating + highlights in the viewer's language, stored comment as fallback)
      is tested but has no caller. Wire it when a review list ships.
- [x] Web: merchant reviews page renders the same way (en/fr/ar keys); `respond`
      removed from the reviews service; ProGate bypass removed.
- [x] Backend: analytics stop returning figures only the removed features fed
      (`responseRate`, sentiment trends and distribution, reply counts);
      `ReviewAnalyticsService`, its queue and its three crons deleted.
- [x] Shared: `CreateReviewRequest` / `CreateReviewSchema` are the structured
      contract; update and reply types gone; `ReviewSummary` is what the backend
      sends, and the backend method returns that type.
- [x] `maintenance:dead-queue-keys` also clears `review-processing`,
      `review-moderation` and `review-analytics` (guard per queue).
- [x] Claims and verification-gap lenses run; their findings fixed or recorded
      (PR #156 "Found, not fixed").
- [x] `pnpm generate` (d643683e); all gates green on d643683e (2026-10-25).

## Decisions

- 2026-10-24 (owner): sentence in the viewer's language, not server-written in
  the reviewer's. Rejected: server-side generation in the reviewer's language
  (smaller, but readers see other people's languages).
- 2026-10-24 (owner): review points for every reviewed order. Rejected: at least
  one highlight required.
- 2026-10-24 (owner): backfill balances and lifetime points, not closed seasons.
  Rejected: no backfill; full backfill rewriting past rankings.
- 2026-10-24 (owner): no merchant replies, no free text, so no word filter.
- 2026-10-24: `PATCH /reviews/:id` removed rather than restricted to the rating:
  a review is not edited (owner: no flexibility). Rejected: a rating-only PATCH
  (an edit path nobody in the product offers).
- 2026-10-24: metrics only the removed features could move are removed from
  every response, not left at 0: `responseRate` (establishment summary, admin
  analytics), sentiment trends and distribution, reply counts. No screen read
  them. Stored fields on older reviews stay (expand/contract). Rejected: keeping
  them at a constant 0 (a figure that can never change misleads).
- 2026-10-24: `ReviewAnalyticsService` deleted with its queue and three crons
  (daily, weekly, 12-hourly). They ran aggregations over up to 1,000
  establishments on the 0.15-CPU box and only logged the result; no endpoint or
  module read it. Rejected: keeping it with the reply and sentiment parts
  stripped (CPU spent for log lines).
- 2026-10-24: the merchant reviews page read rating bars from keys `'1'..'5'`
  while `GET /reviews/analytics` sends `rating_1..rating_5`, so the bars were
  always empty (predates this work). Fixed on the web, test fails on the old
  code.
- 2026-10-24: queues the app no longer registers are cleared by one script,
  `maintenance:dead-queue-keys`, with a per-queue 15-minute guard, run by the
  owner after deploy. Rejected: a migration (the release step talks to MongoDB,
  not Redis) and deleting at boot (an old instance may still be draining).
- 2026-10-24 (review lenses 1-2): a review's order must belong to the reviewed
  establishment (`REVIEW_ORDER_MISMATCH`) and its offer to that order
  (`REVIEW_OFFER_NOT_IN_ORDER`); an ORDER review needs an order, an OFFER review
  an offer; the duplicate key uses the review's real type. Delivered orders can
  be reviewed (`FULFILLED_STATUSES`), on the server and in the app.
- 2026-10-24: the merchant email quotes a stored comment only when the review
  has no highlights, the rule the apps already use. Rejected: "stored comment
  always wins" (on a review with highlights the stored comment was composed by
  the app, so the email would disagree with what the merchant sees).
- 2026-10-24: `GET /reviews/analytics` counts approved reviews only, like the
  public summary; ratings are bucketed to whole stars rounding half up
  (`$floor(x + 0.5)`, not `$round`, which rounds half to even). Only the
  merchant page calls it, so no all-status option was added.
- 2026-10-24: the backfill skips reviews moderation refused (rejected, spam,
  hidden) and sets the review counters from the uncapped ledger rather than
  incrementing. Rejected: "already counted" from a ledger row (the backfill only
  pays orders that have none, so it would always say no).
- 2026-10-24: `maintenance:dead-queue-keys` dates a queue by its id counter's
  job (latest of timestamp, processedOn, finishedOn); an undatable queue is
  refused unless `--force`, which never lifts the 15-minute guard; any refusal
  exits 1. Location managers get the three Pro review routes, scoped to their
  establishment. The unused `sentiment` and `search` review filters are gone
  (nothing writes sentiment, and new reviews have no text to search).
- 2026-10-24 (claims lens, correction): the backfill's tier claim was wrong.
  Tiers follow `totalPoints`, never reset per season, and the backfill raises
  `totalPoints` only for reviews written in the season in play. A review written
  before it adds to balance and lifetime points but does not move the tier,
  where the live path would have. Kept on purpose: the winners of the latest
  completed season are ranked live from `totalPoints`
  (`VotingPrizeService.getPrizeWinners`), so raising it for old reviews would
  change who won a closed season, which the owner ruled out. Rejected: setting
  `currentTier` apart from `totalPoints` (the next live credit recomputes the
  tier from `totalPoints` and would take it back). The Constraints line "so
  tiers update" holds only for reviews in the season in play.
- 2026-10-24 (claims lens): `findAll`'s rating distribution still bucketed by
  exact value, so a stored 4.5 counted as `unknown`; it now uses `wholeStar`
  like every other distribution.
- 2026-10-24 (supersedes the line above): the `analytics` block `findAll` and
  `getMerchantReviews` computed on every list request never reached a client
  (the response interceptor keeps `data` and `meta` only), so it is removed
  rather than fixed. The shop figures come from `GET /reviews/analytics` and the
  establishment summary. An HTTP spec pins the three list routes to the standard
  envelope. Rejected: returning it in `meta` (no client asked for it, and it
  cost a `$group` per request on the 0.15-CPU box).
- 2026-10-24 (verification-gap lens): reviewable order statuses are one shared
  constant, `REVIEWABLE_ORDER_STATUSES` (PICKED_UP, DELIVERED, COMPLETED), read
  by the backend and the app; `FULFILLED_STATUSES` is asserted equal to it.
  Backend highlights are the shared `REVIEW_HIGHLIGHT_TAGS`. The app maps every
  code the create path throws (a test reads the backend's create path), and
  `scripts/ci/plan.sh` runs a test that reads another workspace's source when
  that source changes.

## Open questions

None blocking.
