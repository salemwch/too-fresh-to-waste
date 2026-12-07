# Reviews Module Documentation

## Overview

The Reviews module provides a comprehensive review and rating system for the Too
Fresh To Waste food waste reduction marketplace. It enables customers to review
establishments, orders, and offers, with moderation, analytics, and gamification
integration.

### A review is stars plus highlights (2026-10-24)

Owner decision, recorded in `.claude/work/structured-reviews.md`. Where an older
section below disagrees, this one is current.

- **Input** (`POST /reviews`, JSON only): `establishmentId`, `orderId`,
  `offerId?`, `type?`, `overallRating` (whole stars, 1-5) and `tags?`, the
  highlights picked: a closed set
  `food | value | staff | packaged | pickup | eco`, each kept once
  (`utils/review-highlights.ts`). `title`, `images`, `reviewerLocation` and
  `metadata` are refused (400).
- **Accepted and ignored**, for app versions already installed: `comment`,
  `detailedRatings`, `isRecommended`. Nothing the client wrote is stored. The
  server sets `detailedRatings` (each picked highlight scored with the rating)
  and `isRecommended` (rating >= 4).
- **No free text, so no word filter**: a new review is `approved` at once.
  Reports (3 flag it), `PATCH /reviews/:id/moderate` and bulk moderation still
  apply. The merchant is emailed once when a review is public: on creation, or
  when a moderator approves it (`ReviewOwnerNotifier`, via
  `ReviewEventListener`). At least once, sent once: the claim marks the email
  owed (`ownerNoticePending`), one job per review (`review-owner-<id>` on the
  notifications queue) sends it and records each recipient, and a five-minute
  sweep (`ReviewOwnerNoticeSweepTask`) queues it again if the job was lost. Each
  notice it queues waits longer before it is queued again (from five minutes,
  doubling, at most six hours) and one never swept goes first, so notices that
  fail every time cannot keep newer ones waiting. Never for a review older than
  30 days. The email quotes the sentence the apps show, written from the rating
  and the highlights in the recipient's language (`reviewSentence` in
  `notifications/i18n/notification-copy.ts`, kept equal to the mobile and web
  wording by `notification-copy.spec.ts`). An older review with a stored comment
  and no highlight is quoted by that comment, as the apps do, but as an excerpt
  (whitespace collapsed, cut at 140 characters) where the apps show it whole.
- **Removed**: `PATCH /reviews/:id` (reviews are not edited) and
  `POST /reviews/:id/response` (no merchant replies). Stored `comment`, `title`,
  `responses` and `sentimentAnalysis` on older reviews are kept and still read;
  nothing writes them.
- **Points**: every reviewed order earns `REVIEW_POINTS` (10) once, text or not
  (`GamificationService.awardReviewPoints`). Reviews written before were
  credited by migration `20261024-01-review-points-backfill`.

### Bought first, paid with the review, moderators (2026-10-25)

Owner decisions, recorded in `.claude/work/review-followups-2026-10.md`.

- **No review without a purchase**: every review names a fulfilled order
  (`REVIEWABLE_ORDER_STATUSES`) of the reviewed establishment, whatever its
  `type`; without one, 400 `REVIEW_ORDER_REQUIRED`. One live review per order,
  by anyone (409 `REVIEW_ALREADY_EXISTS`; a deleted review frees the order),
  enforced by MongoDB too: the partial unique index
  `ONE_LIVE_REVIEW_PER_ORDER_INDEX`, built after migration 20261025-02 removed
  later duplicates (the first written stays). Every new review is
  `isVerifiedPurchase: true`. Migration 20261026-01 deleted every stored review
  without an order (owner, 2026-10-26), stored every `orderId` as an ObjectId
  and every live `isDeleted` as `false`, so the index reaches every live review.
  Nothing after the commit turns a saved review into an error: a failed
  `review.created` event is logged, and the read that returns the review with
  its reviewer and shop is tried twice, then the review is answered as written
  (`reviewerId` and `establishmentId` null), each failure logged with the
  request's correlation id. Restoring an account's reviews keeps deleted (and
  logs) one whose order already has a live review; the rest come back.
- **Points in the review's transaction**: the review, the order's `isRated` and
  the points (account opened if missing, `REVIEW_SUBMITTED` row, ledger) commit
  together or not at all; a failed points write answers 500 `REVIEW_FAILED` with
  nothing written. Leaderboard cache and rank notices run after the commit.
  Moderation never takes the points back.
- **Moderators** reach the moderation queue: `GET /reviews/moderation/pending`,
  `GET /reviews/moderation/flagged`, `PATCH /reviews/:id/moderate` and
  `POST /reviews/bulk/moderate`. `DELETE /reviews/:id` stays admin (or author).
- **`GET /reviews/analytics`** keys `ratingDistribution` by whole star,
  `'1'..'5'`, like the public summary (it sent `rating_<stars>` before).
- **Trending**: `GET /reviews/trending/keywords` returns `[{ keyword, count }]`,
  keyword a highlight key, most picked first.
- **Errors**: `POST /reviews` answers the error it hit (409
  `REVIEW_ALREADY_EXISTS`, 403 `REVIEW_ORDER_NOT_YOURS`, ...) instead of a
  blanket 500.

**Module Path:** `src/reviews/`

**Stack:** NestJS 11 | MongoDB (Mongoose)

---

## Architecture

### Module Structure

```
reviews/
├── __tests__/                      # Integration specs (real MongoDB)
├── dto/
│   └── create-review.dto.ts        # Request DTOs (create, query, moderation, report)
├── listeners/
│   └── admin-user-events.listener.ts
├── schemas/
│   └── review.schema.ts            # Mongoose schema with indexes
├── utils/
│   ├── establishment-review-stats.ts
│   └── review-highlights.ts        # The closed set of highlight tags
├── review-owner-notifier.service.ts # Emails the merchant once a review is public
├── reviews.controller.ts           # REST API endpoints
├── reviews.service.ts              # Core business logic
├── reviews.module.ts               # Module configuration
└── reviews.md                      # This documentation
```

### External Dependencies

The module integrates with:

- `EstablishmentsModule` - Merchant/restaurant management
- `OrdersModule` - Order verification for reviews
- `OffersModule` - Offer-specific reviews
- `UsersModule` - Reviewer profiles and permissions
- `NotificationsModule` - The merchant's new-review email
- `LoyaltyModule` - Gamification points for reviews
- `CommonModule` - Shared services (logging, validation, storage)

### Background Processing

The module registers no Bull queue. The `review-processing` and
`review-moderation` queues, and their processors, were removed with the word
filter on 2026-10-24. The `review-analytics` queue, its processor and
`ReviewAnalyticsService` followed the same day: their three crons computed
establishment insights, benchmarks and industry reports that only reached the
log.

---

## Data Models

### Review Schema

**Collection:** `reviews`

#### Core Fields

| Field             | Type     | Required | Description                                                    |
| ----------------- | -------- | -------- | -------------------------------------------------------------- |
| `_id`             | ObjectId | Yes      | Unique review identifier                                       |
| `reviewerId`      | ObjectId | Yes      | Reference to User (reviewer)                                   |
| `establishmentId` | ObjectId | Yes      | Reference to Establishment                                     |
| `orderId`         | ObjectId | No       | The order reviewed; on every review since 2026-10-25           |
| `offerId`         | ObjectId | No       | Reference to Offer                                             |
| `type`            | Enum     | Yes      | `ORDER`, `ESTABLISHMENT`, `OFFER`                              |
| `overallRating`   | Number   | Yes      | 1-5 star rating                                                |
| `comment`         | String   | No       | Legacy free text; new reviews store none                       |
| `title`           | String   | No       | Legacy; never written by new reviews                           |
| `images`          | Array    | No       | Legacy; never written by new reviews                           |
| `status`          | Enum     | Yes      | `PENDING`, `APPROVED`, `REJECTED`, `FLAGGED`, `SPAM`, `HIDDEN` |

#### Detailed Ratings (Optional)

Each rated 1-5:

- `foodQuality` - Quality of food items
- `serviceQuality` - Service experience
- `valueForMoney` - Price vs. value perception
- `packaging` - Packaging quality and presentation
- `pickupExperience` - Pickup process smoothness
- `sustainability` - Environmental impact perception

#### Metrics

```typescript
metrics: {
  helpfulCount: number; // Users who found it helpful
  notHelpfulCount: number; // Users who found it not helpful
  reportCount: number; // Times reported
  viewCount: number; // View impressions
  shareCount: number; // Social shares
}
```

#### Sentiment Analysis (legacy, no longer written)

```typescript
sentimentAnalysis: {
  sentiment: 'positive' | 'negative' | 'neutral' | 'mixed';
  confidence: number;           // 0-1 confidence score
  positiveScore: number;        // 0-1 positivity score
  negativeScore: number;        // 0-1 negativity score
  neutralScore: number;         // 0-1 neutrality score
  keywords: string[];           // Extracted keywords
  language: string;             // Detected language (e.g., 'en')
}
```

#### Moderation Info

```typescript
moderationInfo: {
  isModerated: boolean;
  moderatedBy?: ObjectId;             // Admin who moderated
  moderatedAt?: Date;
  moderationReason?: string;
  autoModerationFlags?: string[];     // Auto-detected issues
  manualModerationRequired?: boolean;
}
```

#### Responses (legacy, no longer written: merchants do not reply)

```typescript
responses: [{
  responseText: string;           // Max 1000 chars
  respondedBy: ObjectId;          // User who responded
  respondedAt: Date;
  isOwnerResponse: boolean;       // True if establishment owner
  lastEditedAt?: Date;
}]
```

#### Metadata

Extensive metadata tracking for analytics and fraud detection (see
`IReviewMetadata` interface in schema):

- Processing info (IP, user agent, device fingerprint)
- Analytics (read time, scroll depth, UTM parameters)
- Review context (order value, account age)
- Quality scores
- Technical metadata

### Database Indexes

Optimized for common query patterns:

```typescript
// Primary indexes
{ establishmentId: 1, status: 1, createdAt: -1 }
{ reviewerId: 1, createdAt: -1 }
{ orderId: 1 } // sparse
{ offerId: 1 } // sparse
{ overallRating: 1, status: 1 }
{ status: 1, 'moderationInfo.manualModerationRequired': 1 }

// Text search index
{ comment: 'text', title: 'text', 'sentimentAnalysis.keywords': 'text' }

// Composite indexes
{ establishmentId: 1, type: 1, status: 1, overallRating: 1, createdAt: -1 }
```

---

## API Endpoints

Base path: `/api/v1/reviews`

### Public Endpoints

#### GET `/reviews`

Get all reviews with filtering and pagination.

**Query Parameters:**

- `page` (number, default: 1) - Page number
- `limit` (number, default: 10, max: 100) - Items per page
- `status` (ReviewStatus) - Filter by status
- `minRating`, `maxRating` (1-5) - Rating range
- `type` (ReviewType) - Filter by type
- `sentiment` (SentimentType) - Filter by sentiment
- `search` (string) - Full-text search
- `sortBy` (string) - `createdAt`, `overallRating`, `helpfulCount`,
  `engagementScore`
- `sortOrder` (`asc`|`desc`, default: `desc`)
- `establishmentId`, `reviewerId` (ObjectId) - Entity filters
- `verifiedPurchaseOnly`, `recommendedOnly` (boolean) - Feature filters
- `fromDate`, `toDate` (ISO string) - Date range
- `tags` (string, comma-separated) - Tag filters

**Response:**

```json
{
  "status": 200,
  "message": "Reviews retrieved successfully",
  "data": [...],
  "meta": {
    "page": 1,
    "limit": 10,
    "total": 100,
    "totalPages": 10,
    "hasNextPage": true,
    "hasPrevPage": false
  },
  "timestamp": "2026-10-24T10:00:00.000Z"
}
```

The review lists (`GET /reviews`, `GET /reviews/establishment/:id`,
`GET /reviews/merchant/reviews`) send this envelope and nothing else. They no
longer compute an `analytics` block (average, count, star bars): the global
`TransformInterceptor` dropped it, so no client ever received it, and it cost an
aggregation on every request. The figures come from `GET /reviews/analytics` and
`GET /reviews/establishment/:id/summary`. Pinned by
`__tests__/review-analytics-scope.integration.spec.ts`.

#### GET `/reviews/:id`

Get specific review by ID. Increments view count.

**Auth:** JWT required (access controlled based on review status)

#### GET `/reviews/establishment/:establishmentId`

Get all approved reviews for an establishment.

**Auth:** Public

#### GET `/reviews/establishment/:establishmentId/summary`

Get aggregated review statistics for an establishment.

**Response includes:**

- Total reviews and average rating
- Rating breakdown (1-5 stars)
- Average detailed ratings
- Average helpfulness score

No response rate: merchants cannot reply (owner, 2026-10-24).

---

### Consumer Endpoints

**Auth:** JWT + `CONSUMER` role required

#### POST `/reviews`

Create a new review.

**Body:** `CreateReviewDto`, JSON: stars and highlights (see the 2026-10-24
section at the top).

**Validations:**

- Cannot review own establishment
- One live review per order, whoever wrote it (409 `REVIEW_ALREADY_EXISTS`)
- Order must be the caller's and completed (`PICKED_UP` or `COMPLETED`)
- Offer must belong to establishment

**Gamification:** every order-based review earns `REVIEW_POINTS` once.

#### GET `/reviews/my-reviews`

Get current user's reviews with pagination.

**Query:** `page`, `limit`, `status`

`PATCH /reviews/:id` was removed on 2026-10-24: reviews are not edited.

#### DELETE `/reviews/:id`

Soft-delete own review.

**Body:** `reason` (optional string)

---

### Merchant Endpoints

**Auth:** JWT + `MERCHANT` role required

#### GET `/reviews/merchant/reviews`

Get all reviews for merchant's establishments.

**Query:** Standard `ReviewQueryDto` parameters

`POST /reviews/:id/response` was removed on 2026-10-24: merchants do not reply
to reviews.

#### GET `/reviews/analytics`

Get comprehensive analytics for merchant's establishments.

**Query:** `ReviewAnalyticsDto`

- `startDate`, `endDate` (ISO strings)
- `groupBy` (`day`|`week`|`month`|`year`)
- `establishmentId` (optional, auto-selected if only one)

**Returns:**

- Total reviews and average rating
- Rating distribution (keyed by whole star, `'1'..'5'`)
- Review trends over time
- Engagement metrics

---

### Admin Endpoints

**Auth:** JWT + `ADMIN` role; `MODERATOR` too on the two moderation lists,
`PATCH /reviews/:id/moderate` and `POST /reviews/bulk/moderate`

#### GET `/reviews/moderation/pending`

Get reviews awaiting moderation.

**Query:** `page`, `limit` (sorted oldest first)

#### GET `/reviews/moderation/flagged`

Get flagged reviews requiring attention.

**Query:** `page`, `limit`

#### PATCH `/reviews/:id/moderate`

Moderate a review (approve/reject/flag/spam/hide).

**Body:** `ReviewModerationDto`

- `status` (ReviewStatus)
- `moderationReason` (optional string)

**Side effects:**

- Updates establishment stats if status changes
- Emits `review.moderated` event

#### POST `/reviews/bulk/moderate`

Bulk moderate multiple reviews.

**Body:** `BulkReviewModerationDto`

- `reviewIds` (1-100 ObjectIds)
- `action` (`approve`|`reject`|`flag`|`spam`)
- `reason` (optional string)

**Returns:** Count of processed and failed reviews

#### GET `/reviews/user/:userId/stats`

Get user review statistics (admin monitoring).

**Returns:**

- Total reviews, average rating
- Verification rate
- Status breakdown
- Monthly activity

---

### Interaction Endpoints

**Auth:** JWT + `CONSUMER` or `MERCHANT` role

#### POST `/reviews/:id/interact`

Mark review as helpful or not helpful.

**Body:** `ReviewInteractionDto`

- `interactionType` (`helpful`|`not_helpful`)

**Behavior:** Removes previous interaction before adding new one

**Rate limit:** Applied via `RateLimitGuard`

#### POST `/reviews/:id/report`

Report a review for violations.

**Body:** `ReviewReportDto`

- `reason` (enum: `spam`, `inappropriate`, `fake`, `offensive`, `irrelevant`,
  `other`)
- `additionalDetails` (optional, max 500 chars)

**Auto-flagging:** Review auto-flagged after 3 reports

**Rate limit:** Applied via `RateLimitGuard`

#### POST `/reviews/:id/share`

Increment share count when review is shared. Only the count is kept
(`metrics.shareCount`); any request body is ignored. The per-share list
(`metadata.shares`) that older versions appended, with an unchecked platform
string and no cap, is gone, and migration
`20261025-01-unset-review-metadata-shares` removes the stored lists.

---

### Analytics Endpoints

**Auth:** JWT + `ADMIN` or `MERCHANT` role

#### GET `/reviews/trending/keywords`

Get trending keywords from reviews.

**Query:**

- `establishmentId` (optional)
- `days` (default: 30)

**Returns:** `[{ keyword, count }]`: how often each highlight (`food`, `value`,
...) was picked on public reviews, most picked first.

---

## Services

### ReviewsService

**File:** `reviews.service.ts`

Core business logic for review CRUD operations.

#### Key Methods

##### `create(createReviewDto, reviewerId)`

Creates a new review: stars and highlights, validated, approved at once.

**Transaction steps:**

1. Validate reviewer, establishment, order, offer
2. Check for duplicates
3. Derive `detailedRatings` and `isRecommended`; status `approved`
4. (no text, so no analysis or word filter)
5. Save review
6. Update establishment stats
7. Mark order as rated
8. Emit `review.created` event
9. Award gamification points (non-blocking)

**Returns:** Populated `ReviewDocument`

##### `findAll(queryDto)`

Retrieves reviews with filtering and pagination.

Uses MongoDB aggregation for efficient queries.

**Returns:** `{ reviews, total }`

##### `findOne(id, userId?, userRole?)`

Gets single review with access control.

**Access rules:**

- Approved reviews: Public
- Pending/flagged reviews: Reviewer + establishment owner + admin
- Increments view count

##### `handleInteraction(reviewId, interactionDto, userId)`

Records helpful/not helpful votes.

**Behavior:** Replaces previous vote from same user

##### `reportReview(reviewId, reportDto, userId)`

Records review report and auto-flags after threshold.

**Auto-flagging:** 3+ reports → status changes to `FLAGGED`

##### `moderateReview(reviewId, moderationDto, moderatorId)`

Moderates review (admin only).

**Side effects:**

- Updates establishment stats if status changes
- Emits `review.moderated` event

##### `remove(id, userId, userRole, reason?)`

Soft-deletes review.

**Fields updated:**

- `isDeleted: true`
- `deletedAt`, `deletedBy`, `deletionReason`

##### `getMerchantReviews(establishmentIds, queryDto)`

Retrieves reviews for multiple establishments (merchant dashboard). The
controller passes the caller's scope (`resolveAnalyticsScope`): every
establishment a merchant owns, or the one a location manager is assigned to.

##### `getEstablishmentReviewSummary(establishmentId)`

Generates aggregated statistics for establishment.

##### `getUserReviewStats(userId)`

Generates user review statistics (admin tool).

##### `getTrendingKeywords(establishmentId?, days?)`

Counts the highlights picked on public reviews: `[{ keyword, count }]`.

##### `incrementShareCount(reviewId, viewer)`

Counts a share (`metrics.shareCount`), for a review the caller may see.

#### Private Methods

##### `updateEstablishmentStats(establishmentId, session?)`

Recalculates establishment average rating and total reviews.

Only counts `APPROVED` reviews.

##### `incrementViewCount(reviewId)`

Non-blocking view counter increment.

##### `buildReviewAggregationPipeline(filters, skip, limit)`

Constructs MongoDB aggregation pipeline for complex queries.

#### Cron Jobs

##### `@Cron(EVERY_DAY_AT_2AM) cleanupDeletedReviews()`

Permanently deletes soft-deleted reviews older than 30 days.

##### `@Cron(EVERY_DAY_AT_3AM) recalculateEstablishmentRatings()`

Batch recalculates ratings for all active establishments.

##### `@Cron(EVERY_HOUR) processManualModerationQueue()`

Checks for reviews requiring manual moderation and emits alert event.

---

## Configuration

### Module Configuration (reviews.module.ts)

No config provider and no AI or moderation provider: a review carries no text to
analyse (2026-10-24). Limits live in the DTOs and in
`utils/review-highlights.ts`.

---

## Security

### Authentication & Authorization

All endpoints protected by JWT authentication except:

- `GET /reviews` (public)
- `GET /reviews/establishment/:id` (public)
- `GET /reviews/establishment/:id/summary` (public)

### Role-Based Access Control

| Endpoint          | Consumer | Merchant | Admin   |
| ----------------- | -------- | -------- | ------- |
| Create review     | ✓        | ✗        | ✗       |
| Delete own review | ✓        | ✗        | ✓ (all) |
| Moderate review   | ✗        | ✗        | ✓       |
| View analytics    | ✗        | ✓ (own)  | ✓ (all) |

### Input Sanitization

- `GlobalSanitizationMiddleware` strips markup from request bodies
- `class-validator` DTOs check the body and the query
- Query values are strings or lists of strings, never objects (the `simple`
  query parser, `applyExpressSettings`), so none carries a MongoDB operator

### Rate Limiting

Applied to:

- `POST /reviews` - Create review
- `POST /reviews/:id/interact` - Helpful votes
- `POST /reviews/:id/report` - Report review

Via `RateLimitGuard` from `common` module.

### Content Security

- No free text, image or title is accepted, so there is nothing to scan
- Three reports flag a review for a moderator (`FLAGGED`)

---

## Testing

### Unit Tests

Test file pattern: `*.spec.ts` alongside source files.

**Coverage areas:**

- Service methods (validation, business logic)
- DTO transformations and validation
- Schema pre/post hooks
- Virtual fields

**Example:**

```bash
pnpm test reviews.service.spec.ts
```

### Integration Tests

Test controller endpoints with mocked dependencies.

**Example:**

```bash
pnpm test reviews.controller.spec.ts
```

### E2E Tests

End-to-end testing of review workflows.

**Test scenarios:**

1. Consumer reviews a picked-up order: stars and highlights, approved at once
2. The merchant is emailed once, in their language
3. User marks review as helpful
4. Three reports flag it; admin moderates it
5. Establishment stats update

**Run tests:**

```bash
pnpm test:db
```

### Manual Testing via Swagger

Swagger UI: `http://localhost:3000/api/v1/api-docs`

Navigate to "Reviews" tag to test endpoints interactively.

---

## Events

The module emits events for real-time features:

| Event                         | Payload                                                        | Listeners               |
| ----------------------------- | -------------------------------------------------------------- | ----------------------- |
| `review.created`              | `{ review, reviewerId, establishmentId }`                      | Owner email             |
| `review.interaction`          | `{ reviewId, userId, interactionType }`                        | Analytics               |
| `review.reported`             | `{ reviewId, reporterId, reason, reportCount }`                | Moderation queue        |
| `review.moderated`            | `{ reviewId, moderatorId, previousStatus, newStatus, reason }` | Owner email (if public) |
| `review.deleted`              | `{ reviewId, deletedBy, reason }`                              | Analytics               |
| `reviews.moderation_required` | `{ count, reviews[] }`                                         | Admin alerts            |

**Usage:**

```typescript
this.eventEmitter.emit('review.created', payload);
```

---

## Monitoring

### Metrics

Track these KPIs:

- Review creation rate (per day/week)
- Average rating by establishment
- Moderation queue size
- Engagement metrics (helpful votes, shares)

### Logging

All operations logged via `AppLoggerService` with:

- Correlation IDs for tracing
- Error stack traces
- Performance timing

### Health Checks

Reviews module health checked indirectly via:

- MongoDB connection health

---

## Known Issues

None recorded. Open items live in `.claude/work/structured-reviews.md`.

---

## Future Enhancements

### Performance Optimizations

1. **Caching Strategy**
   - Redis cache for establishment review summaries (TTL: 1 hour)
   - Cache trending keywords (TTL: 6 hours)

2. **Query Optimization**
   - Add covering indexes for common queries
   - Implement read replicas for analytics queries
   - Use MongoDB views for frequently accessed aggregations

3. **Scalability**
   - Implement sharding on `establishmentId` for large deployments

---

## API Response Examples

### Create Review

**Request:**

```http
POST /api/v1/reviews
Content-Type: application/json
Authorization: Bearer <token>

{
  "establishmentId": "507f1f77bcf86cd799439011",
  "orderId": "507f1f77bcf86cd799439012",
  "overallRating": 5,
  "tags": ["food", "value", "staff"]
}
```

**Response:**

```json
{
  "success": true,
  "message": "Review created successfully",
  "data": {
    "_id": "507f1f77bcf86cd799439099",
    "reviewerId": {
      "_id": "507f1f77bcf86cd799439001",
      "firstName": "John",
      "lastName": "Doe",
      "avatar": "https://..."
    },
    "establishmentId": {
      "_id": "507f1f77bcf86cd799439011",
      "name": "Green Grocer",
      "type": "grocery_store",
      "averageRating": 4.5,
      "totalReviews": 123
    },
    "overallRating": 5,
    "tags": ["food", "value", "staff"],
    "detailedRatings": {
      "foodQuality": 5,
      "valueForMoney": 5,
      "serviceQuality": 5
    },
    "isRecommended": true,
    "status": "approved",
    "isVerifiedPurchase": true,
    "metrics": {
      "helpfulCount": 0,
      "notHelpfulCount": 0,
      "reportCount": 0,
      "viewCount": 0,
      "shareCount": 0
    },
    "createdAt": "2024-08-30T10:00:00.000Z",
    "updatedAt": "2024-08-30T10:00:00.000Z"
  }
}
```

### Get Analytics

**Request:**

```http
GET /api/v1/reviews/analytics?establishmentId=507f1f77bcf86cd799439011&groupBy=week
Authorization: Bearer <merchant_token>
```

**Response:**

```json
{
  "success": true,
  "message": "Analytics retrieved successfully",
  "data": {
    "totalReviews": 145,
    "averageRating": 4.3,
    "ratingDistribution": {
      "1": 2,
      "2": 5,
      "3": 18,
      "4": 45,
      "5": 75
    },
    "reviewTrends": [
      {
        "date": "2024-W34",
        "count": 12,
        "averageRating": 4.5
      },
      {
        "date": "2024-W35",
        "count": 15,
        "averageRating": 4.2
      }
    ],
    "engagementMetrics": {
      "totalViews": 2450,
      "totalHelpfulVotes": 234,
      "totalShares": 45,
      "averageEngagementScore": 18.5
    }
  }
}
```

---

## Troubleshooting

### Common Issues

#### Issue: Reviews not appearing after creation

**Cause:** A new review is approved at once, so this means a moderator set it to
another status, or three reports flagged it **Solution:** Check `moderationInfo`
and the reports; an admin can approve it again.

#### Issue: Establishment stats not updating

**Cause:** MongoDB transaction failed or cron job not running **Solution:**

1. Check logs for transaction errors
2. Manually trigger: `pnpm backend seed:verify-reviews`
3. Verify cron job: `recalculateEstablishmentRatings()`

#### Issue: High memory usage from analytics

**Cause:** Large aggregation pipelines without limits **Solution:**

1. Add pagination to analytics queries
2. Implement result caching with Redis
3. Consider pre-computing daily summaries

---

## Support

For questions or issues:

1. Check this documentation
2. Review code comments in source files
3. Check related module docs (orders, establishments, users)
4. Consult main backend `CLAUDE.md`
5. Review NestJS official documentation
6. Check project issue tracker

---

## Changelog

### Current Version

- Structured reviews: stars plus highlight chips, no free text (2026-10-24)
- No merchant replies, no edits, no automatic moderation (2026-10-24)
- The merchant is emailed once when a review is public, in their language
- Review points for every reviewed order, past reviews credited by migration
- Soft delete, reports, moderator and bulk moderation
- Analytics and trending highlights scoped to the merchant's establishments
- Advanced filtering and pagination

### Not built (owner decision pending, 2026-12-07)

- Review syndication
- Review request automation (today only a websocket toast,
  `websocket/gateways/order.gateway.ts`)

Settled: verified-purchase badges are shown (`isVerifiedPurchase`, web merchant
reviews page); translation is not needed, reviews have had no free text since
2026-10-24.

---

**Last Updated:** 2026-01-15 **Maintained by:** Backend Team **Module Status:**
Production-ready
