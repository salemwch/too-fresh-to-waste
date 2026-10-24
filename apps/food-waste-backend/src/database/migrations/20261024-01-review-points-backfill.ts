import { CycleStatus, PointReasonCode, UserStatus } from '@foodwaste/shared';
import type { mongo } from 'mongoose';

import { LOYALTY_REVIEWED_ORDER_IDS_MAX } from '../../common/constants/document-limits.constant';
import { LOYALTY_TIERS } from '../../loyalty/constants/loyalty-tiers';
import { REVIEW_POINTS } from '../../loyalty/constants/review-points';
import { LEGACY_REVIEW_REASON, sameKindAs } from '../../loyalty/utils/order-points-row.util';

import type { Migration } from './migration';

interface ReviewRow {
  _id: mongo.ObjectId;
  reviewerId: mongo.ObjectId;
  orderId: mongo.ObjectId;
  createdAt?: Date;
}

interface SeasonRow {
  status: string;
  cycleStartDate: Date;
}

/** Reviews read per batch; the users behind a batch are read in one query. */
const BATCH_SIZE = 200;

/**
 * Reviews moderation turned down. Never credited: no live path would pay
 * them. APPROVED, PENDING and FLAGGED are: a moderator may still approve the
 * last two, as a review is public on creation since structured reviews.
 */
const REFUSED_BY_MODERATION: readonly string[] = ['rejected', 'spam', 'hidden'];

/** A closed account is never credited: the person asked to leave. */
const CLOSED_ACCOUNT = new Set<string>([UserStatus.DELETED, UserStatus.ANONYMIZED]);

/**
 * A season still being played. Its ranking (`totalPoints`) is still moving,
 * so a review written in it counts toward it, as it would have live. Once a
 * season is COMPLETED, EXPIRED or ARCHIVED its prizes were decided on the
 * ranking as it stood; DRAFT never started.
 */
const SEASON_IN_PLAY = new Set<string>([
  CycleStatus.ACTIVE,
  CycleStatus.BALLOT_OPEN,
  CycleStatus.TALLYING,
]);

const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;

/** `{ $ifNull: [path, fallback] }`, the shape every read below needs. */
const orDefault = (path: string, fallback: unknown): Record<string, unknown> => ({
  $ifNull: [path, fallback],
});

/**
 * The tier `totalPoints` reaches, as an aggregation expression over the same
 * table `LoyaltyService` uses, highest threshold first.
 */
function tierExpression(totalPoints: unknown): Record<string, unknown> {
  const highestFirst = [...LOYALTY_TIERS].sort((a, b) => b.minPoints - a.minPoints);
  return {
    $switch: {
      branches: highestFirst.map(tier => ({
        case: { $gte: [totalPoints, tier.minPoints] },
        then: tier.name,
      })),
      default: LOYALTY_TIERS[0].name,
    },
  };
}

/**
 * One review's points, as one atomic pipeline update on the reviewer's
 * loyalty account. Matches only when the account holds no review row for the
 * order (`sameKindAs`, the guard `LoyaltyService.addPoints` uses), so a review
 * the live path already paid, or a second run, credits nothing.
 *
 * - Balance (`availablePoints`) and `lifetimePointsEarned`: always.
 * - `totalPoints`, the leaderboard score the seasons rank on and the tiers
 *   follow: only for a review written in the season still in play.
 * - `currentTier`: recomputed from the resulting `totalPoints`, as the live
 *   path does on every credit.
 * - `reviewTracking.reviewedOrderIds`: the order is appended unless already
 *   there, capped as the live claim caps it.
 * - `reviewTracking.totalReviewsCount` / `totalReviewPoints`: set from the
 *   review rows of the ledger once this row is in, not incremented. Whether
 *   the live claim already counted an order cannot be read from
 *   `reviewedOrderIds`: it keeps the last LOYALTY_REVIEWED_ORDER_IDS_MAX
 *   orders, so an older one claimed (counted, its points row dropped by the
 *   bug) and then sliced out looks unclaimed and would be counted twice.
 *   `pointsHistory` is never capped, and after this credit holds one review
 *   row per paid review, which is what the counters count from now on (the
 *   live claim and its row move together). A count a claim made for a review
 *   this never pays (deleted, refused by moderation) is not carried on.
 */
function creditUpdate(orderId: mongo.ObjectId, countsTowardSeason: boolean, now: Date) {
  const totalPointsAfter = countsTowardSeason
    ? { $add: [orDefault('$totalPoints', 0), REVIEW_POINTS] }
    : orDefault('$totalPoints', 0);
  const reviewedOrderIds = orDefault('$reviewTracking.reviewedOrderIds', []);
  const alreadyRecorded = { $in: [orderId, reviewedOrderIds] };
  const reviewRows = {
    $filter: {
      input: '$pointsHistory',
      as: 'row',
      cond: {
        $or: [
          { $eq: ['$$row.reasonCode', PointReasonCode.REVIEW_SUBMITTED] },
          {
            $and: [
              { $eq: [{ $ifNull: ['$$row.reasonCode', null] }, null] },
              { $eq: ['$$row.reason', LEGACY_REVIEW_REASON] },
            ],
          },
        ],
      },
    },
  };
  const row = {
    amount: REVIEW_POINTS,
    type: 'earned',
    reason: LEGACY_REVIEW_REASON,
    reasonCode: PointReasonCode.REVIEW_SUBMITTED,
    orderId,
    createdAt: now,
    expiresAt: new Date(now.getTime() + ONE_YEAR_MS),
  };
  return [
    {
      $set: {
        availablePoints: { $add: [orDefault('$availablePoints', 0), REVIEW_POINTS] },
        lifetimePointsEarned: { $add: [orDefault('$lifetimePointsEarned', 0), REVIEW_POINTS] },
        totalPoints: totalPointsAfter,
        currentTier: tierExpression(totalPointsAfter),
        pointsHistory: { $concatArrays: [orDefault('$pointsHistory', []), [row]] },
        'reviewTracking.reviewedOrderIds': {
          $cond: [
            alreadyRecorded,
            reviewedOrderIds,
            {
              $slice: [
                { $concatArrays: [reviewedOrderIds, [orderId]] },
                -LOYALTY_REVIEWED_ORDER_IDS_MAX,
              ],
            },
          ],
        },
      },
    },
    // A second stage, so the counters read the ledger with this row in it.
    {
      $set: {
        'reviewTracking.totalReviewsCount': { $size: reviewRows },
        'reviewTracking.totalReviewPoints': {
          $sum: { $map: { input: reviewRows, as: 'row', in: orDefault('$$row.amount', 0) } },
        },
      },
    },
  ];
}

/**
 * Review points were never paid until ab71a9fd: `addPoints` refused the
 * review's row because the order's own points row already carried the order
 * id, and reviews of fewer than six words were refused before that. Every
 * reviewed order now earns `REVIEW_POINTS` once (owner, 2026-10-24); this
 * credits the reviews written before.
 *
 * Who is credited: each live review (not soft-deleted, not rejected, spam or
 * hidden by moderation) with an order and a reviewer, once per order, when
 * the reviewer's account is not closed (DELETED / ANONYMIZED) and has a
 * loyalty account. Reviews with no order
 * earn nothing live either.
 *
 * What moves, and why (owner, 2026-10-24: balances and lifetime points, never
 * closed seasons): see `creditUpdate`. The leaderboard score moves only for
 * reviews written in the season still in play, so no ended season's ranking,
 * on which its prizes were decided, changes. The Redis leaderboard copy is
 * not written here; it is rebuilt from MongoDB when its warm flag expires.
 *
 * Idempotent: the per-order guard makes every rerun, whole or after a failure
 * part way, credit nothing already credited. Batched: reviews stream in
 * batches, and the users of a batch are read in one query. Expand only: the
 * version still serving reads these rows like any review row.
 */
export const reviewPointsBackfill: Migration = {
  id: '20261024-01-review-points-backfill',
  description:
    'Credit the review points never paid: once per reviewed order, balance and lifetime points; the leaderboard score only for reviews in the season in play',
  async up({ db, log }) {
    const now = new Date();
    const reviews = db.collection<ReviewRow>('reviews');
    const users = db.collection<{ _id: mongo.ObjectId; status?: string }>('users');
    const accounts = db.collection('loyaltyaccounts');

    const latestSeason = await db
      .collection<SeasonRow>('votingcycles')
      .find({ status: { $ne: CycleStatus.DRAFT }, cycleStartDate: { $lte: now } })
      .sort({ cycleStartDate: -1 })
      .limit(1)
      .project<SeasonRow>({ status: 1, cycleStartDate: 1 })
      .next();
    const seasonInPlaySince =
      latestSeason && SEASON_IN_PLAY.has(latestSeason.status) ? latestSeason.cycleStartDate : null;

    const counts = { credited: 0, alreadyPaid: 0, closedAccount: 0, noLoyaltyAccount: 0 };
    const paidThisRun = new Set<string>();

    const credit = async (review: ReviewRow, userStatus: string | undefined): Promise<void> => {
      if (userStatus === undefined || CLOSED_ACCOUNT.has(userStatus)) {
        counts.closedAccount += 1;
        return;
      }
      const key = `${review.reviewerId.toHexString()}:${review.orderId.toHexString()}`;
      if (paidThisRun.has(key)) {
        counts.alreadyPaid += 1;
        return;
      }
      const countsTowardSeason =
        seasonInPlaySince !== null &&
        review.createdAt instanceof Date &&
        review.createdAt >= seasonInPlaySince;
      const result = await accounts.updateOne(
        {
          userId: review.reviewerId,
          pointsHistory: {
            $not: {
              $elemMatch: {
                orderId: review.orderId,
                $or: sameKindAs(PointReasonCode.REVIEW_SUBMITTED),
              },
            },
          },
        },
        creditUpdate(review.orderId, countsTowardSeason, now),
      );
      if (result.matchedCount === 1) {
        paidThisRun.add(key);
        counts.credited += 1;
        return;
      }
      const hasAccount = await accounts.countDocuments({ userId: review.reviewerId }, { limit: 1 });
      if (hasAccount === 0) {
        counts.noLoyaltyAccount += 1;
      } else {
        counts.alreadyPaid += 1;
      }
    };

    const processBatch = async (batch: ReviewRow[]): Promise<void> => {
      const reviewerIds = new Map(batch.map(r => [r.reviewerId.toHexString(), r.reviewerId]));
      const statuses = new Map<string, string>();
      const found = users.find(
        { _id: { $in: [...reviewerIds.values()] } },
        { projection: { status: 1 } },
      );
      for await (const user of found) {
        statuses.set(user._id.toHexString(), user.status ?? UserStatus.ACTIVE);
      }
      // One at a time: two reviews in a batch can be the same account's.
      for (const review of batch) {
        await credit(review, statuses.get(review.reviewerId.toHexString()));
      }
    };

    const cursor = reviews
      .find(
        {
          orderId: { $type: 'objectId' },
          reviewerId: { $type: 'objectId' },
          isDeleted: { $ne: true },
          status: { $nin: [...REFUSED_BY_MODERATION] },
        },
        { projection: { reviewerId: 1, orderId: 1, createdAt: 1 } },
      )
      .sort({ _id: 1 })
      .batchSize(BATCH_SIZE);

    let batch: ReviewRow[] = [];
    for await (const review of cursor) {
      batch.push(review);
      if (batch.length === BATCH_SIZE) {
        await processBatch(batch);
        batch = [];
      }
    }
    if (batch.length > 0) {
      await processBatch(batch);
    }

    log(
      `review points: ${counts.credited} order(s) credited, ${counts.alreadyPaid} already paid, ` +
        `${counts.closedAccount} skipped (closed or missing account), ${counts.noLoyaltyAccount} without a loyalty account; ` +
        `season in play since ${seasonInPlaySince?.toISOString() ?? 'none'}`,
    );
  },
};
