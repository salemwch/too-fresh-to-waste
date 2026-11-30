---
status: done
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:all && test:db:local src/orders
  src/offers src/admin && pnpm --filter @foodwaste/web type-check check:design
  && pnpm --filter @foodwaste/mobile type-check test
---

## Intent

A store that stops trading stops taking orders at once, and its open orders end
with a reason anyone can read later. Two triggers: an admin suspension, and the
end of a trial (or of a paid period). Customers are refunded and told, in their
language.

## Constraints

- Verified 2026-11-18 by reading (not yet reproduced; red test first):
  - `TrialExpiryTask` runs at 00:10 UTC (01:10 Tunis) and sets
    `subscriptionStatus: 'suspended', isActive: false`. It touches no offer and
    no order. The only listener of `establishment.trial.expired` sends the
    merchant a notice.
  - Offers are deactivated only on `admin.establishment.suspended`
    (`offers/listeners/admin-establishment-events.listener.ts`).
  - Neither the public offer queries nor order creation read the store's
    `isActive` or `subscriptionStatus` (grep of `src/offers`, `src/orders`).
  - `trialEndsAt` is approval time + `TRIAL_DURATION_MS`, so a trial ends at an
    arbitrary time of day.
  - `order.cancellationReason` is free text; no code says why.
  - `ACCOUNT_CLOSURE_CANCELLABLE` lacks RESERVED (a cash pickup order starts
    RESERVED, `order.service.ts`).
- OUT_FOR_DELIVERY is never cancelled by this path: the driver holds the food
  and the cash; only the failed-delivery workflow ends it.
- DRIVER_ASSIGNED is cancelled with the driver unassigned (audit entry kept).
- Refunds reuse the closure path (`cancelForAccountClosure`: claim per order in
  a transaction, refund, stock release). Idempotent on rerun.
- Customer push and email in en / fr / ar; no technical text reaches a user.

## Plan (2026-11-21)

- **Trading rule**, one pure function `storeStopCode(establishment, now)`
  (`establishments/utils/store-trading.util.ts`): `STORE_SUSPENDED` when
  `status === SUSPENDED`; `TRIAL_EXPIRED` when trial and `trialEndsAt <= now`;
  `SUBSCRIPTION_EXPIRED` when paid and `subscriptionExpiresAt <= now`; stored
  `subscriptionStatus: 'suspended'` gives `SUBSCRIPTION_EXPIRED` unless the
  trial end says trial. `null` = trading. PENDING / REJECTED / INACTIVE are not
  a stop (they cannot publish, so they have no orders to refuse).
- **A stop is recorded, then settled.** `establishment.tradingStop`
  `{ code, at, kind?, cancelOpenOrders, settledAt? }`. Settling = withdraw the
  store's ACTIVE and SOLD_OUT offers (SUSPENDED + `deactivationReason`; a
  SOLD_OUT left alone reopens to ACTIVE when a cancelled order releases its
  bag), cancel its open orders when `cancelOpenOrders`, notify each customer,
  then stamp `settledAt`. Settle re-reads the store and does nothing while it
  trades again. `StoreStopService` (admin module) owns it; admin suspension
  settles in the request, the trial / subscription scan settles what it stopped,
  and a catch-up sweep (cron slot, every 10 min) settles any stop left unsettled
  by a crash.
- **Cancel**: `OrdersService.cancelOpenOrdersOfStore` reuses the closure claim
  (per-order transaction, refund, stock release) with `cancellationCode`. Store
  statuses = closure statuses + DRIVER_ASSIGNED (driver unassigned, an `auto`
  entry in `driverUnassignments`, `storePayLock` dropped). OUT_FOR_DELIVERY
  never.
- **Scan** at 00:00 Africa/Tunis. Trial ends rounded up to the next Tunis
  midnight on approval and extension; migration rounds stored trials.
- **Order creation** refuses with `STORE_NOT_TRADING` (en / fr / ar) before any
  stock moves. **Offer create** refused for an admin-suspended store (publish
  already is: `assertCanPublish` checks `status`; the spec's claim that only
  `subscriptionStatus` was checked holds for create only). Publish also refuses
  a trial / subscription ended by the clock.
- **Lists** hide through the offers' own state (every list matches
  `status: active`); lists page before they `$lookup` the store, so a store
  filter would break paging. Offer detail checks the clock rule itself.
- **Admin**: `suspensionKind` (administrative | subscription | safety, default
  administrative) and `openOrders` (cancel | keep, default cancel; keep with
  safety is a 400). Every admin kind writes `STORE_SUSPENDED`. Audit lists the
  cancelled order numbers.

## Tasks & Acceptance

- [x] A machine-readable cancellation code next to the text (`cancellationCode`,
      e.g. `TRIAL_EXPIRED`, `SUBSCRIPTION_EXPIRED`, `STORE_SUSPENDED`), shared
      list in `packages/shared`, shown in admin and merchant order views.
      Optional field, no backfill.
- [x] Trial end at the Tunis midnight after the last trial day; the scan runs at
      00:00 Africa/Tunis. Spec: trial ends 2026-12-01 00:00 Tunis → the store's
      offers are withdrawn (suspended, see Decisions 2026-11-21) and its open
      orders cancelled with `TRIAL_EXPIRED`.
- [x] Order creation refuses an offer of a store that is not trading
      (admin-suspended, or trial / subscription ended by the clock even before
      the scan runs). Spec: `trialEndsAt` passed one second ago, scan not run →
      order refused with a translated error.
- [x] Public offer lists and offer detail hide a store that is not trading.
- [x] Offer create and publish refused for an admin-suspended store (today only
      `subscriptionStatus === 'suspended'` is checked; backend rule 13: every
      path).
- [x] Admin suspension carries a kind (administrative / subscription / safety)
      and a choice for open orders (cancel by default; safety always cancels).
- [x] RESERVED (and DRIVER_ASSIGNED with unassign) cancelled by the store path.
      Decide separately whether account closure should add RESERVED too (same
      constant today).
- [x] Customer notice per cancelled order, en / fr / ar; admin audit lists the
      affected orders.
- [x] Web: admin suspend dialog (kind, open orders), code label in admin and
      merchant order views.
- [x] Gate, full `test:db:local`, four review lenses, PR.

## Decisions

- **2026-11-18 - A trial that ends cancels open orders (owner).** "When a trial
  expires we should cancel the orders and put them cancelled as expired trial so
  we know the reason... his offer immediately at 00:00 should be expired."
- **2026-11-18 - The clock refuses, the scan cleans up.** Order creation checks
  the trial and subscription end itself, so the cut is exact at 00:00 even if
  the scan runs late or a replica misses it; the scan then expires the offers
  and cancels what was already open. Rejected: relying on the scan alone (a late
  or failed run leaves the store taking orders).
- **2026-11-18 - A code, not only text.** `cancellationReason` stays the human
  text; reporting and the UI read the code. Rejected: matching on the free text
  ("Order expired automatically", "[Admin] ...").
- **2026-11-21 - Owner answers.** Account closure cancels RESERVED too (stock
  released at once). Orders an admin chose to keep on a suspended store can
  still be finished (ready, handed over); only new orders and publishing stop.
  Stored trial ends are migrated up to the next Tunis midnight, one rule for
  every store.
- **2026-11-21 - Offers are suspended, not expired, when a store stops.**
  EXPIRED is counted as unsold by the high-expiry alert and pricing suggestions;
  a stop is not a sales outcome. Both leave the public lists.
- **2026-11-21 - The store stop is stored on the store (`tradingStop`).** A scan
  that flipped the subscription and then crashed would otherwise never find
  those orders again (it only reads `subscriptionStatus: 'trial'`), and an admin
  "keep orders" choice must survive the sweep. Rejected: an event listener per
  trigger (failures swallowed, nothing retries).

- **2026-11-21 - Review wave (four lenses, one fix wave).** The scan keeps an
  admin's stop (a "keep" choice survives the trial end); the admin stop is
  written in the same save as the status; settle re-checks the store before each
  order; the 10-minute sweep also stops clock-ended trials and paid periods
  (paid ends are not rounded, so the midnight scan alone left them listed up to
  a day); an admin publish refuses a stopped store like a merchant's;
  reactivating a store whose subscription is still lapsed records a new stop
  instead of clearing it. Stores stopped before this deploy get a stop recorded
  by migration `20261121-02` with `cancelOpenOrders: false`: their offers are
  withdrawn, their orders are left for the owner to decide. Rejected: cancelling
  those orders at deploy (a mass refund nobody chose).
- **2026-11-21 - Reversal (owner): stores stopped before the deploy cancel their
  open orders too.** No real merchants or buyers exist yet (all test users), so
  the clean outcome wins over the cautious one. Migration `20261121-02` is
  removed before release (never applied anywhere) and replaced by a sweep step,
  `recordMissingStops`: any store stopped by the clock or an admin status with
  no `tradingStop` gets `{ code, at, cancelOpenOrders: true }` (compare-and-set
  on the stop still absent) and is settled. It also covers the old version
  writing during the deploy, the reject route and soft delete (which now record
  their stop in their own write). Rejected: keeping the migration and flipping
  its flag (a one-shot, misses writes after it ran).
- **2026-11-21 - Round two: notices are owed on the order, not on the stop.**
  The cancel claim sets `storeStopNoticePending` (partial index
  `store_stop_notice_pending`); `tellPendingNotices` tells them whatever became
  of the stop. Each order is told under a 10-minute lease
  (`storeStopNoticeClaimedAt`), every channel queued with a deterministic Bull
  job id (`store-stop-<order>-<recipient>-<channel>`, via the throwing
  `enqueueNotification`), and only then stamped. Rejected: stamp then queue (a
  crash lost the notice) and queue then stamp without a job id (a crash sent it
  twice). The driver notice is an account notice (push and email, past
  preferences); the owner copy says cancelled or kept from the stop's own
  choice; the system audit runs in a `finally`; admin PENDING from another
  status is refused (`ESTABLISHMENT_CANNOT_RETURN_TO_PENDING`); trial extension
  and payment use the shared `tradingStateAfter`, so an INACTIVE or REJECTED
  store stays stopped. CI is off until 2026-12-01 (owner): merged on the full
  local gates.

- **2026-11-22 - Follow-ups (branch `fix/store-stop-followups`).** The legacy
  admin routes `PATCH /establishments/:id/status`, `/verify` and `/reject` are
  removed (no client called them; raw body, no audit). The admin route
  `PATCH /admin/establishments/:id/status` is the one path. Rejected: giving
  them a DTO and audit (two routes for one action drift). Admin changes now also
  drop the Google-place sign-up check cache (`establishmentPlaceCacheKey`),
  which only the removed route used to clear. Web: the confirm dialog keys are a
  typed literal map (`ACTION_COPY`), so a missing key fails `used-keys`; the
  admin order sheet and establishments filters are translated. `mutate:changed`
  with `STRYKER_SUITE=db` runs only the related integration specs
  (`scripts/mutation-db-specs.mjs`).

## Open questions

Non-blocking, outside this PR's scope (noticed 2026-11-21, updated after round
two):

- `canKeepOpenOrders` (web) restates the backend's safety rule; could move to
  `packages/shared` so both read one rule.
- A stopped store's EXPIRED offers stay listable through `status=expired` (not
  orderable).
- `tellPendingNotices` names a hard-deleted store with an empty string.
- The Konnect subscription webhook leaves an old `tradingStop` stored (harmless:
  the next settle drops it while the store trades).
- `GET /offers/:id` needs a token today, so the anonymous-reader 404 only
  matters if the route goes public.
- Web: the establishments status mutation has no `onError`; the establishments
  page still has hard-coded English outside the filters (detail tabs, stats,
  subscription block, Extend Trial / Mark as Paid dialogs, relative dates); the
  type filter offers 8 of the 17 types; the admin order sheet's "Cancel Order"
  and "Issue Refund" buttons have no handler (the row menu works);
  `refund.status` shows a raw backend string.
- Web `used-keys` cannot see a template key built over a value its scanner types
  as `any` (e.g. `tStatus(order.status)`); a scanner fixture would hold the
  line.
- `mutate:changed` prints survivors from the whole incremental report, not only
  this run's changed lines.
