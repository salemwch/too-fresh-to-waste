---
status: done
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:ts; test:db:local on the loyalty specs;
  pnpm --filter @foodwaste/mobile type-check and the loyalty tests
---

## Intent

**Revised 2026-12-09 (owner): a referral pays after real use, not at sign-up.**
A friend invited by a consumer: once the friend has 2 separate completed orders
(picked up or delivered) placed within 30 days of signing up, the referrer and
the friend each get 50 points. A shop invited by a consumer: once the shop has 5
separate completed orders placed within 30 days of its approval, the referrer
gets 50 points. Otherwise the referral expires unpaid. The 2026-12-08 intent
below is kept for history; where they differ, this paragraph wins.

**2026-12-08 intent (superseded):**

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

- 2026-12-09 (owner, revises the 2026-12-08 intent): paid on orders, not on
  joining. Answers: separate completed orders count (one order of 2 bags is 1);
  a friend needs 2 within 30 days of sign-up, a shop 5 within 30 days of its
  approval; a friend's payment is 50 to each side, a shop's 50 to the referrer;
  an old-rule referral still inside its deadline continues under the new rule,
  one past it expires unpaid (reverses "old-rule referrals stay unpaid" for
  those still in time).
- 2026-12-09: counted from the orders themselves at payment time (status in
  `FULFILLED_ORDER_STATUSES`, `createdAt` inside the window; indexes
  `customerId+status+createdAt`, `merchantId+status+createdAt`), never from
  counters. Rejected: the old per-event counters (`friendBagCount`,
  `countedOrderIds`), which needed their own idempotency per order and drift
  when an event is lost or an order is refunded. A refunded order no longer
  counts; points already paid are not taken back (order points are not either).
- 2026-12-09: a shop's own referrer buying at it does not count toward its 5.
- 2026-12-09: a referral whose window ended is expired by the daily run only
  after a 2-day grace (an order placed inside the window can complete after it),
  and only if its count is not met: one met but not payable yet (referrer
  suspended) waits, as before.
- 2026-12-09: the three branch-only reason codes are renamed before they ship
  (`FRIEND_FIRST_ORDERS`, `INVITE_FIRST_ORDERS`, `SHOP_FIRST_SALES`, param
  `orders`): "joined" no longer says what was paid for. No stored row has them.
- 2026-12-09: an old-rule shop referral still in time starts its 30 days at
  approval; if its shop is already approved, at the daily run that converts it.

## Tasks & Acceptance (2026-12-09 revision)

- [x] Friend: 2 completed orders inside 30 days of sign-up pay 50 + 50, from
      `order.completed`, the status event and the daily run; once only. One
      order of 2 bags, a cancelled / expired / refunded / unfinished order, or
      an order placed after the window does not count.
- [x] Shop: the window starts at approval; 5 completed orders inside it pay the
      referrer 50; the referrer's own orders do not count; orders across the
      merchant's shops count together; once only.
- [x] Daily run: converts old-rule referrals still in time, starts windows the
      approval event missed, pays what events missed, expires unmet referrals
      after window + 2 days; a full batch of unpayable ones never starves the
      rest.
- [x] Reason codes renamed with labels in en / fr / ar; the referral sheet and
      the consumer marketing page say the new terms.
- [x] Gate green; adversarial lenses once.

- 2026-12-09: a shop referral whose shop is never approved has no month, so it
  stays PENDING and never expires (nothing to count against). The daily run
  starts the month of a shop approved without the event.
- 2026-12-09: the referral sheet, the activity labels and the consumer page say
  the new terms in en / fr / ar; the leaderboard prize wording on the consumer
  page is left for the leaves change (Tunisian law), not this one.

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

- Resolved (2026-12-09): `test:db:local` runs once the root `.env` carries
  `REDIS_PASSWORD` (owner set it to the backend's and recreated Redis).
  `referral-signup-payout.integration.spec.ts`: 85 / 85 on real MongoDB; 15 hand
  mutations of the rule (statuses, month bounds, grace, targets, referrer's own
  orders, deleted orders, month restart, old-rule deadline, confirmation, order
  event, expiry of met referrals) each fail it. Related suites (loyalty, users,
  merchant sign-up, user cascade) 717 / 717. Full `test:db:local`: 255 suites,
  7,662 / 7,662.
- 2026-12-09: `check:all` green (375 suites, 8,192 tests; no lint warning in the
  changed files). The four review lenses ran inline in the session, not as
  separate agents.
