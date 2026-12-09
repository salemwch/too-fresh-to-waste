# Loyalty Module

## Overview

The Loyalty module implements a comprehensive points-based reward system with
gamification features for the Too Fresh To Waste platform. Users earn points
through various activities (purchases, referrals, reviews, streaks) and can
donate points to community food relief.

**Key Features:**

- Tiered points system with multipliers
- Points donation to community food relief (100 points = 1 TND)
- Gamification: referral codes, login streaks, purchase streaks, review rewards
- Badge achievements for milestones
- Friend and business referrals, paid on the first orders or sales of the person
  invited, within their first month

## Architecture

### Module Structure

```
loyalty/
├── loyalty.module.ts              # Module definition, exports LoyaltyService + GamificationService
├── loyalty.controller.ts          # REST API endpoints
├── loyalty.service.ts             # Core loyalty logic (points, badges, donations)
├── dto/
│   └── loyalty-account.dto.ts     # Request/response DTOs
├── schemas/
│   └── loyalty-account.schema.ts  # Mongoose schema with gamification tracking
└── services/
    ├── gamification.service.ts    # Referral codes and registration, streaks, review points
    └── referral-settlement.service.ts # Pays a referral on first orders / sales; daily run
```

### Dependencies

- **DonationsModule** - Points donation integration (forwardRef for circular
  dependency)
- **MongooseModule** - LoyaltyAccount schema registration
- **@nestjs/schedule** - The daily referral settlement

## Database Schema

### LoyaltyAccount Collection

Located at: `loyalty-account.schema.ts:211`

**Core Fields:**

```typescript
userId: ObjectId (unique)           // Reference to User
totalPoints: number                 // Lifetime points accumulated
availablePoints: number             // Points available for donation
lifetimePointsEarned: number        // Total points ever earned (read-only metric)
totalOrdersCount: number            // Orders completed
totalAmountSpent: number            // Total TND spent
currentTier: string                 // Bronze/Silver/Gold/Platinum
badges: Badge[]                     // Achievement badges
pointsHistory: PointTransaction[]   // Audit trail of all point changes
referralCode: string                // Unique code like "JOHN1234"
```

**Gamification Fields:**

```typescript
friendReferrals: FriendReferral[]        // Friend referral tracking
businessReferrals: BusinessReferral[]    // Business referral tracking
loginStreak: LoginStreak                 // Daily login streak data
purchaseStreak: PurchaseStreak           // Purchase frequency tracking
reviewTracking: ReviewTracking           // Review history and points
```

**Indexes:**

- `{ totalPoints: -1 }` - Leaderboards
- `{ currentTier: 1 }` - Tier filtering
- `{ referralCode: 1 }` - Unique, sparse (only set when generated)
- `{ 'friendReferrals.friendUserId': 1 }` - Friend lookup
- `{ 'friendReferrals.status': 1, 'friendReferrals.expiresAt': 1 }` - Pending
  referrals (daily run) queries
- `{ 'businessReferrals.businessUserId': 1 }` - Business lookup
- `{ 'businessReferrals.status': 1, 'businessReferrals.expiresAt': 1 }` -
  Pending referrals (daily run) queries

### Sub-Schemas

**Badge** (`loyalty-account.schema.ts:19`)

```typescript
type: BadgeType (enum)       // newcomer, eco_warrior, frequent_saver, etc.
earnedAt: Date
name: string
description: string
iconUrl: string
```

**PointTransaction** (`loyalty-account.schema.ts:37`)

```typescript
amount: number               // Positive or negative
type: 'earned' | 'redeemed' | 'expired' | 'donated'
reason: string               // English text, still written for older apps
reasonCode?: PointReasonCode // What it was for; the apps translate it
reasonParams?: { bags?, day?, days? } // The numbers in the label
orderId?: ObjectId           // Reference if order-related
offerId?: ObjectId           // Reference if offer-related
createdAt: Date
expiresAt?: Date             // Points expiration (default: 1 year)
bagCount?: number            // Bags in the order (order pickups)
```

`reasonCode` (`PointReasonCode`, `packages/shared`) and `reasonParams` were
added 2026-10-23 as an expand step: every write site sets them **and** still
writes the English `reason`, because older app versions show it. Rows stored
before that have only `reason` and are not backfilled; the app shows `reason`
for them, for a code it does not know, and for the free-text codes
(`ADMIN_ADJUSTMENT`, `DONATION_MESSAGE`). `LoyaltyService.addPoints` takes the
reason as a required third argument, so a new caller cannot skip it. Covered by
`__tests__/point-reason-codes.integration.spec.ts`.

**FriendReferral** (`loyalty-account.schema.ts`)

```typescript
friendUserId: ObjectId
referredAt: Date
qualifiesOn?: 'first_orders' // absent: old rule, converted or expired by the daily run
expiresAt?: Date             // end of the friend's month: referredAt + 30 days
friendBagCount: number       // old rule only, not written any more
status: 'pending' | 'completed' | 'expired'
completedAt?: Date
pointsAwarded: number        // 50 when completed
```

**BusinessReferral** (`loyalty-account.schema.ts`)

```typescript
businessUserId: ObjectId
establishmentId?: ObjectId   // the approved shop that paid it
referredAt: Date
qualifiesOn?: 'first_sales'  // absent: old rule, converted or expired by the daily run
windowStartsAt?: Date        // the shop's month starts: first seen approved
expiresAt?: Date             // end of the shop's month: windowStartsAt + 30 days
businessOrderCount: number   // old rule only, not written any more
status: 'pending' | 'completed' | 'expired'
completedAt?: Date
pointsAwarded: number        // 50 when completed
```

**LoginStreak** (`loyalty-account.schema.ts:151`)

```typescript
currentStreak: number        // Current consecutive days
lastLoginDate?: Date
pointsEarnedThisSeason: number // Max 120 points/season (resets when a new season starts)
seasonStartDate: Date | null   // Season the count belongs to; null = not counted yet
pointsEarnedThisMonth: number  // Deprecated, no longer written
monthlyResetDate?: Date        // Deprecated, no longer written
longestStreak: number        // Historical best
```

**PurchaseStreak** (`loyalty-account.schema.ts:173`)

```typescript
bagsThisPeriod: number       // Bags in current 15-day period
periodStartDate?: Date
completionsThisSeason: number // Bonuses this season, max 6
seasonStartDate: Date | null  // Season the count belongs to; null = not counted yet
completedThisMonth: boolean   // Deprecated, no longer written
monthlyResetDate?: Date       // Deprecated, no longer written
totalStreaksCompleted: number
```

**ReviewTracking** (`loyalty-account.schema.ts:195`)

```typescript
reviewedOrderIds: ObjectId[] // Prevent duplicate review points
totalReviewsCount: number
totalReviewPoints: number
```

## Points System

### Tier Configuration

Defined in `loyalty.service.ts:22`

| Tier     | Min Points | Multiplier | Benefits                    |
| -------- | ---------- | ---------- | --------------------------- |
| Bronze   | 0          | 1.0×       | Standard earning rate       |
| Silver   | 400        | 1.2×       | 20% bonus on points earned  |
| Gold     | 1,200      | 1.5×       | 50% bonus on points earned  |
| Platinum | 2,700      | 2.0×       | 100% bonus on points earned |

**Note:** Tiers apply multipliers to point earnings but **do not provide
discounts**.

### Points to TND Conversion

`loyalty.service.ts:33`

- **Rate:** 100 points = 1 TND
- **Usage:** Points donation to community food relief only
- **Meal estimate:** Based on `DONATION_CONSTANTS.MEAL_COST_ESTIMATE_TND` from
  DonationsModule

### Earning Points

No points are paid for creating an account. The account is created at sign-up
(`GamificationService.createLoyaltyAccountForNewUser`, from `user.registered`);
referrals pay through `ReferralSettlementService` (see Referrals). The old
`POST /loyalty/account`, which paid a 100-point welcome bonus and 200 points to
any `referredBy` its caller named, was removed on 2026-12-08: no app called it.
Rows stored with `WELCOME_BONUS` / `REFERRAL_BONUS` keep their codes.

**Order Completion** (called by OrderService)

- Points awarded via `addPoints()` based on order value
- Multiplied by current tier multiplier

**Gamification Rewards:**

- See "Gamification Features" section below

### Donating Points

`loyalty.service.ts:142` | Endpoint: `POST /loyalty/donate`

**Process:**

1. Validate user has sufficient `availablePoints`
2. Convert points to TND: `donationAmount = points × 0.01`
3. Calculate estimated meals:
   `Math.floor(donationAmount / MEAL_COST_ESTIMATE_TND)`
4. Deduct points from user account
5. Add to active donation pool via `DonationsService`
6. Create 'donated' type transaction in `pointsHistory`

**Response:**

```typescript
{
  success: true,
  pointsDonated: 500,
  donationAmount: 5.00,
  currency: "TND",
  estimatedMeals: 2,
  remainingPoints: 1500,
  message: "Thank you! Your 500 points have been converted to 5.00 TND..."
}
```

## Gamification Features

Constants defined in `gamification.service.ts:17`

### 1. Referral Code System

**Generation** (`gamification.service.ts:64`)

- Format: `NAME1234` (4 chars from name + 4 random alphanumeric)
- Unique constraint enforced by MongoDB index
- Fallback to timestamp-based code if collision after 10 attempts

**Usage:**

- Users share code with friends and businesses
- New users enter code during signup
- Endpoint: `GET /loyalty/referral-code` returns user's code

### 2. Referrals pay on first orders and sales (owner, 2026-12-09)

`ReferralSettlementService`; points and targets in
`constants/referral-points.ts` (`REFERRAL_POINTS`, `REFERRAL_TARGET`). No limit
per referrer. Counted in separate completed orders (status in
`FULFILLED_ORDER_STATUSES`: picked up, delivered, completed): one order of two
bags is one; a cancelled, expired, unfinished or refunded order is not counted.
Counted from the orders collection each time, never from a counter.

- **A friend** (a consumer who signs up with the code): 2 completed orders
  placed within 30 days of signing up (`referredAt` to `expiresAt`). The
  referrer gets 50 (`FRIEND_FIRST_ORDERS`) and the friend 50
  (`INVITE_FIRST_ORDERS`), both with `params.orders`. The friend's account must
  be ACTIVE with its email verified.
- **A shop** (a merchant who signs up with the code): 5 completed orders at the
  merchant's shops placed within 30 days of the first time one of them is seen
  approved (`windowStartsAt` to `expiresAt`), not counting the referrer's own
  orders. The referrer gets 50 (`SHOP_FIRST_SALES`). The merchant gets nothing;
  merchants have no points account.
- A referrer whose own account is not ACTIVE is not paid; a referral that met
  its target waits for them and never expires.
- One that has not met it is expired by the daily run 2 days after its month
  ends (`expiryGraceDays`: an order placed inside the month may complete after
  it). Points already paid are not taken back on a later refund.

**When it pays:** `order.completed` (the buyer's and the shop's referral),
`user.status_written` (the friend confirmed or made ACTIVE again) and
`admin.establishment.approved` (starts the shop's month) in
`ReferralEventsListener`; and the daily run (`settleDailyReferrals`, midnight,
lock `loyalty.referral-settlement`) for what the events missed. The claim
PENDING -> COMPLETED and every credit commit in one transaction, so a referral
pays once however often it runs.

**Referrals made before 2026-12-09** carry no `qualifiesOn`. One still inside
its old deadline continues under this rule (a friend keeps its deadline, a shop
starts its month at approval, or at the daily run if already approved); the
others are marked EXPIRED, never paid.

### Order completion work is retried from MongoDB

`order.completed` runs in process (EventEmitter2), so nothing redelivers it. The
order's points row is written with `completionPending` (merchant, completion
time, bags, `nextAttemptAt`), in the same update as the points. When every step
(purchase streak, community goal, season bags, merchant leaderboard) succeeds it
is removed; otherwise `OrderCompletionSweepTask` (every 5 minutes,
`CronSchedule.LOYALTY_ORDER_COMPLETION_SWEEP`) runs the steps again at 5m, 15m,
1h, 3h and 6h, then parks the row (`parkedAt`) and logs it for a person. Every
step keys on the order, so a retry pays exactly once.

When the order's points themselves fail to pay, no row is written, so the order
is the record: `OwedOrderPointsSweepTask` (hourly,
`CronSchedule.LOYALTY_OWED_ORDER_SWEEP`) reads completed orders (PICKED_UP or
COMPLETED at `pickedUpAt`, DELIVERED at `deliveredAt`) from the last 48 hours,
older than 15 minutes, through the `{ status, pickedUpAt }` and
`{ status, deliveredAt }` indexes, and pays any without its own points row
through the event's path (once: the credit refuses a second row for an order). A
run reads at most 1,000 orders of each kind and the next goes on from where it
stopped (a place kept in Redis); once it reaches the window's end, the next run
starts again at its start, so a failed order is retried. An order of a closed or
anonymised account (or with no user row) is not paid, and no loyalty account is
opened for it.

A referral reads completed orders itself (see 2.); this retry has no referral
step.

### 3. Login Streak

**Rules:**

- **2 points/day** for first **10 consecutive login days**
- **Max 120 points per season** (resets when a new season - `VotingCycle` -
  starts)
- Streak breaks if user doesn't log in for >1 day
- The day count restarts at each season start, like every other season counter
  (owner decision 2026-10-26): the first login of a new season is day 1

**Implementation** (`gamification.service.ts:324`)

- Called when user logs in: `recordDailyLogin(userId)`
- Checks if already logged in today (no double points)
- Checks if yesterday's login exists (streak continues or resets)
- Awards points if within 10-day window and under the season cap
- The season count is recounted from `pointsHistory` whenever the stored
  `seasonStartDate` is not the current season's (see
  `utils/streak-season.util.ts`)
- Tracks `longestStreak` for historical stats
- The day and its points commit in one transaction: a login whose points fail to
  pay leaves the day unclaimed, so the next login pays it

**Integration Point:** AuthService should call
`gamificationService.recordDailyLogin(userId)` after successful login

### 4. Purchase Streak

**Rules:**

- Buy **15 bags within 15 days** → **10 points**
- Up to **6 bonuses per season**; a bonus starts a new 15-day window
- Period resets if 15 days pass without completion

**Implementation** (`gamification.service.ts:410`)

- Called on order pickup: `updatePurchaseStreak(userId, bagsCount)`
- Tracks `bagsThisPeriod` and `periodStartDate`
- Awards points when threshold reached and the season has bonuses left; the
  claim is a conditional update, so concurrent pickups pay once
- The claim and its points commit in one transaction; an order claims at most
  once (`streakClaimOpen` on its points row), and a failed payment is paid by
  the order's retry or the next pickup
- An order's bags count in the season it completed in, however late its step
  runs (a retry can run after the next season started); once the account counts
  a later season, the old season's window is gone and they count nowhere
- Resets period if 15 days expire

**Integration Point:** OrderService must call
`gamificationService.updatePurchaseStreak(userId, bagsCount)` on pickup
confirmation

### 5. Review Rewards

**Rules:**

- **10 points** per reviewed order, once, whatever the review says (no word
  count since 2026-10-24)
- Paid the moment the review is written, never taken back by moderation (owner,
  2026-10-25)

**Implementation**
(`GamificationService.awardReviewPoints(userId, orderId, session)`)

- Runs inside the review's own transaction (`ReviewsService.create`): the review
  and its points commit together or not at all
- Opens the account if the reviewer has none, then
  `LoyaltyService.creditPointsInTransaction` writes the points and the
  `REVIEW_SUBMITTED` row; its filter refuses a second review row for the order
  (`pointsHistory` is never capped, so this is the once-per-order guard)
- Then records the order in `reviewTracking.reviewedOrderIds` (capped) and the
  review counters
- After the commit, `afterReviewPointsCommitted` runs the badges and the
  leaderboard cache (`LoyaltyService.afterPointsCredited`)

## Badge System

Badges are awarded automatically by `loyalty.service.ts:254`
(checkAndAwardBadges)

### Badge Types

Defined in `loyalty-account.schema.ts:4`

```typescript
enum BadgeType {
  NEWCOMER = 'newcomer', // Welcome badge (auto-awarded)
  ECO_WARRIOR = 'eco_warrior', // 1000 TND spent
  FREQUENT_SAVER = 'frequent_saver', // 10 orders completed
  EARLY_BIRD = 'early_bird', // (Not implemented yet)
  NIGHT_OWL = 'night_owl', // (Not implemented yet)
  LOYAL_CUSTOMER = 'loyal_customer', // (Not implemented yet)
  SUPER_SAVER = 'super_saver', // (Not implemented yet)
  COMMUNITY_CHAMPION = 'community_champion', // (Not implemented yet)
  STREAK_MASTER = 'streak_master', // (Not implemented yet)
  REFERRAL_CHAMPION = 'referral_champion', // (Not implemented yet)
  BUSINESS_RECRUITER = 'business_recruiter', // (Not implemented yet)
  REVIEWER = 'reviewer', // (Not implemented yet)
}
```

### Current Auto-Awarded Badges

**NEWCOMER** - Awarded on account creation

```typescript
{
  type: 'newcomer',
  name: 'Welcome to Too Fresh To Waste',
  description: 'Joined the fight against food waste',
  iconUrl: '/badges/newcomer.png'
}
```

**FREQUENT_SAVER** - Awarded after 10 orders

```typescript
{
  type: 'frequent_saver',
  name: 'Frequent Saver',
  description: 'Completed 10 orders',
  iconUrl: '/badges/frequent-saver.png'
}
```

**ECO_WARRIOR** - Awarded after 1000 TND spent

```typescript
{
  type: 'eco_warrior',
  name: 'Eco Warrior',
  description: 'Saved 1000 TND worth of food',
  iconUrl: '/badges/eco-warrior.png'
}
```

**Note:** Badge checks run after `addPoints()` calls. Other badge types defined
in schema but not yet implemented.

## API Endpoints

All endpoints under `/loyalty` require `@UseGuards(JwtAuthGuard)` - Bearer token
authentication required.

### Core Loyalty

**GET /loyalty/account**

- Summary: Get user loyalty account
- Response: 200 - Full LoyaltyAccount document
- Error: 404 - Account not found

**GET /loyalty/stats**

- Summary: Get loyalty statistics summary
- Response: 200 - `LoyaltyStatsDto` (points, tier, badges, orders, spending)

**POST /loyalty/points/add** (Admin only)

- Guards: `JwtAuthGuard` + `RolesGuard` + `@Roles(ADMIN)`
- Params: `userId` (path parameter)
- Body: `AddPointsDto` (amount, reason, optional orderId/offerId/expiresAt)
- Response: 200 - Updated LoyaltyAccount
- Error: 403 - Not admin

### Donations

**POST /loyalty/donate**

- Summary: Donate points to community food relief
- Body: `DonatePointsDto` (amount, optional isAnonymous, message)
- Response: 200 - `DonatePointsResponseDto` (conversion details, estimated
  meals)
- Error: 400 - Insufficient points | 404 - Account not found
- Conversion: 100 points = 1 TND

**GET /loyalty/donations/history**

- Summary: Get user donation history
- Response: 200 - Array of `PointTransaction` with type='donated'

### Gamification

**GET /loyalty/referral-code**

- Summary: Get or generate referral code
- Response: 200 - `{ referralCode: string }`
- Auto-generates code if user doesn't have one

**GET /loyalty/gamification**

- Summary: Get gamification progress
- Response: 200 - Full gamification stats (referrals, streaks, reviews)
- See `gamification.service.ts:536` for response structure

**POST /loyalty/login-streak**

- Summary: Record daily login for streak
- Response: 200 - `{ streakDays, pointsAwarded, message }`
- Awards 2 pts/day for 10-day streaks (max 120 pts per season)
- Idempotent: Returns 0 points if already logged in today

### Heroes Wall

Spec: `.claude/work/heroes-wall.md`. Consent lives on the account as
`heroWall: { optedIn, showPhoto, optedInAt, updatedAt }`, both switches off by
default (an account stored before the field existed hydrates as off).

**PATCH /loyalty/hero-wall** (consumers only)

- Guards: `JwtAuthGuard` + `RolesGuard` + `@Roles(CONSUMER)`
- Body: `UpdateHeroWallDto` `{ optedIn: boolean, showPhoto: boolean }`, both
  required
- Response: 200 - `{ optedIn, showPhoto, optedInAt }` as stored
- Rules (one atomic pipeline update): off clears `showPhoto` and `optedInAt`;
  off then on restarts `optedInAt`; staying on keeps it. Deletes the shared wall
  cache entry, so the change shows on the next request.
- Error: 400 - missing or non-boolean field | 403 - not a consumer | 404 -
  account not found

**GET /heroes** (public, `HeroWallController`)

- Response: 200 - `{ heroes: PublicHero[], total }`, top 100 by bags saved, then
  `optedInAt`, then `_id`; `total` counts every eligible hero
- `PublicHero`: exactly
  `rank, displayName, photoUrl, city, bagsSaved, carbonAvoidedKg, heroSince`. No
  id or contact data.
- Eligible: opted in, loyalty `isActive`, `totalBagsSaved >= 1`, user ACTIVE,
  not soft-deleted, role consumer, non-blank first name
- `city`: the shop city of most of their fulfilled orders (ties by name); orders
  at deleted shops are ignored
- Cached 5 minutes as `public:hero-wall:v1`; also cleared when an admin deletes
  or restores a user (`AdminUserEventsListener`). Suspension or a role change
  takes effect within the 5 minutes.

## Integration Points

Other modules must integrate with LoyaltyService/GamificationService at specific
lifecycle hooks:

### 1. AuthService Integration

**On successful login** → Call `gamificationService.recordDailyLogin(userId)`

```typescript
// In auth.service.ts login() method
async login(user: User) {
  // ... JWT generation ...

  // Record login streak
  try {
    await this.gamificationService.recordDailyLogin(user._id.toString());
  } catch (error) {
    this.logger.error('Failed to record login streak', error);
    // Non-blocking: login succeeds even if streak fails
  }

  return { accessToken, refreshToken };
}
```

### 2. OrderService Integration

**On order pickup confirmation** → Call multiple gamification hooks:

```typescript
// In order.service.ts confirmPickup() method
async confirmPickup(orderId: string) {
  // ... order status update ...

  const order = await this.orderModel.findById(orderId).populate('userId');
  const userId = order.userId._id.toString();

  // 1. Update purchase streak (referrals read the orders themselves)
  await this.gamificationService.updatePurchaseStreak(userId, order.bagsCount);

  // 2. Award order points (if applicable). The third argument is required:
  // the reason code the apps translate (see PointTransaction above).
  await this.loyaltyService.addPoints(
    userId,
    {
      amount: calculateOrderPoints(order.totalAmount),
      reason: 'Order completed',
      orderId: order._id.toString(),
    },
    { code: PointReasonCode.ORDER_PICKUP, params: { bags: order.bagsCount } },
  );
}
```

### 3. ReviewService Integration

**On review creation**, inside the review's transaction, then after it:

```typescript
// reviews.service.ts create()
await session.withTransaction(async () => {
  // ... the review, the order's isRated ...
  const points = await this.gamificationService.awardReviewPoints(
    reviewerId,
    orderId,
    session,
  );
  pointsAccount = points.account;
});
if (pointsAccount !== undefined) {
  await this.gamificationService.afterReviewPointsCommitted(
    reviewerId,
    orderId,
    pointsAccount,
  );
}
```

### 4. Registration

`user.registered` → `UserEventsListener`: creates the consumer's points account
(`createLoyaltyAccountForNewUser`; a merchant gets none), then, with a referral
code, records the referral (`checkAndRecordReferredIdentity`, then
`registerFriendReferral` / `registerBusinessReferral`, which sets the friend's
month) and settles it at once: a shop approved before its owner named the code
starts its month then (`ReferralSettlementService`).

## Cron Jobs

### Daily referral settlement

`ReferralSettlementService.settleDailyReferrals`, midnight, under the cron lock
`loyalty.referral-settlement`. In order: converts old-rule referrals still in
time and expires the others; starts the month of a shop approved without the
event; pays every referral whose target is met and whose payment conditions hold
(each condition read in the same aggregation, so unpayable ones never fill the
500-row batch); then expires PENDING referrals whose month ended more than 2
days ago short of their target. A referral that fails is logged and left for the
next run.

## Security & Validation

### Authentication

- All endpoints require JWT bearer token
- User ID extracted from JWT via `@GetUser('id')` decorator
- Admin-only endpoints use `@Roles(UserRole.ADMIN)` guard

### Input Validation

- DTOs use `class-validator` decorators
- Points amounts: `@Min(1)` - prevent negative or zero
- MongoDB ObjectIds: `@IsMongoId()` validation
- Strings: `@IsString()` with optional `@IsOptional()`

### Business Logic Validation

- Duplicate prevention: Check existing account before creation
- Point sufficiency: Verify `availablePoints >= donateDto.amount`
- Duplicate review prevention: Check `reviewedOrderIds` array
- Word count enforcement:
  `reviewText.trim().split(/\s+/).filter(w => w.length > 0).length >= 6`

### Error Handling

- `NotFoundException` - Account not found (404)
- `BadRequestException` - Insufficient points, account exists (400)
- Try-catch blocks with structured logging via Winston
- Non-blocking gamification: Login/order processing succeeds even if
  gamification fails

## Testing Recommendations

### Unit Tests

**LoyaltyService:**

- `addPoints()` - Tier multiplier application, point history tracking
- `donatePoints()` - Conversion rate, pool integration, insufficient points
- `getCurrentTier()` - Tier thresholds
- `checkAndAwardBadges()` - Milestone detection, duplicate prevention

**GamificationService:**

- `generateReferralCode()` - Uniqueness, format, collision handling
- `recordDailyLogin()` - Streak continuation, season cap, idempotency
- `updatePurchaseStreak()` - Period reset, season limit, atomic claim
- `awardReviewPoints()` - Same transaction as the review, once per order
- `updateFriendBagCount()` - Threshold detection, points award
- `expireStaleReferrals()` - Cron job logic

### Integration Tests

- Create account → Add points → Check tier progression
- Donate points → Verify pool update → Check transaction history
- Friend signup → Purchase 10 bags → Verify referrer points
- Login 10 days → Verify streak points and the per-season cap (120)
- Submit review → Verify word count → Check points awarded

### E2E Tests

- Full user journey: Register with referral → Complete orders → Earn badges →
  Donate points
- Concurrent referral completions
- Cron job execution

## Known Issues & Future Enhancements

### Current Limitations

1. **Badge System:** Only 3 of 12 badge types implemented (NEWCOMER,
   FREQUENT_SAVER, ECO_WARRIOR)
2. **Points Redemption:** No redemption system implemented yet (only donation)
3. **Leaderboards:** Schema indexed for leaderboards but no endpoints
4. **Point Expiration:** `expiresAt` field exists but no cron job to expire
   points
5. **Referral Code Sharing:** No built-in sharing mechanism (email, SMS)

### Potential Enhancements

- **Admin Dashboard:** Monitor total points in circulation, redemption rates
- **Point Expiration:** Implement cron to mark points as 'expired' after 1 year
- **Merchant Points:** Separate points pool for businesses
- **Tiered Benefits:** Add discount percentages or priority pickup for higher
  tiers
- **Social Sharing:** Generate referral links with deep links to mobile app
- **Badge Icons:** Implement CDN-backed badge image storage
- **Notification Integration:** Alert users on badge unlocks, referral
  completions
- **Analytics:** Track points velocity, popular earning methods, donation
  patterns

## Monitoring & Observability

### Logs

**Key Log Events:**

- Loyalty account creation: `Loyalty account created for user: ${userId}`
- Points added: `Added ${points} points to user: ${userId}`
- Referral completion:
  `Friend/Business referral completed! Awarded ${points} points...`
- Login streak:
  `Awarded ${points} login streak points to ${userId} (Day ${day})`
- Cron job:
  `Expired referrals: ${friendCount} friend, ${businessCount} business`

**Error Logs:**

- Account creation failures
- Points transaction failures
- Gamification integration errors (non-blocking)

### Metrics to Track

- **Total Points Issued:** Sum of all `lifetimePointsEarned`
- **Total Points Donated:** Sum of all 'donated' transactions
- **Referral Conversion Rate:** `completedReferrals / totalReferrals`
- **Streak Engagement:** % of users with active streaks
- **Badge Distribution:** Count per badge type

### Health Checks

No dedicated health checks. Consider adding:

- Verify LoyaltyAccount collection accessible
- Check for orphaned referrals (referrer/friend user deleted)
- Monitor points:TND conversion rate consistency

## Swagger Documentation

Swagger tags: `@ApiTags('Loyalty')` Auth: `@ApiBearerAuth()` Access:
`http://localhost:3000/api/v1/api-docs#/Loyalty`

All endpoints documented with:

- `@ApiOperation({ summary })` - Endpoint description
- `@ApiResponse()` - Status codes and descriptions
- DTOs automatically generate request/response schemas

## References

**Source Files:**

- `loyalty.controller.ts:27` - Controller with all endpoints
- `loyalty.service.ts:14` - Core loyalty logic
- `gamification.service.ts:47` - Gamification features
- `loyalty-account.schema.ts:211` - Database schema
- `loyalty-account.dto.ts:1` - Request/response DTOs

**Related Modules:**

- `src/donations/` - Points donation integration
- `src/auth/` - Login streak integration point
- `src/orders/` - Order completion, purchase streak integration
- `src/reviews/` - Review points integration

**External Dependencies:**

- Mongoose 8.18 - Schema definition, queries
- @nestjs/schedule - Cron jobs
- class-validator - DTO validation

---

**Last Updated:** 2026-01-15 **Module Version:** NestJS 11 **Maintainer:**
Backend Team
