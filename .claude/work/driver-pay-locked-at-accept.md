---
status: done
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:all && pnpm --filter @foodwaste/backend
  test:db:local src/drivers src/payments && pnpm --filter @foodwaste/mobile
  type-check && pnpm --filter @foodwaste/mobile test
---

## Intent

A driver must know exactly what he pays the store before he takes an order, and
pay exactly that at pickup. Today he sees an estimate ("about X, final at
pickup") computed on the store's current round, so two drivers holding orders of
the same store both see the same reduction, and the figure can change at pickup.
Lock it at accept: the order takes its part of the store's round, the next
driver sees what is left, and a release gives the part back.

## Constraints

- Rounds as in `.claude/work/driver-settlement-rounds-and-reports.md`: a round
  opens at 5 TND or more and takes the whole balance; every TFTW-controlled
  order settles `min(round left, subtotal)`; its own 19% waits outside.
- The driver never sees the store's balance or round; he sees what he pays the
  store, and how much of this order goes to the store's settlement (owner,
  2026-11-12: "pay 9 TND because 1 TND is for a settlement").
- Only `CommissionService` decides and moves commission money.
- Invariant kept: `sum(accrued) - sum(settled) +- reversals = commissionDue`.

## Owner examples (2026-11-12)

| Store owes                            | Order  | Driver pays the store | To the settlement |
| ------------------------------------- | ------ | --------------------- | ----------------- |
| 5.500                                 | 4.500  | 0                     | 4.500             |
| (1.000 left, held by the order above) | 10.000 | 9.000                 | 1.000             |

## Tasks & Acceptance

- [x] T1 Pure rule: `decideStorePayLock` (round left minus what held orders
      reserved) and `decideCommission` honouring a locked settlement; every
      example above is a test row.
- [x] T2 Accept locks in one transaction with the claim: `order.storePayLock`
      `{ payStore, settlement, lockedAt }`; the store's `payLockSeq` is bumped
      so two accepts on one store serialize (write conflict, retried).
- [x] T3 Reservations are derived: the sum of `storePayLock.settlement` over the
      store's DRIVER_ASSIGNED orders. Unassign, timeout and cancel free it by
      leaving that status; release also unsets the lock.
- [x] T4 Pickup settles exactly the locked amount
      (`driverInstruction.payMerchant     === storePayLock.payStore`), even when
      a refund shrank the round since.
- [x] T5 Pool and active order: `storePay { payStore, settlement, locked }` plus
      the old `payMerchantEstimate` for older apps; the pool subtracts what held
      orders reserved.
- [x] T6 Mobile: one "Pay the store" block on the list, detail and active
      screens; 0 reads "Nothing to pay the store"; the settlement part is named;
      no "about", no "final at pickup". en / fr / ar.
- [x] T7 Real-MongoDB HTTP tests: the owner's two examples across two drivers,
      racing accepts, release by unassign / timeout / cancel, pickup pays the
      lock, refund in between.

## Decisions

- 2026-11-12 (owner): lock at accept; no "about", no "final at pickup".
- 2026-11-12 (engineering): reservations are **derived** from the held orders,
  not a counter on the store. Every way out of DRIVER_ASSIGNED (unassign, the
  timeout job and its sweep, any cancel by customer, store or admin) frees the
  reservation by itself, so no release path can be forgotten and nothing can
  drift. Rejected: a `commissionReserved` counter with `$inc` on accept and
  `-$inc` on every release (each cancel path would need it; one missed path
  leaks reserved money forever).
- 2026-11-12 (engineering): accepts on one store serialize through a real write
  on the store (`$inc payLockSeq`) inside the accept transaction: MongoDB turns
  the second writer into a write conflict and `withTransaction` retries it on a
  snapshot that sees the first lock. `$inc` is a real change every time, so the
  conflict never depends on how the server treats an update that changes
  nothing. Proven red without it: with a plain read of the store instead, five
  accepts held at the same point locked 20 TND of a 5.500 round.
- 2026-11-12 (engineering): the round still opens and moves only at pickup
  (`applyForOrder`); accept only reserves. Pickup honours the lock even when a
  refund shrank the round meanwhile: the store's balance then goes lower (a
  credit it gets back on its next orders), which keeps the invariant.
- 2026-11-12 (engineering): a lock is written on every accept, 0 when nothing
  settles (model inactive, merchant-controlled, no `paymentControl`, store
  missing), so the driver's figure is always the one he pays. Orders accepted
  before this release carry no lock and keep the pickup-time decision.

## Open questions

- (non-blocking) The pool figure is what the driver would lock now; if another
  driver of the same store accepts first, the accept answer carries the new
  figure and the active screen shows it.

## Status note (2026-11-12)

Merged in PR #184 (`ef81aa16`, live). The mobile part ships with the next AAB;
its device check is tracked in `open-work-2026-11-12.md` under owner items.
