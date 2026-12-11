import { DonationGoalCategory } from '@foodwaste/shared';
import type { mongo } from 'mongoose';

import { GOAL_SEQUENCE, getGoalIndex } from '../../donations/constants/goal-sequence.constant';
import {
  DEFAULT_CATEGORY_PRICES,
  DONATION_CONSTANTS,
} from '../../donations/interfaces/donation.interface';
import { DonationPoolStatus } from '../../donations/schemas/donation-pool.schema';
import { goalTarget, openingRound, toMillimes } from '../../donations/utils/goal-pools.util';
import { liveIndexes } from '../migration-runner';

import type { Migration } from './migration';

const POOLS = 'donationpools';
const SNAPSHOTS = 'donationpoolsnapshots';
/** The index of the single-pool era: one ACTIVE pool in all. */
export const SINGLE_ACTIVE_POOL_INDEX = 'uniq_single_active_pool';
const DEFAULT_CAUSE = 'Community Food Relief';

interface PoolRow {
  _id: mongo.ObjectId;
  activeGoalCategory?: DonationGoalCategory;
  season?: number | null;
  status?: string;
  isArchived?: boolean;
  currentAmount?: number;
  cause?: string;
}

interface SnapshotRow {
  _id: mongo.ObjectId;
  category: DonationGoalCategory;
  itemPrice?: number | null;
  targetCount?: number | null;
}

const ACTIVE = { status: DonationPoolStatus.ACTIVE, isArchived: false };

/**
 * The five goals open together (owner, 2026-12-11: every gift goes to the goal
 * its customer chooses). Until now one pool was ACTIVE and the goals were
 * funded one after another; from here each goal has its own ACTIVE pool.
 *
 * 1. Drops `uniq_single_active_pool`, which would refuse a second ACTIVE pool.
 *    The release step then builds `uniq_active_pool_per_goal` (one per goal),
 *    after this migration, as for every new schema index.
 * 2. Creates every missing category snapshot at its default price: each
 *    credit `$inc`s its goal's snapshot without an upsert.
 * 3. Opens each goal with no ACTIVE pool, empty, at the round after its
 *    newest stored pool (round 1 for a goal that never had one), its target
 *    the price x count of its snapshot. A goal whose stored price gives no
 *    positive target is left closed and logged, as the app's opener refuses it.
 * 4. Sets each goal's snapshot total to its ACTIVE pool's amount: a snapshot
 *    now follows its goal's current round.
 *
 * Existing UserDonations are not touched: a gift with no `allocation` was
 * allocated before the choice existed.
 *
 * Idempotent: a goal opened by an earlier run is ACTIVE, so it is not opened
 * again (the open is an upsert on "this goal's ACTIVE pool"), the index is
 * dropped only while it exists, and the totals are set, never added.
 *
 * Expand/contract: the version still serving during the deploy credits "the
 * ACTIVE pool" with a `findOneAndUpdate`, which now matches one of five; the
 * money lands in an open goal either way, and the new version reads it there.
 */
export const donationGoalsOpenTogether: Migration = {
  id: '20261211-01-donation-goals-open-together',
  description:
    'Drop uniq_single_active_pool, open an ACTIVE donation pool for every goal, align the category snapshots',
  async up({ db, log }) {
    const pools = db.collection<PoolRow>(POOLS);
    const snapshots = db.collection<SnapshotRow>(SNAPSHOTS);

    const indexes = await liveIndexes(db, POOLS);
    if (indexes.some(index => index.name === SINGLE_ACTIVE_POOL_INDEX)) {
      await pools.dropIndex(SINGLE_ACTIVE_POOL_INDEX);
      log(`${POOLS}: ${SINGLE_ACTIVE_POOL_INDEX} dropped`);
    }

    await snapshots.bulkWrite(
      GOAL_SEQUENCE.map(category => {
        const defaults = DEFAULT_CATEGORY_PRICES[category];
        return {
          updateOne: {
            filter: { category },
            update: {
              $setOnInsert: {
                category,
                totalAmount: 0,
                totalItems: 0,
                percent: 0,
                itemPrice: defaults.itemPrice,
                targetCount: defaults.targetCount,
                targetAmount: defaults.itemPrice * defaults.targetCount,
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            },
            upsert: true,
          },
        };
      }),
      { ordered: true },
    );

    const newestAny = await pools.find({}).sort({ season: -1, _id: -1 }).limit(1).next();
    const cause = newestAny?.cause ?? DEFAULT_CAUSE;
    const opened: string[] = [];
    const refused: string[] = [];

    for (const category of GOAL_SEQUENCE) {
      const active = await pools.findOne({ ...ACTIVE, activeGoalCategory: category });
      if (active) {
        continue;
      }
      const snapshot = await snapshots.findOne({ category });
      const targetAmount = goalTarget(category, snapshot);
      if (targetAmount === null) {
        refused.push(category);
        continue;
      }
      const newest = await pools
        .find({ activeGoalCategory: category })
        .sort({ season: -1, _id: -1 })
        .limit(1)
        .next();
      const now = new Date();
      const result = await pools.updateOne(
        { ...ACTIVE, activeGoalCategory: category },
        {
          $setOnInsert: {
            activeGoalCategory: category,
            status: DonationPoolStatus.ACTIVE,
            isArchived: false,
            season: openingRound(newest),
            goalIndex: getGoalIndex(category),
            completedGoals: [],
            currentAmount: 0,
            targetAmount,
            mealCount: 0,
            contributorCount: 0,
            totalDistributed: 0,
            cause,
            startDate: now,
            distributionHistory: [],
            createdAt: now,
            updatedAt: now,
          },
        },
        { upsert: true },
      );
      if (result.upsertedCount === 1) {
        opened.push(category);
      }
    }

    const active = await pools
      .find(ACTIVE)
      .project<PoolRow>({ activeGoalCategory: 1, currentAmount: 1 })
      .toArray();
    let aligned = 0;
    for (const pool of active) {
      if (!pool.activeGoalCategory) {
        continue;
      }
      const total = toMillimes(pool.currentAmount ?? 0);
      const result = await snapshots.updateOne(
        { category: pool.activeGoalCategory },
        {
          $set: {
            totalAmount: total,
            totalItems: Math.floor(total / DONATION_CONSTANTS.MEAL_COST_ESTIMATE_TND),
          },
        },
      );
      aligned += result.modifiedCount;
    }

    log(
      `${POOLS}: opened ${opened.length > 0 ? opened.join(', ') : 'none'}; ` +
        `left closed (no usable price) ${refused.length > 0 ? refused.join(', ') : 'none'}; ` +
        `${SNAPSHOTS}: ${aligned} total(s) aligned to their goal's ACTIVE pool`,
    );
  },
};
