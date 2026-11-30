---
status: done
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:all && test:db:local src/voting
  src/loyalty && pnpm --filter @foodwaste/web type-check check:design && pnpm
  --filter @foodwaste/mobile type-check test
---

## Intent

The big prize runs on fixed half-year seasons, 1 January - 30 June and 1 July -
31 December, Tunis time. When the community reaches the season's bag target
(default 30,000) voting opens and stays open until the season ends. Each
consumer with the minimum bags in the season (default 18) votes once, one person
one vote. At the end the top N (default 3) win the voted prize and every other
eligible consumer gets the season's discount. The next season starts by itself
unless the admin turns auto mode off. Independent of the donation pool.

## Constraints

- Season boundaries are Tunis midnights: a season ends at 00:00 Africa/Tunis on
  1 July / 1 January; a vote cast at 23:59:59 on 30 June / 31 December counts.
  Today `assertSeasonDates` uses UTC (`setUTCHours`): fix it with the calendar.
- Season bags stay counted by date from `pointsHistory` (`seasonBagsExpr`,
  `[cycleStartDate, until)`), so the count never depends on when the season
  document was activated.
- Admin controls every rule (target, minimum bags, recipient count, discount,
  prizes, auto mode); these are defaults.
- Discount: default 10, minimum 10, maximum 100 (existing DTO bounds).
- Locked fields after activation stay locked except when unchanged
  (`isUnchangedSeasonField`, 2026-11-14).
- Cron jobs: a new frequent job takes a `CronSchedule` slot and a
  `CronLockName`; tally and season roll-over are locked (one replica).
- Red first on real MongoDB, HTTP specs held to `openapi.json`.

## Tasks & Acceptance

- [x] Ballot closes at the season end, not 48 h after it opens
      (`BALLOT_DURATION_MS` retired; `ballotClosesAt = cycleEndDate`). Spec:
      target reached on 10 May → vote accepted on 30 June 23:59:59 Tunis,
      refused at 1 July 00:00:00.
- [x] Eligibility is checked live at vote time: season bags up to now ≥
      `minimumBags`. The ballot-open snapshot no longer decides who may vote.
      Spec: a consumer at 17 bags when voting opens reaches 18 a week later →
      vote accepted once, a second vote refused.
- [x] One person one vote: the tally counts votes, not `pointsSnapshot`. Spec: 3
      votes for A (low points) vs 2 for B (high points) → A wins.
- [x] Nobody voted → the first prize (the default) goes to the winners. Spec:
      target reached, zero votes, season ends → prize = first prize, top N
      winners recorded.
- [x] Target missed at the season end: no prize vote; every consumer at the
      discount bar (`MIN_BAGS_FOR_DISCOUNT`) gets the season's discount, a
      voucher on the phone for the partner they choose (today `expireCycle`).
      Read `expireCycle` first: add the spec, and the claims only if missing.
- [x] Non-winners: everyone at the discount bar ranked below the top N gets the
      season's `discountPercent` (10 by default, whatever the admin set, e.g.
      15).
- [x] Fixed calendar: a season's dates are always one half-year, Tunis
      midnights; create/update refuses other dates.
- [x] Auto mode (admin setting, on by default): at the season end the next
      half-year season is created and activated with the same prizes, discount,
      recipient count, minimum bags and target. Off → nothing starts until the
      admin starts one. Web admin toggle with en / fr / ar copy.
- [x] Mobile and web season screens: "voting open until 30 June" style copy, no
      48 h countdown; en / fr / ar.
- [x] `docs/plans/cycle-lifecycle-scenarios.md` §4.1 updated to this model.

## Decisions

- **2026-11-18 - Fixed half-year seasons, Tunis midnight (owner).** "Yes" to 1
  Jan - 30 Jun and 1 Jul - 31 Dec, ending at midnight on the last day.
- **2026-11-18 - Voting opens at the target and closes at the season end
  (owner).** "The voting should start when we reach 30,000 bags... the vote ends
  when the season ends."
- **2026-11-18 - One person, one vote (owner).** Points no longer weight a vote.
- **2026-11-18 - Late qualifiers vote (owner).** "If someone reaches 18 bags
  while voting is open he can vote once."
- **2026-11-18 - Prize and discount split (owner).** The top N (default 3,
  admin-set) get the voted prize; everyone below them gets the season's
  discount, default 10 % and whatever the admin sets.
- **2026-11-18 - No votes → the first prize (owner).** "If no one voted the
  first prize be the default of winners."
- **2026-11-18 - Auto mode, admin toggle (owner).** "When a season ends it
  should start automatically with the same prizes and discounts; admin can
  disable or enable the auto mode." Off → "nothing runs until the admin starts
  one".
- **2026-11-18 - Bags bought between seasons count once a season starts (owner,
  as read).** With auto mode off, a purchase still earns its points and its
  donation; "until the season starts, at that they appear in the big prizes".
  Because season bags are counted by date from `pointsHistory`, a season started
  late but dated from its half-year start counts them with no extra code.
  Reading recorded here; the owner can correct it.

- **2026-11-22 - Auto mode is a switch on each season (owner).** Chosen over a
  platform setting (system_configs, versioned). `VotingCycle.autoNextSeason`, on
  by default, editable in every status; the next season inherits it. A season
  whose switch is turned on after it closed starts the next one at the next
  check (turning auto mode back on).
- **2026-11-22 - A draft for the next half-year stays a draft (owner).** "Keep
  the draft in draft and start the second session with the same first session by
  default; all the sessions are the same, only if the admin wants to change the
  quantity of the bags etc." The roll-over copies the season that ended (name,
  prizes, discount, recipient count, minimum bags, target, auto mode) and
  ignores drafts in its overlap check. To keep one half-year from closing and
  paying twice, activating a draft is refused (`VOTING_SEASON_OVERLAPS`) while
  it overlaps a season that has started.
- **2026-11-22 - Seasons stored before this change keep their dates (owner).**
  Their ballot closes at their own end date. The roll-over starts the fixed
  half-year starting at or after that end (a gap is possible), and never a
  half-year already over: the current one at the latest. Only a create or a date
  that changes must be a half-year.
- **2026-11-22 - Live eligibility, the list kept for the count.** The vote
  counts the voter's season bags at that instant (`seasonBagsExpr` up to now).
  The eligibility list is no longer a gate; it only feeds `totalEligible`. It is
  written when voting opens, refreshed every hour while it is open (new
  qualifiers added, nobody removed), and a voter's own row is written with the
  vote, so `totalEligible` is never below `totalVoters`.
- **2026-11-22 - Ties and the no-vote default follow the prize order.** One vote
  each; the most votes wins, a tie goes to the prize listed first, and no votes
  at all elects the first prize. `totalWeightedVotes` stays in the responses
  (installed apps read it) and equals `voterCount`.
- **2026-11-22 - Winners' bags are counted up to the season end.** The close now
  runs at the end instant, while the next season has already started; a bag
  saved after the end counts for the next season only
  (`min(close, cycleEndDate)`).
- **2026-11-22 - The half-year calendar lives in `packages/shared`.** One
  computation for the server's checks, the admin form's half-year picker and the
  apps' "until 30 June" copy.

- **2026-11-22 - Review fixes (four lenses), recorded with their reasons.**
  - Correction to "Auto mode is a switch on each season": only the latest season
    that is not a draft decides, while none is live. A switch turned back on for
    an older closed season starts nothing; the admin copy says so.
  - Correction to "Winners' bags are counted up to the season end": the next
    season's record is created after the close, not before it. The bags in
    between reach it through its starting progress.
  - Auto mode starts the next half-year only once it has begun. A season stored
    before this change that ends mid half-year leaves a gap with no live season,
    not a live season whose bags count nothing yet.
  - A season is made live with its starting progress in the same write
    (activation and roll-over), so a failed bag count starts nothing and the
    next check retries. The milliseconds race between the seed and an order's
    live count is accepted (see the README).
  - Activating a draft whose end has passed is refused
    (`VOTING_SEASON_STARTS_IN_PAST`), after the overlap check.
  - The auto mode switch is written under the season-dates lock.
  - The hourly eligibility refresh leaves a season that closed meanwhile alone.
  - Migration `20261122-03` moves every open vote's close to its season end, as
    decided for seasons stored before. The apps name the day from
    `ballotClosesAt`, and say "counting votes" once it has passed.
  - The no-time-zone-data fallback is fixed at UTC+1 (Tunis has had no DST since
    2009), not the phone's own zone.
  - Accepted as is:
    - Points earned between the end and the close still enter the frozen
      ranking. The close cron runs within minutes of the end, and bags (the
      prize bar) are cut at the end.
    - A season stored before this change with a UTC-midnight end shows its end
      day as the last day: voting is open for its first hour.
    - Phones on the current AAB show a long hours countdown and "your vote
      carries N pts" until the new build is installed. Raise
      `MIN_ANDROID_VERSION_CODE` once the build is out.

## Open questions

- Non-blocking: a season the admin starts by hand mid-half-year (auto mode off)
  is dated from the half-year start, per the reading above. Confirm with the
  owner when the admin screen is reviewed.
