---
status: done
scope: cross-app
gate: see season-lock-in-spot.md
---

## Four lenses on concept D (85542e57..ef764a8a), 2026-10-26

Lens 2 (deletion) not run: the change only adds. Raw findings were in the
session scratchpad (`review-d/lens1.md`, `lens3.md`, `lens4.md`); consolidated
here with a disposition each. One fix wave.

### Fix (code) - all fixed in 514ce2bb (backend) and 7c240b97 (mobile)

- D-1 (L3-1) Live winners rank every account with points; the close ranks only
  `User.status` ACTIVE. `liveWinners` gains the same ACTIVE filter, applied
  after the bag match so the lookup runs only for qualified rows.
- D-2 (L3-2, L3-3) Live progress and live winners count bags to `cycleEndDate`;
  the owner's F-3 rule counts them to the close, which can come after the end.
  Live reads count to now (`winners(season, until)`).
- D-3 (L1-4) A live season read with `lean()` before `discountPercent` existed
  sends `undefined`; resolved to the default on the progress.
- D-4 (L1-8) `locked-in-seen` names no season: a season change between the GET
  and the POST marks the next season. The POST carries `cycleId` and marks only
  that live season.
- D-5 (L1-9) The reminder push has no `trigger` in its data, so a tap falls back
  to Home. Data gains `trigger`; mobile routes it to the leaderboard.
- D-6 (L1-10) The claim status walks `winners()` twice; computed once.
- D-7 (L1-11) One failing player stops the hour's reminders; caught per player.
- D-8 (L1-6) A closed season's cached progress still drives the bags chip and
  the locked-in sheet; the screen reads progress only while a season runs.
- D-9 (L3-9) The discount cutline sits after rank N while a qualified player
  below N can win: drawn after the last row in line for the prize.
- D-10 (L1-1, L3-4, L3-5, L3-6, L3-7) Copy: the `qualified` body and the sheet
  said "take first place" / "stay in the top N" and "you'd win"; the winners are
  the best-ranked qualified players and the prize needs the community goal.
  Reworded to "best-ranked qualified" and "in line for"; the sheet's "bag goal"
  (the community term) is "this season's bag minimum"; the discount rule no
  longer ties the bag to "this season" (the server reads lifetime bags).

### Fix (tests, lens 4) - all added in the same two commits

- T-1 `cachedWinners` against a changed recipientCount and dates.
- T-2 BALLOT_OPEN and TALLYING seasons are in play.
- T-3 an `isActive: false` account is unranked.
- T-4 the live winners TTL is what is stored.
- T-5 a PENDING player is reminded.
- T-6 the reminder copy in fr and the English singular.
- T-7 `SeasonLiveWinnersTask` run with its lock: refresh, remind at now, errors
  caught.
- T-8 SEASON_QUALIFY_REMINDER maps to the LEADERBOARD channel.
- T-9 `bagsShort` counts a bag saved after the end and before the close.
- T-10 mobile `seasonProgressService` + `useSeasonProgress` over the HTTP seam.
- T-11 `useMarkLockedInSeen` marks the cache before the request settles.
- T-12 the screen keeps the sheet shut while the winner or discount sheet is
  open (the info sheet's gate is not tested: it opens only from the header
  button, after the locked-in sheet would already show); the rule text shows the
  cycle's own `minimumBags`.

### Not fixed (reason)

- L1-2 the cached winners are up to 5 min old (30 min if the cron stalls): by
  design (Decisions); the neutral `qualified` copy (D-10) is true either way.
- L1-3 an `isActive: false` account with the bags reads `qualified` and
  unranked: such an account cannot open the leaderboard in practice; T-3 pins
  the rank.
- L1-5 the card after `cycleEndDate` while the season is not closed: bags still
  count to the close (D-2), so the card stays and is true.
- L1-7 a failed refetch keeps the last progress on screen: React Query's
  stale-on-error, the same as every other card on the screen.
- L3-8 the spec's "rank 500" example: corrected in the Decisions (append-only).

### Open (owner)

- The live leaderboard rank counts suspended and pending accounts with points;
  the close ranks ACTIVE only, so a live rank can differ from the frozen one.
  Pre-existing, outside concept D.
