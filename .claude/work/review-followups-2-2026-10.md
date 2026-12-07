---
status: done
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:all && the full real-MongoDB test:db
  run && pnpm build:deps && web type-check, test, lint, check:design && mobile
  type-check and test && knip && test:scripts && check:lockfile
---

## Intent

What `fix/review-durability-followups` (merged 2026-10-25, see
`review-followups-2026-10.md`) left open: the branch-wide adversarial review it
shipped without, the small noticed items, and the owner questions. One branch,
one PR, from a fresh session.

## Constraints

Same owner rules as the previous spec ("Owner rules for this work" there):
real-MongoDB tests red first, mutation check, no `--no-verify`, no em dash, no
deploys or production writes without asking, never reset / stash / checkout,
searches exclude `.env*`, at most two agents (`wfa-fixer`), one PR. CI minutes
are short: commits and the merge carry `[skip ci]` only after every gate in the
frontmatter passed locally.

## Tasks & Acceptance

- [x] Four lenses (`.claude/rules/adversarial-review.md`) on the merged diff
      `86039457..7353c784`, one agent per lens, findings collected before any
      fix: 29 edge cases, 4 deletions, 5 falsified claims of ~72, 7 verification
      gaps. Raw output: `review-followups-2-findings.md` (L1-n is the n-th Lens
      1 bullet; D, F, RG and MA ids are the lenses' own).

### Fix wave (one wave, grouped by module; red real-MongoDB test first)

- [x] W-A (0c0fe45f) Loyalty event durability (+ owner decision 6: the
      login-streak day count restarts at each season start, real-MongoDB test
      across a season boundary): a failed in-process `order.completed` step is
      retried, not dropped (L1-1, F3); the login streak pays the points before
      or with the streak write, and a failed payment leaves the day unclaimed
      (L1-3, L1-4); a failed purchase-streak undo cannot strand an unpaid bonus
      (L1-5). Acceptance: each failure injected in a real-MongoDB spec leaves
      the account consistent and the retry pays exactly once.
- [x] W-B (4e6e7ca2, revised 2026-10-26) Remove the RabbitMQ transport:
      production has no `RABBITMQ_ENABLED` (default false), so every event
      already runs through EventEmitter2 and the 24h requeue loop (L1-2) cannot
      happen there. Delete every `@RabbitSubscribe` handler (the `@OnEvent`
      handler beside it stays), `rabbitmq/rabbitmq.module.ts`, the RabbitMQ
      adapter, the `RABBITMQ_*` env validation, `@golevelup/nestjs-rabbitmq` (+
      lockfile), the docker-compose broker, docs and tests that only exist for
      it. `EventBusService.emit` keeps its signature. Acceptance: no
      `RabbitSubscribe` / `golevelup` / `RABBITMQ_` left outside history docs;
      every event that had a RabbitMQ handler still has an `@OnEvent` handler
      (checked by a test, not by reading); backend `check:all`, knip and
      `check:lockfile` green.
- [x] W-C Seasons (+ owner decision 5: `CreateCycleDto` / create path refuses a
      season that overlaps the previous one or starts in the past, with an error
      code through its full chain and the web admin form showing it): freeze
      ranks only accounts whose user is ACTIVE (L1-7); freeze survives the
      transaction time limit at scale (L1-8, the 500k task below); a stuck tally
      is detected on its own timestamp, not `updatedAt`, and retries are capped
      (L1-9); `PUSH_UNAVAILABLE` at the close is retried inside the notice
      window (L1-10); the notice sweeps cannot be blocked by one batch of
      always-failing rows (L1-16); `MIN_BAGS_FOR_DISCOUNT` is exported from
      `packages/shared` and imported by `prize-claim.service.ts` and mobile
      `prizeTiers.ts` (W-D mirrors it as `MIN_BAGS_FOR_PRIZE` until then).
- [x] W-D (206c229c) Mobile leaderboard: the running season's percent wins over
      the claim status default (L1-11, RG-4); the grand-prize tier follows
      `hasGrandPrize` (L1-22); `NOT_LISTED` users get no discount tier (L1-23).
      Component tests render `LeaderboardScreen` and `PrizeInfoModal`.
- [x] W-E (e08d9763) Reviews (+ owner decision 2, revised: a migration
      hard-deletes any stored review without an order, refreshing the shops'
      ratings only when it removed one; a no-op otherwise; idempotent,
      `database/__tests__` spec on a replica set): the post-commit
      `review.created` emit cannot turn a saved review into 500 (L1-12); string
      `orderId` and `isDeleted: null` reviews are covered by the duplicate
      check, a new migration and the index (L1-13, L1-14; production counts
      first, read-only); restore after cascade delete skips the order that
      already has a live review and still refreshes shops (L1-15); remove the
      orphan JSDoc (D4).
- [x] W-F (ba838efa, + restore keeps a suspension, cancel-reservation never
      below zero) Offers: a SUSPENDED offer past its window goes back on sale
      only by reactivation (L1-17); a `totalQuantity` change on an over offer
      goes through the status machine (L1-18, F4); toggle judges the status
      (L1-19); a bulk action that fails part way audits what it applied and says
      so (L1-20); the urgent list filters `isActive` (F1);
      reserve/cancel-reservation sync sold-out status (F2); admin restore branch
      and its `OFFER_CHANGED` guard tested (RG-1); web bulk refusals use the
      generated `BulkOfferActionResultDto` (MA-1).
- [x] W-G Notifications: a malformed `target.userId` answers `INVALID_TARGET`
      again (L1-21). Done 2026-10-26, test only: the failure does not happen
      today. `PushNotificationService.send` is called only from
      `NotificationService.dispatchNotification`, which runs only after
      `sendNotification`'s `OBJECT_ID_PATTERN` check (83f9bbaa); the admin
      `POST /notifications/send`, bulk, triggered and queued sends all pass
      through it. The gap was verification: the check was tested on email only.
      The spec now covers push too, including a 12-character id that
      `Types.ObjectId.isValid` accepts (an email-only guard goes red).
- [x] W-H Web (+ owner decision 4: no fixed "10%" copy left in web or mobile;
      every string reads the season's percent, en / fr / ar): an error toast is
      dismissed by the next success (L1-24, 3 sites); admin winners page test
      for the discount percent (RG-3); client voting / admin types from
      generated types where they exist (MA-1). Done 2026-10-26: toasts and the
      winners test in d31c521e; decision 4 in 858142c0 (see Decisions); MA-1 in
      the commit after it (see Decisions).
- [x] W-I Verification: a boot test that compiles `AppModule`'s DI graph (RG-2);
      the cancel path throws `ORDER_NOT_CANCELLABLE` (MA-2); a backend spec ties
      `MOBILE_DEEP_LINK` and the Konnect fallback to `MOBILE_APP_SCHEME`, and
      `registration-chains.md` names it (D1). Progress 2026-10-26: MA-2 and D1
      in 7735d331, test only (both already behaved; hand mutants go red). MA-2
      covers every terminal status in both chains for owner and admin;
      OUT_FOR_DELIVERY answers `ORDER_OUT_FOR_DELIVERY` by design
      (`assertCancellableBeforePickup`), pinned as such. Not covered:
      `claimCancellation` losing the status claim to a concurrent writer. RG-2
      in 9a0a923b: `test/boot/app-module-wiring.integration.spec.ts` compiles
      AppModule against real MongoDB and Redis (no overrides; it runs in an
      empty temp dir so `.env` is never read, and restores cwd and env);
      dropping OffersModule from AdminModule turns it red with Nest's resolution
      error. CI's `boot-smoke.sh` would also have caught it at boot.
- [x] W-I2 (286c604f, from W-B) `UserLifecycleEventsListener`,
      `UserPrivacyEventsListener`, `UserSecurityEventsListener` are in no
      module, so they never ran. They only log (email and IP: personal data) and
      hold TODOs. Delete them and their tests, after proving the TODOs that
      matter exist elsewhere: a password change revokes the other sessions, a
      privacy-consent update is stored. Any that does not exist becomes a
      finding, not a silent drop. Done 2026-10-26, with
      `users/events/user.events.ts` (only those three imported it; the real
      emitters use `common/events/user.events`). Exists: password change revokes
      sessions (`user.controller.ts` PATCH me/password: all sessions, the
      current one included; reset and forced change in `auth.service.ts`);
      consent stored (`privacy-compliance.service.ts`, capped `consentRecords`);
      suspend / block revokes sessions (`auth/listeners/admin-user-events`).
      Missing everywhere, recorded as product items below, not dropped.
- [ ] Product items the deleted listeners named as TODOs, none built anywhere
      (owner call, none blocking): welcome email on registration; security alert
      email on a password change; account-locked alert, admin notice for many
      locks from one IP; MFA enabled / disabled emails; consent confirmation
      email; deletion requested / completed emails and an admin compliance
      notice; account-restored email; analytics, marketing and location opt-outs
      are stored but nothing reads them to switch a feature off (check before
      launch: a stored opt-out that changes nothing is a privacy promise not
      kept).
- [x] W-J Scripts and docs: credential masking with fixed strings, not regex,
      with a script test (L1-25, RG-5); `mutate-changed.sh` handles renames and
      a missing merge base (L1-26); README check case rule decided (L1-27);
      pointers to `dependency-history.md` (D2); rule path scoping gaps (D3); the
      `plan.sh` claim corrected (F5). Progress 2026-10-25: D2 done (rule and
      security-doc pointers name `docs/decisions/dependency-history.md`); D4
      done (W-E item: the orphan JSDoc merged into `findExistingReview`'s doc);
      F5 needs no code change: `plan.sh` has three cross-read arms by design
      (AASA, mobile locales, web messages, each also running backend), and only
      the 95b9c322 commit message and the closed spec call it one. Commit
      messages are not rewritten; this line is the correction. Done 2026-10-26:
      `scripts/mask-stream.mjs` masks raw and encoded credentials as fixed
      strings, line by line, secrets passed by env not argv; both scripts pipe
      through it; `mask-stream.test.mjs` in `test:scripts` (regex masking goes
      red). `mutate-changed.sh` lists renames (`--diff-filter=AMR`) and exits 2
      with a hint when there is no merge base. L1-27 decided: exact case stays
      (CI is Linux; a case-blind lookup passed on Windows what CI fails), pinned
      by a check-scripts test. D3: the login token nesting is back in CLAUDE.md
      beside the envelope rules, and `design-system.md` loads for mobile
      `*.styles.ts`.
- [x] A locked season field sent with its current value is refused (the admin
      form never sends it): keep, or accept the same value as `discountPercent`
      does. Owner call. - done in code (audit 2026-12-07:
      `apps/food-waste-backend/src/voting/utils/season-field-unchanged.util.ts:14`,
      used at `voting.service.ts:223`)
- [x] `OFFER_NOT_FOUND` when a reviewed order's offer was hard-deleted (the
      archive purges offers after 30 days): decide what a review of such an
      order answers. - done in code (audit 2026-12-07:
      `reviews/reviews.service.ts:301` reads with `includeDeleted`;
      `OFFER_NOT_FOUND` is out of
      `packages/shared/src/constants/review.constants.ts`)
- [x] The push service ignores notification preferences outside the winner push:
      trace each push path, gate on the preference, red test first. - done in
      code (audit 2026-12-07: `notifications/preferences/send-preference.ts:205`
      `sendPreferenceBlockOf`, used by `notification.service.ts:418` and
      `engine/notification-engine.service.ts:455`)
- [x] Season freeze at about 500k accounts: a scale check (time and memory of
      `closeSeason` at that size), read-only.
- [x] Production index drift (closed 2026-10-25: no drift, see Decisions)
      (read-only `db:migrate:status` against production, owner runs it): the
      local database has `reviews.orderId_1` unique (schema: sparse),
      `users.phoneNumber_1` unique sparse (schema: sparse) and `users.email_1`
      unique (schema: unique partial `deletedAt: null`). If production has the
      same, each needs a migration.
- [ ] Noticed by the agents, check then fix or record:
  - Jest 29 `restoreAllMocks` wipes `jest.fn()` implementations: the offers
    integration specs other than `offer-update-lifecycle` carry the trap.
  - A title or description edit does not purge the discovery lists (old copy on
    cards up to the 2-minute TTL).
  - `Types.ObjectId.isValid` accepts any 12-character string; services rely on
    the route pipes.
  - `voting-prize.service.spec.ts` checks `liveWinners`' sort only as a mock
    call.
  - Unused files: `common/middleware/query-performance.middleware.ts`,
    `security.middleware.ts`, `sanitization.middleware.ts` (no importer).
  - Two MFA services (`users/` and `auth/`); voting's `VOTING_ERROR_CODES`
    thrown as bare strings; stale path in `merchant-earnings.md`; a TODO in
    `csp-report.controller.ts` (claims from the docs agent, unchecked).
  - From W-I2 (unchecked): the PATCH me/password doc comment says no current
    password is required while `dto.currentPassword` is passed
    (`user.controller.ts:286`); `md-file/EVENT-PUBLISHERS-STATUS.md` still
    describes RabbitMQ and "should emit" lists that no longer match the code.
- [x] (superseded by W-B, 2026-10-26) RabbitMQ: `Nack(true)` requeues at once,
      so a message that always fails spins for its 24-hour TTL before
      dead-lettering (every listener does this). Decide a retry delay or a
      redelivery count.
- [x] zod 4 for web and `packages/shared`, GHSA-mrhx-c7xc-m3w5 dropped from
      `ignoreGhsas` (c9230ca6 and the commit after it, on master; see
      Decisions).
- [x] Hermes device smoke test of sign-in and registration on zod 4, before the
      next mobile release upload. - moved to docs/owner-checklist.md
      (2026-12-07)
- [x] Later release: remove the `rating_<n>` fallback in `reviews-page.tsx`
      `starCount` and its test, once the whole-star API is live. - done in code
      (audit 2026-12-07: no `rating_` left in `apps/web/src`)

### Fix wave 2 (four lenses on the fixed branch, 2026-10-26)

Raw output: `review-followups-2-wave-findings.md` (Lens 1 L1-L19, Lens 2
D-1..D-9, Lens 3 F-1..F-11, Lens 4 RG/MA/BV). Two agents, split by files.

- [x] W2-A (e20353f2) Season close (`season-standings.service.ts`, notifier): a
      takeover or retry can never mix two rankings or hit E11000 on
      `{cycleId, rank}` (L1, L2, D-3, F-4: re-rank the whole draft set from
      scratch before the close, with the lease checked before ranking and before
      the close); the winner push goes out only once the season is closed, and
      its window counts from `standingsFrozenAt` (L3, L4, D-1, D-2); a freeze
      resumed past the drafts' TTL starts over (L5); cleanup inside the `try`
      (L6); a close that no longer matches releases its freeze and clears drafts
      and standings (L7, D-5, F-6); ACTIVE is re-checked at ranking (F-5);
      expiry re-checks the end date (L8); TTL index read from the live
      collection (RG-1). D-4 (points read per batch, not one instant) is
      recorded as a decision, not changed.
- [x] W2-A (e20353f2) Season dates and tally (`voting.service.ts`, cron): end
      must be after start, with its own code through the full chain (L9); two
      concurrent creates or date edits cannot both pass the overlap check (L10);
      an unchanged start resent is not refused (L11); "same day" overlap made
      consistent between README and code, from how `cycleEndDate` is read (F-9);
      `tallyLastError` written when `resumeTally` finds nothing, and the last
      attempt logged (L12); the in-progress freeze clause and the 500-char cut
      tested (RG-2, RG-3); `ACCOUNT_INACTIVE` tested on an EXPIRED season's
      discount and a COMPLETED season nobody voted in (RG-4).
- [x] W2-B Loyalty: a retried purchase-streak step counts in the order's season
      (L13); the owed-points sweep reaches every owed order in its window
      whatever the volume ahead of it (L14, F-7); it never creates or pays a
      loyalty account for a closed or anonymised user (L15); the index tests
      explain the query the service sends (BV-3).
- [x] W2-B Web toast: a toast the user dismissed is not reused (L17). Mobile
      leaderboard: no tier or percent is projected while the claim status is
      loading, failed or `recipientCount: null` (L18, RG-5); fixtures and the
      comment send `null` like the server (BV-1, F-8).
- [x] W2-B Scripts: secrets never on a command line (`encode()` reads env,
      F-10); the raw username masked too, and no `:`-only mask for an empty
      username (L19, F-11); a behavioural test of the scripts' mask set and of
      `mutate-changed.sh`'s merge-base exit and rename listing (BV-2, RG-6).
- [x] W2-B Leftovers of the RabbitMQ removal: the parity spec's claim and stale
      `module: null` comment say what is true (events whose handler did real
      work in a registered module kept `@OnEvent`; the rest retired, named)
      (F-1); RABBITMQ keys out of the boot spec, `sensitive-env-keys`,
      `weak-secrets`, `.gitleaks.toml`, `cspell.json` where only RabbitMQ needed
      them (F-2, D-8); security and md-file docs and the dependency-history
      `minimatch` line corrected (D-6, D-7); the leaderboard cache TTL comment
      (D-8).
- [x] Owner call (asked 2026-10-26, answered the same day): F-3, the grand prize
      ignores `MIN_BAGS_FOR_DISCOUNT` while the shared comment says both claims
      need it.
- [x] F-3 (b5f12032, owner 2026-10-26): the grand prize goes to the first
      `recipientCount` ranks whose bags in the season reach its `minimumBags`
      (18 by default); claim, claim status, my-prize, admin list and the push
      read one list; real-MongoDB tests for 17 / 18 bags, 0 bags, a bar of 5,
      the default 18 and fewer qualified than slots.
- [x] Admin `cancel-reservation` can release bags orders hold (L16, pre-existing
      endpoint). Fixed 2026-12-07 in `close-open-work` Wave 3.
- [ ] Recorded, not in this wave: admin UI for `tallyAttempts` /
      `tallyLastError` and `completionPending.parkedAt` (MA-1, MA-2: a design
      decision).

## Decisions

- 2026-10-25: zod 4 landed on master directly, ahead of this branch, because the
  Dependabot zod 4 previews failed the Vercel install (`packages/shared` used
  APIs zod 4 removed). Owner asked for the fix pushed to master without a CI
  run, gated locally. It replaces Dependabot #157 / #158 / #160. Record:
  `docs/decisions/dependency-history.md` (2026-10-25, zod 4.6.7).
- 2026-10-25: four lenses ran on 86039457..7353c784 before any fix (owner rule
  "review once, fix in one wave"). Findings are grouped into one wave by module
  (W-A to W-J) rather than by lens, so each module is changed once.

- 2026-10-25 production state (read-only, owner ran the checks):
  `db:migrate:status` "Migrations would run: none, Indexes would create: 0";
  `verify:indexes:strict` 71 schemas, 0 missing / mismatched / extra. Reason:
  Render auto-deployed master on push (liveness `release.commit` 73454e22,
  readiness database / Redis / pool up), so PR #159's release step already ran
  the one-live-review migration and built its index. The handoff's "Render does
  not deploy after a [skip ci] merge" is wrong: every push to master is a
  production API release. The index-drift task is closed (no drift in
  production).
- 2026-10-25 owner decisions:
  1. Backfill points paid to suspended / blocked accounts: keep.
  2. Shop reviews written without an order: delete. Done as a migration in W-E
     that soft-deletes them the way the app deletes a review (`isDeleted`, shop
     rating refreshed), so it is idempotent and reversible; there is no real
     production data yet.
  3. Read-only production counts: approved; not needed, because production holds
     no real data yet, so old seasons get no special handling.
  4. The "10%" copy: show the actual season's percent everywhere.
  5. Overlapping or back-dated seasons (`CreateCycleDto`): refuse both.
  6. The login-streak day count restarts each season (seasons are about 6
     months), like every other season counter. Rejected the recommendation to
     keep it running across seasons.

- 2026-10-26 owner, revising decision 2: reviews without an order should not
  exist (create refuses them: `REVIEW_ORDER_REQUIRED`, `REVIEW_ORDER_NOT_YOURS`,
  `REVIEW_ORDER_MISMATCH`, `REVIEW_ORDER_NOT_COMPLETED` in
  `reviews.service.ts`); any found are deleted completely, not soft-deleted,
  since the platform has not launched. Supersedes the soft-delete wording of
  2026-10-25.
- 2026-10-26 owner: W-C, a claim on a frozen season is refused while the account
  is suspended, blocked or deleted (L1-6). W-A, W-E, W-H approved as written.

- 2026-10-26 owner: W-B, RabbitMQ is not used (no `RABBITMQ_ENABLED` in Render,
  so the default `false` routes every event through EventEmitter2). Remove the
  transport instead of fixing its retry loop. Rejected: bounded retry with delay
  queues (fixes code that never runs in production) and keeping it "for later"
  (a third system beside MongoDB and Redis; Bull on Redis already gives retries
  with backoff if a reaction ever needs one).

- 2026-10-26 decision 4, how it is met: every screen tied to a season shows that
  season's percent (mobile leaderboard in W-D, web admin voting and winners
  pages already read `discountPercent`). The only fixed number left is the
  marketing copy "10% or more" (`howToCollect.steps.6.bullets.3`,
  `consumer.ticker.8`, en / fr / ar), which describes no single season: it is
  the floor `MIN_SEASON_DISCOUNT_PERCENT` that the create and update DTOs
  enforce, so it is true for every season. Kept as copy, held to the constant by
  `season-discount-floor.test.ts` (mutation-checked: a 15 in fr goes red).
  Rejected: interpolating the number (the pages read these strings with
  `t.raw()`, which bypasses ICU) and fetching the live season on static
  marketing pages (an API dependency and a wrong number between seasons).
- 2026-10-26 MA-1 (web voting types): the three request payloads
  (`CreateCycleDto`, `UpdateCycleDto`, `UpdatePrizeClaimDto`) now come from
  `ApiSchemas`, and a prize category is the generated enum union, not `string`.
  It caught a test fixture sending lowercase categories the server refuses. One
  override: `CreateCyclePayload.discountPercent` stays optional, because
  openapi-typescript types a property with a `default` as required
  (`defaultNonNullable`) while the spec leaves it out of `required`. Rejected:
  regenerating with `--default-non-nullable false` (loosens every response type
  in all three apps). The response rows (`VotingCycleRow`, `CycleStatsData`,
  `AdminWinnerRow`, `PrizeClaimRow`) stay hand-mirrored: the voting admin
  endpoints declare no response schema, so there is nothing to generate from.
- 2026-10-26 W-C (the W-C commit): the season close no longer runs in one
  transaction (aborted past MongoDB's 60 s transaction limit, so a big season
  never closed). It takes a lease on the cycle (`standingsFreeze`, 10 min),
  drafts accounts in `_id` batches of 1000 into `seasonstandingdrafts`
  (resumable from `lastAccountId`, TTL 30 d), ranks them with one `$merge`, then
  one guarded write closes the season. Only ACTIVE users are ranked. Measured
  locally: 500,000 accounts (475,000 ranked) close in 185 s (staging ~123 s,
  ranking 62 s); heap +3 MB live, +63 MB peak. Rejected: a rank index migration,
  and keyset paging on points (a moving key). Codes: claims on a frozen season
  answer the existing 403 `ACCOUNT_INACTIVE` while the account is not ACTIVE or
  its loyalty is off (rejected a new code); create / date edits answer 400
  `VOTING_SEASON_STARTS_IN_PAST` or `VOTING_SEASON_OVERLAPS` (two codes, not one
  generic). "Past" is before today 00:00 UTC, because the form sends midnight
  UTC (rejected `now()`). Overlap uses `standingsFrozenAt` as the end of a
  season that closed early. A stuck tally is found on `tallyStartedAt`, capped
  at 5 attempts (`tallyLastError` kept); a legacy TALLYING season without it
  falls back to `updatedAt`. `MIN_BAGS_FOR_DISCOUNT` now lives in
  `packages/shared`; `recipientCount` is null when no season has closed.
  Mutation: 16 hand mutants killed, one equivalent (`$gt` -> `$gte` where a JS
  check already excludes equality).
- 2026-10-26 decision 5, the admin form: no web change needed. The voting page
  shows the server's message for any failed save (`serverMessage`, the API
  answers in the page's language), the new codes are thrown through `appError`
  like `VOTING_DISCOUNT_LOCKED_AFTER_CLAIM`, whose display the web save test
  already covers, and `season-field-locks.integration.spec.ts` asserts both
  codes over HTTP. A web test per code would assert the same mechanism again.

- 2026-10-26 D-4 (W2-A, recorded, not changed): the close reads points per
  1000-account batch, not at one instant, so points earned while a big season is
  staged can land in a later batch. Batching stays: one read of every account at
  one instant needs a snapshot or a transaction, and a transaction aborts past
  MongoDB's 60 s limit (the W-C reason). Re-measured, because W2-A re-ranks the
  whole draft set and ranks only ACTIVE users through a `$lookup`: 500,000
  accounts (475,000 ranked) close in 248 s, ranking 73 s (was 185 s / 62 s at
  W-C; one run under load measured 339 s / 107 s).
- 2026-10-26 W2-A (e20353f2): a takeover clears every earlier row before it
  ranks, renews its lease while the one ranking aggregation runs, and merges
  with `whenMatched: 'fail'`; a freeze older than its drafts' TTL less a day
  starts over. The season dates lock is a MongoDB lock collection
  (`voting_season_dates_lock`, the `schema_migrations_lock` pattern). Rejected:
  `CronLockService` (Redis, scheduler-role gated, fails closed). F-9:
  `cycleEndDate` is an exclusive instant everywhere it is read (cron, bag
  progress, both apps' countdowns), so the README now says so; no behaviour
  changed. End not after start is 400 `VOTING_SEASON_ENDS_BEFORE_START`.
- 2026-10-26 owner, F-3 (b5f12032): the grand prize asks the season's
  `minimumBags` bags saved in that season (order rows of `pointsHistory` from
  `cycleStartDate` to the close, `bagCount` defaulting to 1, as
  `getEligibleUsersForCycle` counts them). A top rank short of it keeps their
  rank, and the discount if they have `MIN_BAGS_FOR_DISCOUNT`, and is passed
  over: the prize goes to the next qualified rank; fewer qualified players than
  slots means fewer winners. `DEFAULT_SEASON_MINIMUM_BAGS = 18` (shared) is
  stored on a season created without one and pre-fills the admin form (was a
  local 50). `SeasonStandingsService.winners` is the one computation; the close
  stores its result on the season (`grandPrizeWinnerIds`, `select: false`
  because `GET voting/active` sends the season to every player) and marks those
  rows owed the push, so a claim-status request never walks the ranking.
  Rejected: computing on every read (a season where few reach the bar walks
  every rank per request) and a standings flag (needs a new index). Refusal: the
  existing `VOTING_PRIZE_TOP_ONLY`, its copy now naming the bags. Cost: the walk
  stops at the last winner; with nobody qualified (the scale fixture) the
  500,000-account close took 276 s.
- 2026-12-07 - Owner answers on the product items the deleted listeners named
  (`close-open-work.md`): the analytics, marketing and location opt-outs are
  made to work (a saved opt-out stops what it names); the account emails built
  are the security ones (password changed, account locked, deletion requested,
  account restored) and the welcome email. MFA on / off is already sent
  (`auth/auth.service.ts` `sendMfaChangedEmail`). Not covered by the answer and
  still open: consent confirmation, deletion completed, the admin compliance
  notice and the admin notice for many locks from one IP. The item stays open
  until the build (Wave 3).
- 2026-12-07 - Audit of the "Noticed by the agents" item against the code:
  closed are the `restoreAllMocks` claim (did not hold), the discovery-list
  purge, `ObjectId.isValid` (route pipes and the Semgrep gate), the
  `liveWinners` mock (the method no longer exists), the two MFA services (one
  left), the bare `VOTING_ERROR_CODES` (read as codes by
  `common/errors/client-error.ts:101-104`) and `EVENT-PUBLISHERS-STATUS.md`
  (deleted). Still open, in `close-open-work.md` Wave 2: the unused middleware
  files, the TODO in `csp-report.controller.ts` and the PATCH me/password doc
  comment in `user.controller.ts`. The "stale path in merchant-earnings.md"
  names no path, so nothing can be checked.

## Open questions

- From W-C, for the final review pass (none blocking): no end > start check on
  Create / UpdateCycleDto; getMyPrize / getClaimStatus still show a frozen rank
  to an inactive account (only the claim is refused); web and mobile do not show
  `tallyAttempts` / `tallyLastError`; `NOTIFIABLE_STATUSES` includes PENDING
  while the freeze does not rank it; a freeze resumed after an expiry is not
  capped; the QUICK cron lock is 2 min while a 500k close takes about 3 min (the
  freeze lease prevents a double run); a manual tally at that size is a 3-minute
  HTTP request; a freeze for one close taking over one for another close deletes
  standings while the older run may still `$merge` (`keepExisting` would then
  keep its rows) - check whether the two closes can overlap at all.

Owner calls, carried from the previous spec, none blocking the tasks above:

- Keep the backfill points paid to suspended / blocked accounts? (Recommended:
  keep.)
- Stored shop reviews written without an order (`isVerifiedPurchase: false`):
  keep, hide, or migrate?
- Production read-only counts to decide old seasons:
  `db.votingcycles.countDocuments({status:{$in:["COMPLETED","EXPIRED","ARCHIVED"]}})`
  and `db.prizeclaims.countDocuments({})`.
- The "10%" copy in the apps now that the percent is per season.
- Should a season be allowed to overlap the previous one or start back-dated
  (`CreateCycleDto`)? (streak spec L1-6 / L3-7)
- Should the login-streak day count restart each season? (streak spec L1-7)
- Blocking W-C (L1-6): an account suspended, blocked or deleted after a season's
  standings froze can still claim that season's discount or grand prize. Refuse
  the claim, or honour the frozen result? (Recommended: refuse while the account
  is not ACTIVE; a restored account can claim inside the claim window.)
- Blocking W-B: RabbitMQ retry policy. Recommended: a per-queue retry queue
  (message TTL, dead-lettering back to the work queue) with delays 10s / 1m /
  10m, counted from `x-death`, then the existing dead-letter queue after the
  third failure; no in-process sleep.
- Non-blocking, from W-D: with no running and no closed season the claim status
  sends `recipientCount: 0`; the screen requests it only after the bag goal's
  end date, so the cards could read "Top 0" in that window. Server fix belongs
  with W-C (send null, or the next season's count, rather than 0). Also: when
  both the board and the season fail, two retry blocks show.
- Non-blocking, from W-F: the offer window can end between the update guard and
  the stock-sync write, so SOLD_OUT -> ACTIVE can land just past the end until
  the next expiry run; `PATCH /offers/:id/reserve` and `/cancel-reservation`
  take the body quantity through `ParseIntPipe` only, no DTO and no upper bound.
- Non-blocking, from W-A: a pickup's `order.completed` `completedAt` is the emit
  time while the owed-points sweep reads `pickedUpAt`; equal in `confirmPickup`
  today, nothing pins it. The community-goal "month" item was withdrawn: goals
  are count-based cycles (no month field), so a late retry counting into the
  active cycle matches the overflow carry.

## Closed (2026-12-06 audit)

Its open items moved to the open-work list. The `rating_<n>` fallback is already
gone from `apps/web/src`.
