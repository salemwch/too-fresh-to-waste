---
status: in-progress
scope: cross-app
gate:
  pnpm --filter @foodwaste/mobile type-check && pnpm --filter @foodwaste/mobile
  test && pnpm --filter @foodwaste/backend check:ts && pnpm --filter
  @foodwaste/backend test:db (src/favorites/__tests__/favorite-check)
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
- [ ] Device: double tap offline, kill offline, online tap with a queued write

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

## Open questions

- Non-blocking: the toggle's `favorite.added` event carries no `offerId`, so the
  offers listener's increment is a no-op for toggles; the count is right only
  because the toggle increments it in its own transaction. Not changed.
