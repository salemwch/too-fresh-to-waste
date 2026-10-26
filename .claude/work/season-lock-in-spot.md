---
status: in-review
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:all && test:db:local src/loyalty
  src/voting && pnpm build:deps && mobile type-check and test (style snapshots)
  && web type-check && check:lockfile
---

## Intent

A player must understand, before the season ends, that the grand prize needs the
season's bag minimum (default 18, admin-set per season) saved during the season,
and what is still missing. Owner, 2026-10-26: concept D "Lock in your spot" from
the concepts page, picked over A (qualifying line), B (race and warm-up) and C
(two keys); "it should be understandable that the user should buy 18 bags in the
season (6 months) to be one of the winners of the big prize", and the rule must
be written in the mobile (i) prize info sheet.

## Domain

- Actors: consumer (sees own progress, chips on the board), admin (sets
  `minimumBags`, `recipientCount`, `discountPercent` per season; owner rule: the
  admin controls every threshold, the shared constant is only the default).
- Rules (owner, 2026-10-26): rank is by points. Qualified = bags saved in the
  season (order-completion rows from `cycleStartDate`, `bagCount` default 1,
  same counting as voting eligibility) >= the season's `minimumBags`. The grand
  prize goes to the first `recipientCount` qualified players in rank order; an
  unqualified player keeps the rank and is skipped. Discount from
  `MIN_BAGS_FOR_DISCOUNT` (1) bag. 0 bags: no prize, no discount. One place
  computes "qualified grand-prize winners" (built in fix wave 2, W2-A).
- Privacy: no other player's bag count or qualified status is ever sent to a
  client. A row carries only "would win the grand prize now" (`prizeNow`), a
  fact that becomes public at the close anyway. Anonymous players keep their
  anonymity.
- States per season: no season, ACTIVE (live chips and card), TALLYING /
  BALLOT_OPEN, closed (frozen result), EXPIRED (goal not met: no grand prize,
  discount only).
- Edge cases: the viewer is unranked (0 points); the viewer qualifies mid-season
  (the "locked in" sheet shows once per season, see task 6); `recipientCount`
  larger than the number of qualified players; a season with `minimumBags`
  changed by the admin mid-season (every reader uses the stored value, so chips
  move); Arabic RTL; the leaderboard cache (chips are global, the viewer's card
  is per request: never the viewer's id in a cache key).

## Constraints

- No design value outside `DESIGN.md`; reuse the leaderboard's existing
  components and tokens. Empty, loading and error states for every new piece.
- Copy in en / fr / ar in the same commit; `{{count}}` from the season, never a
  literal 18, 5 or 10 in the app or the copy.
- Generated API types (`pnpm generate`) for every new field.
- Performance: the chips are computed once per leaderboard cache fill, not per
  viewer; the viewer's card is one aggregation over that user's history.

## Tasks & Acceptance

- [x] 1. Backend live season: `GET /loyalty/leaderboard` rows gain
      `prizeNow: boolean` (true for the rows that are the first `recipientCount`
      qualified players right now), computed through the one W2-A winners
      method; the response gains `me.season`:
      `{ bagsThisSeason,     minimumBags, qualified, bagsToQualify, inPrizeZoneByRank, endsAt,     recipientCount }`
      (null when no season is ACTIVE). Real-MongoDB tests: the 17/18 bags
      boundary, an unqualified rank 1 with no chip and rank 2 with one, an admin
      minimum of 5, no season, anonymous rows.
- [x] 2. Backend closed season: claim status / my-prize gain `bagsShort` (how
      many bags the viewer missed the minimum by, null when qualified or not
      ranked), so the result card can say "3 bags short".
- [x] 3. Backend reminder: one push per season, a week before `cycleEndDate`, to
      each player ranked inside the top `recipientCount` by points who is not
      qualified yet; idempotent (a stamp on the standing or a reminder record),
      cron slot in `cron-schedule.constant.ts`, notification preference
      respected, copy in en / fr / ar. Red test first.
- [x] 4. Mobile card: the "You're #N, in the prize zone. Save X more bags to
      lock in your spot" card (or "Spot locked in" once qualified, or "Save your
      first bag to join" at 0), meter, days left, "Find a bag" CTA; loading,
      error, no-season states; RTL mirrored.
- [x] 5. Mobile board: a "Prize" chip (word + icon) on `prizeNow` rows; the
      viewer's own row shows an outline "X bags" chip while unqualified.
- [x] 6. Mobile moment: a one-time "Spot locked in" sheet when the viewer
      becomes qualified; shown once per season (decide the store: server flag vs
      device; ask if the device store would show it twice).
- [x] 7. Mobile result: at the close, lead with what was won, then "N bags short
      of the grand prize" when `bagsShort` > 0.
- [x] 8. Mobile (i) sheet (`PrizeInfoModal`): a "Who can win the grand prize"
      block: "Save at least {{count}} bags this season ({{start}} to {{end}}) to
      qualify. The grand prize goes to the top {{winners}} qualified players by
      points. If a player above you has not qualified, the prize passes to the
      next qualified player. 1 bag unlocks the {{percent}}% discount; with 0
      bags there is no prize and no discount." en / fr / ar, values from the
      season.
- [x] 9. Adversarial review (four lenses) before the PR.

## Decisions

- 2026-10-26 owner: concept D picked; the prize passes to the next qualified
  player; 18 is the shared default and the admin changes it per season.
- 2026-10-26: the viewer's season card reads its own endpoint,
  `GET /loyalty/season-progress`, not a `me.season` on
  `GET /loyalty/leaderboard`. The leaderboard is an infinite query: a per-viewer
  block on every page would be recomputed and resent per page.
  `GET /voting/active` already counts the viewer's season bags, but it returns
  the raw season document, and adding to it widens a response that already leaks
  internals (noticed by W2-A: it sends `standingsFreeze`). The new endpoint has
  its own response DTO and its own React Query key.
- 2026-10-26: "who would win the grand prize now" is never computed on a
  request. `SeasonStandingsService.winners` on a live season walks the whole
  ranking while few players qualify: about 30 s at 475k accounts (the W2-A scale
  run, worst case). A cron (`SEASON_LIVE_WINNERS`, every 5 minutes, under a
  `CronLockService` lock) computes it for the live season and stores the winner
  rows in Redis, keyed by season id, 30 min TTL. The leaderboard rows
  (`prizeNow`) and the progress card read that one global value; a missing value
  means "not known yet", sent as `prizeNow: false` on rows and
  `winsOnceQualified: null` on the card. Never the viewer's id in the key.
  Rejected: computing on read with a short TTL (one unlucky request pays 30 s on
  Render's 0.15 CPU); a `seasonBags` counter on the loyalty account (a schema
  change and a backfill, and a second count to keep in step with the one the
  close reads).
- 2026-10-26: the card says "in the prize zone" from the rule itself, not from
  `rank <= recipientCount`: a player would win once qualified when fewer than
  `recipientCount` qualified players rank above them. From the cached winners:
  true if fewer winners than slots, if the viewer is one of them, or if the last
  winner ranks below the viewer. Named `winsOnceQualified` (the spec's
  `inPrizeZoneByRank` would have been wrong for a rank 2 behind a qualified rank
  1 at one slot).
- 2026-10-26: `bagsShort` (task 2) is set only when the bags were the one thing
  missing: the season elected a grand prize, the viewer is ranked, is not a
  winner, saved fewer than the minimum, and would have won had they qualified.
  Otherwise null, so the card never says "3 bags short" to rank 500. On the
  claim status only: the leaderboard result card reads it; my-prize is not shown
  on that card.
- 2026-10-26: the one-time "Spot locked in" sheet (task 6) is a server flag,
  `LoyaltyAccount.seasonLockedInSeenCycleId` (default null, so no migration),
  set by `POST /loyalty/season-progress/locked-in-seen`; a device store would
  show it again after a reinstall or on a second phone.
- 2026-10-26: the reminder push (task 3) is at most once per player per season:
  a `SeasonQualifyReminder` row per `{cycleId, userId}` (unique index) is
  inserted before the push. A crash between the insert and the push loses that
  one reminder, never sends two. A nudge, not an obligation like the winner
  push, so no outbox and no retry window.

- 2026-10-26: the "Spot locked in" sheet (task 6) opens when the viewer is
  qualified and among the would-be winners (`prizeNow`), not on qualifying
  alone: "locked in" said to rank 40 would be untrue. It waits while the
  consent, winner, discount or info sheet is open, and stays shut for the rest
  of the visit once closed, even if recording it seen failed.
- 2026-10-26: the row's "Prize" chip (task 5) is the word without an icon. The
  row is a list item, and the Icon atom pulls the theme provider and the vector
  icons into every row (`.claude/rules/performance.md` rule 5); the word carries
  the meaning, so colour is never alone.
- 2026-10-26: the (i) sheet's rule block (task 8) reads the running season's
  cycle (`minimumBags`, `cycleStartDate`, `cycleEndDate`), already loaded for
  the screen, so it appears even when the progress request failed; it is left
  out with no running season, or when a date does not parse.
- 2026-10-26: mobile done (5045c3bd): type-check, eslint, full mobile suite
  5316/5316 and 430 snapshots. Hand mutants killed: the consent wait in
  `showLockedIn`, the `bagsShort > 0` guard.

- 2026-10-26: four lenses run on D (findings and dispositions in
  `season-lock-in-spot-findings.md`), fixed in one wave (514ce2bb backend,
  7c240b97 mobile). Lens 2 not run: D only adds.
- 2026-10-26 correction: the decision above says `bagsShort` "never says '3 bags
  short' to rank 500". Not so when fewer players qualify than there are slots:
  `winsOnceQualified` is then true at any rank, and rank 500 with 15 bags truly
  was 3 bags from the prize. The rule holds; the example was wrong.
- 2026-10-26: live reads count bags to now, not to `cycleEndDate`
  (`winners(season, liveUntil)`), because the owner's F-3 rule counts them to
  the close and the close can come after the end. So the card stays after the
  end date until the close, and its "Last day" is true. The reminder keeps
  `cycleEndDate`: it acts only before the end, where the two agree, and its
  injectable clock must not move the count.
- 2026-10-26: the live winners rank ACTIVE accounts only, as the close does; the
  user lookup runs after the bag match, so only qualified rows pay for it.
- 2026-10-26: `locked-in-seen` takes `{ cycleId }` (`MarkLockedInSeenDto`) and
  marks nothing once that season is not in play; the app sends the progress's
  `cycleId`.
- 2026-10-26: the discount cutline is drawn after the last row in line
  (`prizeNow`), never above rank N; with no chips it stays after rank N.

## Open questions

- Resolved 2026-10-26: the one-time "locked in" flag lives on the server
  (Decisions).
- Non-blocking (owner): the live leaderboard rank counts suspended and pending
  accounts with points, while the close ranks ACTIVE only, so a live rank can
  differ from the frozen one. Pre-existing, outside D.
- Non-blocking: the web marketing pages say nothing about the bag minimum; add
  it to the how-it-works copy? (Owner call.)
