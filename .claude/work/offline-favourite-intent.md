---
status: done
scope: cross-app
gate:
  pnpm --filter @foodwaste/mobile type-check && pnpm --filter @foodwaste/mobile
  test && pnpm --filter @foodwaste/backend check:ts && pnpm --filter
  @foodwaste/backend test:db (src/favorites/__tests__/favorite-reads)
---

## Intent

The device pass for PR #156 (2026-10-23, release AAB vc98, Arabic) tested a
favourite queued offline. The queue kept it across a kill and a cold start and
delivered it, but the test showed that the queue replays a _toggle_, not what
the user asked for, so the server can end in the opposite state from the heart.
Make a queued or online favourite write land as the state the user left the
heart in, whatever the server held, however many times it is retried.

## Constraints

- The backend toggle (`POST /favorites/toggle`) is the only write that keeps
  `offer.favoriteCount` right (in its transaction). `POST /favorites` and
  `DELETE /favorites/item/...` do not move the count the same way, so they are
  not used.
- Items queued by builds before this change carry no intent and must still be
  delivered, as those builds would have (one toggle). Never discard them.
- No production data change. The backend change only takes effect on deploy.

## Device evidence (2026-10-23, BlueStacks, release AAB vc98 from afceafa8)

- Queued removal survived a force-stop and a cold start offline, and was
  delivered when the network came back (server: no favourites).
- After that cold start the heart and the details button showed the favourite
  again: the startup refetch put the server snapshot (write not yet sent) over
  the patched cache.
- After the flush the details button still said "remove from favourites" while
  the server had none: nothing refreshes the ids after a flush, and the ids
  query is `Freshness.LONG`.
- Reproduced: from a favourite, offline remove then re-add (heart: favourite).
  Online, the one collapsed toggle removed it; the server had no favourite.

## Tasks & Acceptance

- [x] Queue item carries `isFavorite`, the state the heart was left in
- [x] Replay converges: read, toggle only if different, check the answer
- [x] Item without `isFavorite` (older build) replays as one toggle
- [x] Ids query shows queued intents over the server snapshot
- [x] Favourite queries refetch after a queued write lands
- [x] While an offer has a queued write, a tap goes through the queue
- [x] An item replaced during its own replay is not dropped
- [x] Queue flushes on foreground, not only on a network change
- [x] Backend `check` reports a database error instead of answering `false`
- [x] Tests reproduce each defect on the old code; mutation-checked
- [x] Device: double tap offline, kill offline, online tap with a queued write
      (see "Proof on the device" below)

Adversarial review fixes (2026-10-23):

- [x] Queue items belong to the account that queued them; signed out, nothing is
      sent, shown or accepted (`ownerId`, `queueOwnerFor` from App)
- [x] Writes to one offer run in turn, from any heart or the queue; a refetch
      during a write shows the state being set
- [x] The handler cancels favourite fetches in flight before invalidating
- [x] The optimistic patch and its rollback change one offer only; with no ids
      loaded yet, the patched cache is marked stale
- [x] Flush sends the newest version of each item, read at its turn
- [x] An item whose handler is not registered yet is kept, not dropped
- [x] Signed-in refusal while online says "could not update", not "offline"
- [x] Backend `ids` reports a database error instead of answering `[]`

## Proof (2026-10-23)

- Mobile: `offlineIntent.test.tsx` drives the real hook, queue, handlers,
  service and apiClient against a fake server (14 cases). 9 fail on the old
  queue and hook, for the defect, not for setup. Stable over 8 runs. 15 of 15
  mutants caught across it, `OfflineWriteQueue.flush.test.ts`,
  `queuedFavorites.test.ts` and `useFavoriteToggle.test.tsx`.
- Backend: `favorite-check.integration.spec.ts` on the local replica set, rows
  written by the real `toggleFavorite` (7 cases). On the old service the
  database-error case fails (it answered `false`) and the other 6 pass, so the
  `findOne` to `exists` rewrite keeps the old answers. Mutants dropping the
  `isActive` or the `type` filter each fail one case.

## Proof after the review fixes (2026-10-23)

- Mobile: `offlineIntent.test.tsx` now 27 cases (owner, per-item chain,
  in-flight overlay, a reply computed before a write lands, reviews queued
  offline). New `queueOwner.test.ts` walks every `AuthFlowState`. 24 of 24
  mutants caught (`.tmp/mutate-fav.js`, sources verified identical afterwards).
  Full suite: 251 suites, 4,624 tests, 430 snapshots. tsc, eslint (0 warnings),
  prettier and knip clean.
- Backend: renamed `favorite-reads.integration.spec.ts`, 12 cases on the local
  replica set, both through the service and the controller. On the committed
  service the ids database-error case fails (it answered `[]`). `check:ts`,
  eslint, prettier clean; 110 related unit tests pass.

## Proof on the device (2026-10-23, BlueStacks, Android 9, Arabic)

- Release AAB vc98 from 3aacd56a, the owner's account, original state restored:
  two offline taps that cancel out leave the server unchanged; an offline
  removal survives a force-stop and an offline cold start and lands after
  reconnecting (the queue sends only once App has set its owner).
- Debug dev build from d784e6e3 against the local mock (no production contact).
  The mock now keeps one favourite set behind `/favorites/ids`, `/check` and
  `/toggle`, and `MOCK_FAIL_FAVORITE_TOGGLE=1` refuses the toggle with a 503:
  - A toggle queued by the origin/master build (no `ownerId`, no `isFavorite`)
    survived the upgrade, the store migration and the deletion of the old files,
    and was sent once when the network validated: `POST /favorites/toggle`,
    `Item processed`, `remaining: 0`, then the ids refetch. No later cold start
    flushed anything.
  - Online with a queued write: an offline removal, then online with toggles
    refused, stays queued (`Item failed, will retry`, `remaining: 1`) and the
    heart stays empty. A tap then goes through the queue: the item is replaced
    with `isFavorite: true`, the read finds the server already `true`, and it is
    processed with no toggle sent (mock log: check, ids, list; no POST).
  - The same refused item lands once the server accepts again, on the next
    foreground (AppState `active` flush): read `true`, toggle, server `false`,
    processed, ids refetched.
  - Online refusal with nothing queued: two attempts (the mutation's one retry),
    then the rollback and the "could not update" toast; the heart returns to
    filled.

## Decisions

- 2026-10-23: converge through read-then-toggle, not toggle-and-correct.
  Toggling twice when the server already matched would emit a spurious
  `favorite.removed` / `favorite.added` pair and reset `addedAt`, which reorders
  "recently added". Rejected: `POST /favorites` + `DELETE /favorites/item`
  (count drift, see Constraints); a new idempotent `PUT` endpoint (needs a
  backend deploy before any app could rely on it).
- 2026-10-23: the online tap uses the same converging write, so a heart that is
  stale (changed on another device) does what the user sees rather than the
  opposite. Cost: one GET per tap, hidden by the optimistic heart.
- 2026-10-23 (review): queue items carry the `ownerId` of the account that
  queued them, set from App through `queueOwnerFor`. Only AUTHENTICATED sets it;
  only UNAUTHENTICATED and SESSION_EXPIRED clear it, because AUTHENTICATED comes
  back on every refresh and rehydration and clearing on the way through would
  refuse taps for nothing. Items from older builds carry no owner and go to
  whoever signs in, as before. Rejected: clearing the queue on sign-out
  (discards queued data, which the brief forbids).
- 2026-10-23 (review): writes to one item chain in `favoritesService`, and the
  ids `queryFn` overlays the in-flight intents, then the queued ones. Rejected:
  a lock in the hook only, which the queue's handler would bypass.
- 2026-10-23 (review): the handler awaits `cancelQueries` before invalidating.
  Invalidation refetches only active queries, so a fetch already running for a
  closed screen would otherwise land the pre-write snapshot as fresh.
- 2026-10-23 (review): the optimistic patch and the rollback change one offer,
  not a snapshot of the whole list, so a rollback cannot undo another offer's
  write that landed meanwhile.
- 2026-10-23 (review): the backend `ids` read lets a database error reach the
  caller. The app reads `[]` as "no favourites" and would clear every heart.
- 2026-10-23 (owner-approved follow-up): a failed replay is classified
  (`services/offlineReplayOutcome.ts`, statuses read with the extracted
  `utils/errorChain.ts`, the same helper ErrorHandler uses). Kept: no reply,
  5xx, 408, 429, and 401. Delivered: a code the operation declares "already
  done" at registration (REVIEW_SUBMIT: `REVIEW_ALREADY_EXISTS`). Refused (any
  other 4xx): removed, one Sentry event per item (type, status, code; never the
  payload or id), one counted toast per flush, and favourites refetched so the
  heart drops the refused intent. 401 is kept although the brief listed "any
  other 4xx" as permanent: it is the session failing, not the write, and the
  owner-scoped queue holds it for that account; dropping it would discard data
  over a token. Rejected: classifying inside each handler (the table would be
  split across files).
- 2026-10-23 (owner-approved follow-up): past 100 items a new item is refused
  (`enqueue` returns `'full'`), never made room for by evicting the oldest. The
  caller tells the user at the tap (`offlineQueue.full`), so the toast is one
  per tap and cannot loop; Sentry hears once per fill, reset when a new item
  fits. Replacing a queued item is always accepted. Rejected: evicting with a
  toast and an event (still loses something the user was told was saved, and the
  toast arrives detached from what was lost). `enqueue` now returns
  `'queued' | 'full' | 'not-saved'` instead of a boolean, so each refusal can be
  explained.
- 2026-10-23 (owner-approved follow-up, reverses "refuses new items" in
  `storage-key-per-install.md`): while storage is in recovery the queue holds
  items in memory (never the session store, never plaintext), and every
  favourite write goes through the queue (`mustQueue`), since one may wait in
  the locked queue on disk. On unlock the two are merged and written at once:
  both sides kept, except that the locked session's version of an item (id and
  account), waiting or already sent, replaces the one on disk, so an older
  intent never replays over a newer tap. Recency is decided by session, not by
  `enqueuedAt`: anything queued while locked is newer than the locked file,
  whatever the clock says. A merge may exceed 100 items; nothing is dropped and
  new items wait until it drains. Rejected: comparing stamps (a clock moved back
  would let the older intent win); routing only offline taps through the queue
  (an online tap while locked would still be undone).
- 2026-10-24 (correction to "Not fixed here", which says the new suites were
  "each run against the unpatched code first"): that cannot hold for
  `offlineReplayOutcome.test.ts`. It tests `services/offlineReplayOutcome.ts`,
  which the same commit (e9e869ad) adds, so on the unpatched code the suite
  fails on the missing import, not on any behaviour; it never showed the old
  code deciding wrongly. Its cases rest on mutation checks, not on a red run
  against older code. Whether `OfflineWriteQueue.outcomes` and `.cap` failed on
  behaviour rather than on an API the commit adds (`onRefused`, the
  `alreadyDone` option, `enqueue` returning `'full'`) was not re-checked on
  2026-10-24.
- 2026-10-24 (correction to the follow-up entry above and to the comments it
  produced): a REVIEW_SUBMIT answered 409 `REVIEW_ALREADY_EXISTS` is not only "a
  retry whose first reply was lost". The backend raises it whenever the user
  already has a live review for that order and establishment
  (`reviews.service.ts` `findExistingReview`, thrown in `create`), so a review
  written on another device gets it too. It is still treated as delivered: one
  review per order, so this one could never be posted, and the order is reviewed
  either way. The comments in `offlineHandlers.ts`, `offlineReplayOutcome.ts`
  and the `OfflineWriteQueue.outcomes` test now say that. Also corrected:
  apiClient rejects with categorizeError's plain object only when it sets
  `shouldShowOfflineBanner` (axios ECONNABORTED, ENOTFOUND, EAI_AGAIN,
  ECONNREFUSED, ERR_NETWORK; statuses 500, 502, 503, 504), not for "no reply or
  a 5xx": every other failure, 501 included, is the raw AxiosError. The
  classifier's decisions do not change (it reads the status from either).
- 2026-10-24 (correction to the c2cd99b1 commit message, which says "19 of the
  26 write cases failed on the old code with the real listener wired in"): no
  record of that run exists. The run's output was not kept, and the review on
  2026-10-23 could not reproduce the count:
  `favorite-writes.integration.spec.ts` as committed in c2cd99b1 has 22 `it` /
  `it.each` entries (four `it.each` tables), so "26 cases" depends on how the
  tables expand, and no one re-ran it against c2cd99b1^. Treat the count as
  unverified. What is verified is the current state: the favourites suites pass
  on real MongoDB (9 suites / 209 tests with `admin-user-cascade`, 2026-10-24),
  and the later rounds (23dd5429, ec678220) recorded their fail-first runs.

## Not fixed here (found by the review, outside this change)

Each predates this work. Recorded for a scope decision, not built:

- A permanent failure is retried forever, e.g. a queued review answered 409
  `REVIEW_ALREADY_EXISTS` after its first reply was lost.
- The 100-item cap evicts the oldest item without telling the user.
- Items from builds before 3f77325a carry no intent, so their one toggle is not
  retry-safe. Inherent: nothing recorded what the user wanted.
- While storage is in recovery the queue reads as empty; after unlock an older
  queued intent replays over taps made meanwhile.
- The backend toggle creates a favourite for a deleted offer.

The first, second and fourth were fixed on 2026-10-23 with the owner's approval
(see the follow-up entries under Decisions). Proof: new suites
`OfflineWriteQueue.outcomes`, `.cap`, `offlineReplayOutcome`, the rewritten
`.recovery`, and two recovery cases in `offlineIntent.test.tsx`, each run
against the unpatched code first; not yet tried on a device.

The fifth was fixed on 2026-10-23 in c2cd99b1: adding a favourite for a missing
or deleted offer or establishment answers `OFFER_NOT_FOUND` /
`ESTABLISHMENT_NOT_FOUND`, and removing one is never blocked. The app's queue
treats that 404 as refused for good (`offlineReplayOutcome`), so a queued heart
for an offer deleted meanwhile is dropped with the counted toast, not retried.

## Open questions

- Resolved 2026-10-23, not an app bug: the "stale heart label". The dump read
  "remove from favourites" while the heart was drawn empty after an offline tap.
  The label came from an old file. While a card image loads, its shimmer
  (`useShimmerAnimation`, a native-driver loop) posts a
  `TYPE_WINDOW_CONTENT_CHANGED` every 100 ms, so `uiautomator dump` never got an
  idle state and wrote nothing ("ERROR: could not get idle state."). The rig's
  helper then read the file left by an earlier dump. Read instead over JDWP with
  the DDM ViewDebug dump (the app's own `getContentDescription()`, plus the
  Ionicons glyph, U+F36A filled / U+F377 outline): label and icon agreed at
  every step, in both directions, through offline taps, the queued write landing
  and tab round trips. With the shimmer briefly forced off, uiautomator dumps
  succeeded and matched the JDWP reads. Evidence in `.tmp/device/s0-s11`
  (local). The helper now deletes the old dump and fails loudly.
- Found on the way, fixed: pressing the Profile tab from another tab, with the
  Profile stack at its root, sent a `popToTop` no navigator handles (the
  development "POP_TO_TOP was not handled" warning; dropped in release). It is
  now sent only when there is a screen to pop (`navigation/profileTabPress.ts`,
  proven against the real `StackRouter`).

- Resolved 2026-10-23 (c2cd99b1): the toggle's `favorite.added` event carried no
  `offerId`, so the offers listener's increment was a no-op for toggles. There
  were two counters. Now every add and remove path changes `favoriteCount` once,
  in the favourite's own transaction (never below 0); the listener is deleted,
  and events carry `favoriteId, userId, type, itemId, at` after the commit.
  Deploy note: if production routes `favorite.*` through RabbitMQ
  (`RABBITMQ_ENABLED_EVENTS`), the durable queues
  `foodwaste.offers.favorite-added` / `-removed` no longer have a consumer.

## Status note (2026-11-12)

Closed on code evidence in `open-work-2026-11-12.md`: every task is checked and
the work is on master. Its gate ran when it merged; it was not re-run for this
note.
