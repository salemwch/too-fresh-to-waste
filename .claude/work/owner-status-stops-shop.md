---
status: in-review
scope: backend
gate:
  pnpm --filter @foodwaste/backend check:all + the related test:db:local specs
---

# A shop whose owner is not active stops taking orders

## Intent

Owner decision (2026-12-05, open question 27 of
`merchant-daily-availability.md`): a shop whose owner is `PENDING` (email never
confirmed), `SUSPENDED` or `BLOCKED` must not take new orders. Today
`OrdersService.create` never reads the owner's status, and suspending or
blocking an owner cancels only their own orders as a customer.

## Constraints

- Option B, owner-approved (2026-12-05): treat it like a stopped store for
  customers - checkout refuses (`STORE_NOT_TRADING`) and the shop's offers leave
  the customer lists - and everything comes back when the owner is `ACTIVE`
  again.
- Orders already booked are kept (not cancelled, not refunded); the shop's
  active managers can still serve them.
- Closed accounts (`CLOSED_ACCOUNT_STATUSES`, and an older row closed with
  `deletedAt` that still says ACTIVE) hold their shops like any other status
  that is not ACTIVE; the closure paths themselves are unchanged, each only
  announces its status write (Decisions, 2026-12-06).
- Checkout reads the owner inside the order transaction, like the store stop.

## Tasks & Acceptance

- [x] Checkout refuses an order for a shop whose owner is not `ACTIVE`, every
      `UserStatus` driven from one table, before any stock moves.
- [x] Suspending or blocking an owner takes their shops' offers off the customer
      lists; reactivating brings them back; booked orders untouched.
- [ ] Gate passes; four review lenses run once.

## Decisions

- 2026-12-05 - Checkout reads the owner's status inside the order transaction,
  chained after the shop read while the customer and offer reads run
  (`OrdersService.findShopWithOwnerStatus`), and refuses `STORE_NOT_TRADING`
  unless it is `ACTIVE` (`ownerLetsShopTrade`, one rule for checkout, the hold
  and the bag sweep). An owner that cannot be found is refused too (fail
  closed). Rejected: reading only the shop's stored hold (it follows the account
  a moment later, so a lost event would keep taking orders); a `$lookup`
  aggregation (skips the Establishment find hook).
- 2026-12-05 - The hold is its own field
  `Establishment.ownerHold { at, status }` and its own offer pause scope
  `owner`. Rejected: reusing `ordersPause` (the shop's Resume would lift the
  platform's hold, and a shop paused before the hold could not be told apart);
  storing held offer ids on the shop (unbounded array, a second source of truth
  beside the offer status).
- 2026-12-05 - Staff see the hold as `ESTABLISHMENT_SUSPENDED` (publish gate,
  sale claim, Resume, dashboard `ordersState.block`): an existing code with copy
  in every client, so nothing new reaches web or mobile. Rejected: a new
  `SHOP_OWNER_INACTIVE` code (shared list, three catalogs, web day-failure and
  shop-status copy, for a state only location managers and admins can see, since
  an owner who is not ACTIVE cannot sign in). Customers see `STORE_NOT_TRADING`,
  as for a stopped store.
- 2026-12-05 - A hold, not a store stop: offers on sale become `PAUSED` (scope
  `owner`), booked orders untouched. Release puts back only scope `owner` offers
  still in their window, `ACTIVE` or `SOLD_OUT` by stock; a shop that paused
  itself meanwhile gets them as scope `shop` (its Resume brings them back); a
  store the platform keeps from trading keeps them paused for its staff to
  resume per offer. Rejected: resuming into a stopped store; inventing a shop
  pause on its behalf.
- 2026-12-05 - Every sync is one transaction that reads the owner and always
  writes the shop (`$inc saleRevision`, `timestamps: false`): two syncs of a
  shop, or a sync and a publication (`claimForSale` now filters
  `ownerHold: null`), conflict and one retries, so the later status wins.
  Rejected: conditional writes only (a release finding nothing to release would
  not conflict with a stale hold landing after it).
- 2026-12-05 - Triggers: `OwnerHoldListener` on `admin.user.status_changed`
  (every admin status, PENDING included) and `admin.user.restored`; the catch-up
  `OwnerHoldSweepTask` every 10 minutes (`OWNER_HOLD_SWEEP`, own lock) for shops
  whose hold does not match the owner and held shops with an offer on sale.
  Email confirmation (`verifyEmail`), Google take-over and a lost event converge
  there within 10 minutes; ordering is exact meanwhile because checkout reads
  the owner. Rejected: emitting a new event from `AuthService.verifyEmail` (a
  new dependency in every TestingModule that builds it, for a case where the
  shop is usually not approved yet).
- 2026-12-05 - Surprise Bags: the sweep reads owners for every due step, not
  only publication, so a shop whose owner is not ACTIVE gets no prompt and no
  notice; the publish step keeps `DAILY_BAG_OWNER_INACTIVE`. Its copy (backend
  catalogs and web) no longer says "publish it yourself": nothing goes on sale
  while the hold lasts.

- 2026-12-06 - Reverses the trigger decision above. Every write of a user's
  status announces `user.status_written` (`UserStatusWrittenEvent`, the id
  only): the admin status endpoint, `verifyEmail`, the Google take-over of an
  unverified account (`linkGoogleToSquattedAccount`, and the merchant take-over
  after its transaction commits, from `GoogleAuthService`), `softDelete`,
  `eraseAccount`, the anonymisation task and `restore`. `OwnerHoldListener`
  hears that one event and syncs every shop of the owner. A shop whose owner
  confirms their email trades at once, not 10 minutes later. Rejected: one
  listener per existing event (`admin.user.status_changed`,
  `admin.user.restored`, `admin.user.deleted`): verification and the take-over
  have none, and a new writer would have to be added to the listener too;
  emitting from `AuthService.verifyEmail` (the status is written in
  `UsersService`, which already holds the event bus, so no TestingModule
  changes).
- 2026-12-06 - Closed owners hold their shops (the Constraint above is
  corrected): `ownerLetsShopTrade` reads `status` and `deletedAt`, so DELETED,
  ANONYMIZED and an older row closed while it still says ACTIVE all hold, and
  checkout refuses them. The catch-up's `$match` reads the same rule as an
  aggregation (`ownerTradesExpr`) over `status` and `deletedAt`, so the two
  never disagree. Rejected: leaving closed owners to the closure paths (a closed
  account's shop could keep selling until an admin acted).
- 2026-12-06 - The per-shop sync moved from `OwnerHoldService` to
  `OffersService.syncOwnerHold`, which the publish gate, the sale claim and the
  Resume already sit next to; `OwnerHoldService` keeps `syncOwner` and the
  catch-up and delegates. Rejected: injecting `OwnerHoldService` into
  `OffersService` (a module cycle: `AvailabilityModule` imports `OffersModule`).
  `OffersService` reads the owner from the `users` collection on its own
  connection, with the transaction's session when in one.
- 2026-12-06 - Every path that puts an offer on sale reads the owner now, not
  only the stored hold: the publish gate (merchant and admin), an offer's Resume
  and the shop's Resume first settle the hold (`settleOwnerHold`: a hold not
  written yet is written, so the path refuses; a hold left behind by an owner
  ACTIVE again is lifted, so a healthy shop is never refused), and the sale
  claim refuses in its transaction when the owner read there does not let the
  shop trade (`claimShopForSale`), so a status written after the gate and before
  its hold never puts an offer on sale. Paths that judge the shop inside their
  own transaction (a Surprise Bag day's publication, the shop's Resume) settle
  before it opens (`settleShopOwnerHold`): the transaction's snapshot would not
  see a hold lifted after it began. With no owner on file the stored hold
  decides on these paths (`heldForOwner`); only checkout refuses a missing owner
  outright. Rejected: trusting the stored hold alone (a stale hold blocks a
  healthy shop until the catch-up; a hold not yet written lets a publication
  through).
- 2026-12-06 - The hold is not a store stop for drafts: a held shop still
  creates drafts and sets up its bags (`validateEstablishmentOwnerOnly` asks
  `assertStoreTrading`, which no longer reads the hold). Only what puts an offer
  on sale refuses. Rejected: refusing drafts too (the owner's account being
  suspended for a day would cost the staff their preparation).
- 2026-12-06 - The hold's refusal is `ESTABLISHMENT_SUSPENDED` marked
  `details.ownerHold` (`ownerHoldRefusal`); a Surprise Bag day records it as
  `DAILY_BAG_OWNER_INACTIVE` (`refusalOf`), so the staff's own Publish and the
  automatic one name the same reason. A day failed only by that code is open to
  the sweep again once the owner trades (`publishOnSchedule`'s claim and the
  sweep's plan), so the bags go on sale within a minute of the release. While
  held, the day offers no Publish/Retry and no Resume sale (`dayActions`'s
  `held`), and they come back once released. Rejected: a new error code (each
  client words it, and `ESTABLISHMENT_SUSPENDED` already says it to the staff);
  leaving the day failed (the shop would have to notice and tap Retry).
- 2026-12-06 - `DAILY_BAG_OWNER_INACTIVE` names both cases (email not confirmed,
  account suspended) and says to tap Publish once active (backend: Publish /
  Publier / «انشر»; web, whose failed-day button reads Retry: Retry / Réessayer
  / «إعادة المحاولة»). "Contact support" dropped: the owner acts.
- 2026-12-06 - A release while the platform keeps the store from trading hands
  the hold's offers to scope `shop` with no `by` (nobody paused them; `by` names
  a person); joining a shop's own pause writes that pause's author. Rejected:
  copying the release's caller (there is none: a sync runs on an event or the
  catch-up).
- 2026-12-06 - A store stop during a hold withdraws the hold's PAUSED offers
  (scope `owner`) with those on sale (`deactivateEstablishmentOffers`): left
  PAUSED, the release would hand them to the shop and its Resume would put back
  on sale what the stop withdrew. The shop's own pauses (scope `shop`, `offer`)
  stay PAUSED: its Resume is refused while the store cannot trade. Rejected:
  withdrawing every PAUSED offer (it erases the shop's own decision).
- 2026-12-06 - Field lists: the public page counts the hold (`lapsed`: the page
  stays, without offers; `VISIBILITY_FIELDS`); the store stop's `TRADING_FIELDS`
  and the scheduled reactivation leave it out on purpose (a stop cancels and
  refunds orders; the hold keeps them, and survives the store's reactivation).
  Rejected: hiding the page (`hidden` is for stores stopped for cause; the owner
  may only have an email to confirm).
- 2026-12-06 - An order that committed just before an administrator's (or the
  owner's own) status write is a booked order like any other and is kept and
  served (comment in `OrdersService.create`). Rejected: cancelling it from the
  listener (it contradicts "booked orders kept", and the customer was told yes).
- 2026-12-06 - A held shop's offer past its window is not synced again on every
  catch-up (it is the expiry job's), and one shop's failing sync neither stops
  the owner's other shops (`syncOwner`) nor the catch-up (`failed` in its
  summary). Cache purges run after the commit, only when the sync changed
  something. Proven in `owner-hold.integration.spec.ts`.

- 2026-12-06 - The shop's own dashboard state (`ordersState`, `tradingRefusal`)
  reads the stored hold, not the owner: a hold left behind by a lost event shows
  as suspended until the catch-up (10 minutes) or the shop's next Publish or
  Resume lifts it, and those succeed. Rejected: a users read on every
  `my-establishment` request (one more query on the dashboard's most frequent
  read, for a case that needs a lost in-process event).

## Open questions
