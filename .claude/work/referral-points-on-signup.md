---
status: in-review
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:ts; test:db:local on the loyalty specs;
  pnpm --filter @foodwaste/mobile type-check and the loyalty tests
---

## Intent

A referral pays when the person invited joins, not when they spend (owner,
2026-12-08). A friend who joins with a consumer's link: once the friend's
account is confirmed, the referrer and the friend each get 50 points. A shop
that joins with the link: once an admin approves the shop, the referrer gets 50
points (merchants have no points account; they never get referral points). No
purchase, no sale, no time limit.

## Constraints

- Owner answers, 2026-12-08: friend pays when the email is confirmed (Google
  sign-up counts as confirmed); the friend gets 50, the same as the referrer; a
  shop pays when an admin approves it; no limit per referrer; referrals made
  before the deploy stay under the old rule's outcome: unpaid.
- Once per referral, whatever order the events arrive in: the claim PENDING ->
  COMPLETED and both credits commit in one transaction.
- Events make it punctual, a daily sweep makes it durable (`domain.md`):
  `user.status_written` (email confirmation, Google take-over) and
  `admin.establishment.approved`; the sweep pays whatever they missed.
- An account that is not ACTIVE and verified is not paid; the sweep pays it
  later if it becomes so.
- A new point reason code is a registration chain: shared `PointReasonCode`,
  mobile `REASON_LABELS`, its keys in en / fr / ar.

## Tasks & Acceptance

- [x] Friend referral: paid to both (50 + 50) when the friend is verified and
      ACTIVE, from the status event, from registration when already verified
      (Google), and from the sweep. Never twice; never to a PENDING, SUSPENDED,
      BLOCKED or closed friend.
- [x] Shop referral: 50 to the referrer when the owner has an ACTIVE shop, from
      the approval event, from registration when already approved, and from the
      sweep. Never twice.
- [x] Referrals stored before the change (no `qualifiesOn`) are expired by the
      sweep and never paid.
- [x] The order-count referral path is removed (order listener steps,
      `updateFriendBagCount`, `updateBusinessOrderCount`).
- [x] New reason codes labelled in the app, en / fr / ar; the referral sheet's
      rules say the new terms.
- [ ] Gate green; adversarial lenses once.

## Decisions

- 2026-12-08: payout logic lives in `ReferralSettlementService`, not
  `GamificationService`: one file for when a referral pays, its sweep and its
  transaction. `GamificationService` keeps registration.
- 2026-12-08: new reason codes (`FRIEND_JOINED`, `JOINED_WITH_INVITE`,
  `SHOP_JOINED`) instead of reusing `FRIEND_REFERRAL` / `BUSINESS_REFERRAL`,
  whose labels say "bought N bags": the history rows already stored keep their
  meaning.
- 2026-12-08: new referrals carry `qualifiesOn` (`email_verified` /
  `shop_approved`) and no deadline; a referral without it is the old rule's.

- 2026-12-08: a referrer whose own account is not ACTIVE is not paid, and the
  friend waits with them (paid together, once the referrer is ACTIVE again): a
  referrer suspended for abuse keeps earning nothing.
- 2026-12-08: the order-count steps are removed from the order listener, not
  left inert: `order-completion-retry` and `order-once` now assert an order
  leaves every referral untouched.
- 2026-12-08: specs that built `GamificationService` through an untyped
  constructor (`as unknown as Ctor`) are typed now. Removing `cronLock` from it
  shifted the season model into the wrong slot and only failed at run time; a
  signature change now fails `check:ts`.
- 2026-12-08: the approval event has one name,
  `ADMIN_ESTABLISHMENT_APPROVED_EVENT`, used by the emitter and both listeners;
  the parity table covers the new one.
- 2026-12-08: the daily run reads only referrals that meet every condition of
  their payment (one `$lookup` each: friend confirmed, friend's points account,
  referrer ACTIVE; shop approved, referrer ACTIVE), so a referral it cannot pay
  never takes one of the 500 places. Proven by two full-batch cases in
  `referral-signup-payout`, each red with its condition removed.
- 2026-12-08 (owner: "remove it if not used by web or mobile"):
  `POST /loyalty/account` removed with its DTO, shared schema, error code and
  spec entry; no app called it. The admin's `POST /loyalty/points/add/:userId`
  stays (admin only). Stored `WELCOME_BONUS` / `REFERRAL_BONUS` rows keep their
  codes and labels. Proven in `hero-wall.integration.spec.ts` over HTTP: the
  route answers 404 and pays nobody; the admin adds points; consumer, merchant,
  moderator get 403, signed out 401. Both red when mutated.

## Open questions

- Non-blocking: the season ranking still counts these points; a fake-account
  farm is held only by the email check (owner chose no limit).
- Non-blocking (owner): the daily run marks every referral stored before the
  deploy EXPIRED (they stay unpaid, as chosen). It writes production data on its
  first midnight.
- Resolved 2026-12-08: the daily run settles at most 500 due referrals, and one
  its payment refused (referrer not ACTIVE, friend with no points account) was
  read again each night, so 500 of them would have starved the rest. See
  Decisions.
- Resolved 2026-12-08: the old `POST /loyalty/account` (200 points to any
  `referredBy`, a 100-point welcome bonus) is removed. See Decisions.
