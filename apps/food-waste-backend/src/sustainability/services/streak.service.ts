import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import { CronLockName, CronLockTtl } from '../../common/constants/cron-lock.constant';
import { CronLockService } from '../../common/services/cron-lock.service';
import { FilterQuery, Model, Types } from 'mongoose';

import { User, UserDocument } from '../../users/schemas/user.schema';
import type { StreakResponse } from '../dto/sustainability.dto';
import {
  FREEZE_EVERY_N_DAYS,
  MAX_FREEZES,
  previousCalendarDay,
  recordListingOn,
  settleMissedDays,
  type ListingStreakState,
} from '../utils/listing-streak';

const TUNIS_TZ = 'Africa/Tunis';

/** Re-reads allowed when another write moves the streak between read and write. */
const MAX_WRITE_ATTEMPTS = 3;

const STREAK_FIELDS = 'listingStreak longestStreak lastListedDate streakFreezeCount';

type StoredStreak = Partial<ListingStreakState> & { _id: Types.ObjectId };

function streakState(user: StoredStreak): ListingStreakState {
  return {
    listingStreak: user.listingStreak ?? 0,
    longestStreak: user.longestStreak ?? 0,
    lastListedDate: user.lastListedDate ?? null,
    streakFreezeCount: user.streakFreezeCount ?? 0,
  };
}

/**
 * Matches the user only while the streak is still what was read, so a write
 * computed from it never overwrites a newer one.
 */
function unchangedSince(id: Types.ObjectId, read: ListingStreakState): FilterQuery<UserDocument> {
  return {
    _id: id,
    listingStreak: countOrMissing(read.listingStreak),
    // null also matches a user stored before the field existed.
    lastListedDate: read.lastListedDate,
    streakFreezeCount: countOrMissing(read.streakFreezeCount),
  };
}

/** A count read as 0 may be a 0 or a field never written: match both. */
function countOrMissing(count: number): number | { $in: Array<number | null> } {
  return count === 0 ? { $in: [0, null] } : count;
}

@Injectable()
export class StreakService {
  private readonly logger = new Logger(StreakService.name);

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly cronLock: CronLockService,
  ) {}

  private getTodayTunis(): string {
    return new Date().toLocaleDateString('en-CA', { timeZone: TUNIS_TZ });
  }

  private getCurrentHourTunis(): number {
    return parseInt(
      new Date()
        .toLocaleTimeString('en-GB', { timeZone: TUNIS_TZ, hour: '2-digit' })
        .split(':')[0]!,
      10,
    );
  }

  private async readStreak(merchantId: Types.ObjectId): Promise<ListingStreakState | null> {
    const user = await this.userModel
      .findById(merchantId)
      .select(STREAK_FIELDS)
      .lean<StoredStreak>()
      .exec();
    return user ? streakState(user) : null;
  }

  /**
   * Called every time a shop publishes an offer, with the merchant who owns
   * it (whether the merchant or a location manager published). Extends or
   * starts the streak for the calendar day in Africa/Tunis, first spending freezes on any
   * days missed since the last listing, so the result does not depend on the
   * nightly job having run.
   */
  async recordListing(merchantId: string): Promise<void> {
    const id = new Types.ObjectId(merchantId);
    const today = this.getTodayTunis();

    for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt++) {
      const current = await this.readStreak(id);
      if (!current) {
        return;
      }

      const next = recordListingOn(current, today);
      // Already recorded today - idempotent
      if (!next) {
        return;
      }

      const written = await this.userModel
        .updateOne(unchangedSince(id, current), { $set: next })
        .exec();
      if (written.matchedCount === 1) {
        if (next.streakFreezeCount > current.streakFreezeCount) {
          this.logger.log(
            `Streak freeze awarded to merchant ${merchantId} at day ${next.listingStreak}`,
          );
        }
        return;
      }
      // Another listing or the nightly job moved the streak first: read it again.
    }

    this.logger.warn(`Streak for merchant ${merchantId} kept changing; listing not recorded`);
  }

  /**
   * Runs at 00:01 Africa/Tunis every night. Merchants who did not list
   * yesterday spend a freeze per missed day, or lose the streak. A night the
   * job did not run is settled by the next run, or by the next listing.
   */
  @Cron('1 0 * * *', { timeZone: TUNIS_TZ })
  async processNightlyBreaks(): Promise<void> {
    await this.cronLock.runExclusive(CronLockName.STREAK_ROLLOVER, CronLockTtl.HEAVY, async () => {
      await this.runNightlyBreaks();
    });
  }

  private async runNightlyBreaks(): Promise<void> {
    const today = this.getTodayTunis();
    const yesterday = previousCalendarDay(today);

    this.logger.log(`Processing nightly streak breaks. Yesterday: ${yesterday}`);

    // Merchants with an active streak who did NOT list yesterday
    const atRisk = await this.userModel
      .find({
        listingStreak: { $gt: 0 },
        $or: [{ lastListedDate: { $lt: yesterday } }, { lastListedDate: null }],
      })
      .select(STREAK_FIELDS)
      .lean<StoredStreak[]>()
      .exec();

    const writes = atRisk.flatMap(user => {
      const current = streakState(user);
      const settled = settleMissedDays(current, today);
      if (settled === current) {
        return [];
      }
      return [
        {
          updateOne: {
            filter: unchangedSince(user._id, current),
            update: {
              $set: {
                listingStreak: settled.listingStreak,
                lastListedDate: settled.lastListedDate,
                streakFreezeCount: settled.streakFreezeCount,
              },
            },
          },
        },
      ];
    });

    if (writes.length === 0) {
      return;
    }

    // A merchant whose streak changed since the read (a listing just now) is
    // skipped: that listing already settled the same days.
    const result = await this.userModel.bulkWrite(writes, { ordered: false });
    this.logger.log(`Settled missed days for ${result.modifiedCount} merchant(s)`);
  }

  /**
   * The listing streak of `merchantId`, the merchant who owns the shop.
   * Null (a location manager whose establishment has no owner on record)
   * reads as no streak.
   */
  async getStreakData(merchantId: string | null): Promise<StreakResponse> {
    const today = this.getTodayTunis();
    const stored = merchantId ? await this.readStreak(new Types.ObjectId(merchantId)) : null;
    // As it stands today, whether or not the nightly job has caught up yet.
    const streak = stored
      ? settleMissedDays(stored, today)
      : { listingStreak: 0, longestStreak: 0, lastListedDate: null, streakFreezeCount: 0 };

    const currentStreak = streak.listingStreak;
    const longestStreak = streak.longestStreak;
    const freezesAvailable = streak.streakFreezeCount;
    const lastListedDate = streak.lastListedDate;

    const listedToday = lastListedDate === today;
    const hourTunis = this.getCurrentHourTunis();
    const streakAtRisk = !listedToday && hourTunis >= 18;

    // Days until next freeze: distance to next multiple of FREEZE_EVERY_N_DAYS
    const nextFreezeAt =
      freezesAvailable >= MAX_FREEZES
        ? 0
        : FREEZE_EVERY_N_DAYS - (currentStreak % FREEZE_EVERY_N_DAYS);

    return {
      currentStreak,
      longestStreak,
      freezesAvailable,
      lastListedDate,
      streakAtRisk,
      listedToday,
      nextFreezeAt,
    };
  }
}
