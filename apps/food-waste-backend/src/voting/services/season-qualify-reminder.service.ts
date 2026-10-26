import { UserStatus } from '@foodwaste/shared';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  LEADERBOARD_SORT,
  PRIZE_RANKING_FILTER,
} from '../../loyalty/constants/leaderboard-ranking';
import {
  LoyaltyAccount,
  type LoyaltyAccountDocument,
} from '../../loyalty/schemas/loyalty-account.schema';
import {
  noticeLocale,
  seasonQualifyReminderCopy,
} from '../../notifications/i18n/notification-copy';
import { NotificationService } from '../../notifications/services/notification.service';
import {
  NotificationPriority,
  NotificationTrigger,
  NotificationType,
} from '../../notifications/types/notification.types';
import { User, type UserDocument } from '../../users/schemas/user.schema';
import {
  SeasonQualifyReminder,
  type SeasonQualifyReminderDocument,
} from '../schemas/season-qualify-reminder.schema';
import { grandPrizeBagBar, seasonBagsExpr } from '../utils/season-bags.util';

import { SeasonProgressService } from './season-progress.service';

/** How long before a season's end its players short of the bar are reminded. */
export const SEASON_QUALIFY_REMINDER_LEAD_MS = 7 * 24 * 60 * 60 * 1000;

/** Accounts a reminder goes to: the winner push's set (`NOTIFIABLE_STATUSES`). */
const NOTIFIABLE_STATUSES: ReadonlySet<string> = new Set([UserStatus.ACTIVE, UserStatus.PENDING]);

const isDuplicateKey = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 11000;

/**
 * The "save N more bags to qualify" push (concept D, task 3): once per season,
 * in its last week, to each player ranked inside the prize places
 * (`recipientCount`) whose bags in the season are short of its bar.
 *
 * At most once per player per season: the `SeasonQualifyReminder` row is
 * written before the push, and its unique `{cycleId, userId}` index refuses a
 * second one. The push goes through NotificationService, so the player's push
 * preference applies, in their language.
 */
@Injectable()
export class SeasonQualifyReminderService {
  private readonly logger = new Logger(SeasonQualifyReminderService.name);

  constructor(
    @InjectModel(LoyaltyAccount.name)
    private readonly loyaltyModel: Model<LoyaltyAccountDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(SeasonQualifyReminder.name)
    private readonly reminderModel: Model<SeasonQualifyReminderDocument>,
    private readonly progress: SeasonProgressService,
    private readonly notificationService: NotificationService,
  ) {}

  /** Reminds who is owed a reminder now. Returns how many pushes it sent. */
  async remindDue(now: Date = new Date()): Promise<number> {
    const season = await this.progress.liveSeason();
    if (!season || season.recipientCount <= 0) {
      return 0;
    }
    const end = new Date(season.cycleEndDate).getTime();
    if (now.getTime() < end - SEASON_QUALIFY_REMINDER_LEAD_MS || now.getTime() >= end) {
      return 0;
    }

    const bar = grandPrizeBagBar(season);
    // The prize places in rank order: every account above one with points has
    // points too, so its index is its prize rank.
    const top = await this.loyaltyModel
      .aggregate<{ userId: Types.ObjectId; bags: number }>([
        { $match: PRIZE_RANKING_FILTER },
        { $sort: LEADERBOARD_SORT },
        { $limit: season.recipientCount },
        { $project: { _id: 0, userId: 1, bags: seasonBagsExpr(season, season.cycleEndDate) } },
      ])
      .exec();

    const short = top
      .map((row, index) => ({ userId: row.userId, rank: index + 1, bags: row.bags }))
      .filter(row => row.bags < bar);
    if (short.length === 0) {
      return 0;
    }

    const users = await this.userModel
      .find({ _id: { $in: short.map(row => row.userId) } })
      .select('status preferences.language')
      .lean<{ _id: Types.ObjectId; status?: string; preferences?: { language?: string } }[]>();
    const byId = new Map(users.map(u => [u._id.toString(), u]));

    let sent = 0;
    for (const row of short) {
      const user = byId.get(row.userId.toString());
      if (!user?.status || !NOTIFIABLE_STATUSES.has(user.status)) {
        continue;
      }
      // One player's failure must not cost the rest of the list their reminder.
      try {
        if (await this.remindOne(season._id, row, bar - row.bags, user, now)) {
          sent += 1;
        }
      } catch (err) {
        this.logger.error(
          `Season qualify reminder failed for ${row.userId.toHexString()}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
    return sent;
  }

  /** Sends one player's reminder; false when it was taken already or the push failed. */
  private async remindOne(
    cycleId: Types.ObjectId,
    row: { userId: Types.ObjectId; rank: number },
    bagsToQualify: number,
    user: { preferences?: { language?: string } },
    now: Date,
  ): Promise<boolean> {
    if (!(await this.claim(cycleId, row.userId, bagsToQualify, now))) {
      return false;
    }
    const copy = seasonQualifyReminderCopy(noticeLocale(user.preferences?.language), {
      rank: row.rank,
      bagsToQualify,
    });
    // Never throws; reports the provider's answer.
    const result = await this.notificationService.sendNotification({
      type: NotificationType.PUSH,
      trigger: NotificationTrigger.SEASON_QUALIFY_REMINDER,
      target: { userId: row.userId.toString() },
      payload: {
        title: copy.title,
        body: copy.body,
        // `trigger` is what the app routes a tap by (navigateFromNotification).
        data: {
          type: 'season_qualify_reminder',
          trigger: NotificationTrigger.SEASON_QUALIFY_REMINDER,
          cycleId: cycleId.toString(),
        },
      },
      priority: NotificationPriority.MEDIUM,
    });
    await this.reminderModel.updateOne(
      { cycleId, userId: row.userId },
      { $set: { outcome: result.success ? 'sent' : (result.error ?? 'failed') } },
    );
    return result.success;
  }

  /** Takes this player's one reminder of the season; false when it was taken already. */
  private async claim(
    cycleId: Types.ObjectId,
    userId: Types.ObjectId,
    bagsToQualify: number,
    now: Date,
  ): Promise<boolean> {
    try {
      await this.reminderModel.create({ cycleId, userId, bagsToQualify, createdAt: now });
      return true;
    } catch (err) {
      if (isDuplicateKey(err)) {
        return false;
      }
      throw err;
    }
  }
}
