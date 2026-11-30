import { resolveLocalisedText, UserStatus } from '@foodwaste/shared';
import { InjectQueue } from '@nestjs/bull';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Queue } from 'bull';
import { Model, Types } from 'mongoose';

import { nextSweepAt } from '../../common/utils/sweep-backoff.util';
import { noticeLocale, seasonWinnerCopy } from '../../notifications/i18n/notification-copy';
import {
  NOTIFICATION_QUEUE,
  NotificationFailure,
  OWED_NOTICE_JOB_OPTIONS,
  PERMANENT_NOTIFICATION_FAILURES,
} from '../../notifications/notifications.constants';
import { NotificationService } from '../../notifications/services/notification.service';
import {
  NotificationPriority,
  NotificationTrigger,
  NotificationType,
} from '../../notifications/types/notification.types';
import { User, type UserDocument } from '../../users/schemas/user.schema';
import {
  SeasonStanding,
  WINNER_NOTICE_OUTCOMES,
  type SeasonStandingDocument,
  type WinnerNoticeOutcome,
} from '../schemas/season-standing.schema';
import { VotingCycle, type VotingCycleDocument } from '../schemas/voting-cycle.schema';
import {
  SEASON_WINNER_NOTICE_GRACE_MS,
  SEASON_WINNER_NOTICE_JOB,
  SEASON_WINNER_NOTICE_WINDOW_MS,
} from '../voting.constants';

export interface SeasonWinnerNoticeJob {
  cycleId: string;
}

/** One job per season: a second enqueue while it exists is a no-op. Hyphens only. */
export const seasonWinnerNoticeJobId = (cycleId: string): string => `season-winner-${cycleId}`;

/** Seasons whose owed pushes one sweep queues; the next sweep takes the rest. */
export const SWEEP_SEASONS = 20;

/** The longest a season the sweep queued waits before it is queued again. */
export const SEASON_WINNER_NOTICE_MAX_SWEEP_WAIT_MS = 6 * 60 * 60 * 1000;

interface SweptWinner {
  _id: Types.ObjectId;
  cycleId: Types.ObjectId;
  winnerNoticeSweptCount?: number;
  winnerNoticeNextSweepAt?: Date | null;
}

interface OwedWinner {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  rank: number;
}

interface Recipient {
  _id: Types.ObjectId;
  status?: string;
  preferences?: { language?: string };
}

interface ClosedSeasonPrize {
  standingsFrozenAt?: Date | null;
  winnerPrizeId?: Types.ObjectId | null;
  winner?: { name?: string };
  prizes?: { _id: Types.ObjectId; name?: string; nameI18n?: { fr?: string; ar?: string } }[];
}

/**
 * Accounts a winner push still goes to. A winner whose account was closed,
 * suspended or blocked after the close is not told to come and claim; the
 * same set the auth emails go to (`MAILABLE_STATUSES`).
 */
const NOTIFIABLE_STATUSES: ReadonlySet<string> = new Set([UserStatus.ACTIVE, UserStatus.PENDING]);

type PermanentFailure = (typeof NotificationFailure)[keyof typeof NotificationFailure];

/**
 * Permanent for a push sent now, not for a winner owed one for a week: push
 * not configured (Firebase did not come up) is fixed by a redeploy, so the
 * winner stays owed and is retried inside the window (L1-10).
 */
type SettledFailure = Exclude<PermanentFailure, typeof NotificationFailure.PUSH_UNAVAILABLE>;

const settles = (error: string | undefined): error is SettledFailure =>
  error !== undefined &&
  error !== NotificationFailure.PUSH_UNAVAILABLE &&
  PERMANENT_NOTIFICATION_FAILURES.has(error);

/**
 * How each failure a retry cannot change settles a winner's push. Keyed by
 * every such failure, so a new one does not compile until it is placed.
 */
const SETTLED_BY: Readonly<Record<SettledFailure, WinnerNoticeOutcome>> = {
  [NotificationFailure.BLOCKED_BY_PREFERENCES]: WINNER_NOTICE_OUTCOMES.PUSH_DISABLED,
  [NotificationFailure.BLOCKED_BY_CATEGORY]: WINNER_NOTICE_OUTCOMES.CATEGORY_OFF,
  [NotificationFailure.NO_DEVICE_TOKENS]: WINNER_NOTICE_OUTCOMES.NO_DEVICE,
  [NotificationFailure.INVALID_TARGET]: WINNER_NOTICE_OUTCOMES.UNDELIVERABLE,
  [NotificationFailure.NO_EMAIL_RECIPIENT]: WINNER_NOTICE_OUTCOMES.UNDELIVERABLE,
  // Unreachable from here (the winner push names SEASON_PRIZE_WON); placed so the record stays total.
  [NotificationFailure.UNKNOWN_TRIGGER]: WINNER_NOTICE_OUTCOMES.UNDELIVERABLE,
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The "you won a prize" push to a closed season's winners: at least once,
 * sent once per winner.
 *
 * The obligation is written with the close: SeasonStandingsService marks the
 * winners' `SeasonStanding` rows `winnerNoticePending` when it ranks them,
 * before the season reads as closed, so a crash after the close cannot lose
 * it. A marked row is owed only once its season is closed
 * (`VotingCycle.standingsFrozenAt`): a close that ranked and then failed
 * pushes nobody (L3, D-1). After the close the season's job is queued
 * (`seasonWinnerNoticeJobId`); the job pushes each owed winner and records it
 * (`winnerNotifiedAt`), so a retry pushes only who is left. `sendOwed`, every
 * five minutes, queues the season again when its job was lost (a failed
 * enqueue, a crash, Redis losing its data) or ran out of attempts, each
 * season waiting longer after each time. FCM has no idempotency key: a push
 * accepted whose record was then lost is pushed again, once. A push still
 * owed SEASON_WINNER_NOTICE_WINDOW_MS after the close (`standingsFrozenAt`,
 * not when the rows were ranked, L4) is dropped.
 *
 * The winners are the frozen ranks, so the people told they won are the
 * people who can claim (an account with 0 points is never one).
 *
 * The push goes the way every user push does, through NotificationService:
 * the winner's push preference applies (`SEASON_PRIZE_WON` is not an account
 * notice), the push is kept as a Notification (the in-app history), and it
 * is written in the winner's language (User.preferences.language, English
 * when unset), the prize named as the admin wrote it for that language. A
 * failure no retry can change (push turned off, no device, an account closed
 * since) settles the winner with its reason (`winnerNoticeOutcome`) instead
 * of being retried for the whole window. Push not configured is retried: a
 * redeploy with working Firebase credentials fixes it inside the window.
 */
@Injectable()
export class SeasonWinnerNotifier {
  private readonly logger = new Logger(SeasonWinnerNotifier.name);

  constructor(
    @InjectModel(SeasonStanding.name)
    private readonly standingModel: Model<SeasonStandingDocument>,
    @InjectModel(VotingCycle.name) private readonly cycleModel: Model<VotingCycleDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly notificationService: NotificationService,
    @InjectQueue(NOTIFICATION_QUEUE) private readonly noticeQueue: Queue<SeasonWinnerNoticeJob>,
  ) {}

  /**
   * Queues the season's winner pushes. Never throws: when the queue is
   * unreachable the pushes stay owed in MongoDB and the sweep queues them.
   */
  async enqueue(cycleId: string): Promise<boolean> {
    try {
      await this.noticeQueue.add(
        SEASON_WINNER_NOTICE_JOB,
        { cycleId },
        { ...OWED_NOTICE_JOB_OPTIONS, jobId: seasonWinnerNoticeJobId(cycleId) },
      );
      return true;
    } catch (error) {
      this.logger.error(
        `Season ${cycleId}: winner pushes not queued, the sweep will: ${messageOf(error)}`,
      );
      return false;
    }
  }

  /**
   * Pushes every winner of the season still owed one, best rank first, and
   * records each. Returns how many it settled.
   *
   * Throws when a push failed for a reason a retry can change (FCM down),
   * after recording the others: the job retries, the sweep after it.
   */
  async deliver(cycleId: string, now: Date = new Date()): Promise<number> {
    if (!Types.ObjectId.isValid(cycleId)) {
      return 0;
    }
    const cycleObjectId = new Types.ObjectId(cycleId);
    const cycle = await this.cycleModel
      .findById(cycleObjectId)
      .select('standingsFrozenAt winnerPrizeId winner.name prizes._id prizes.name prizes.nameI18n')
      .lean<ClosedSeasonPrize>()
      .exec();
    // Owed only once the season reads as closed (a close that ranked and
    // then failed owes nothing yet, L3), and for the window after the close.
    const closedAt = cycle?.standingsFrozenAt ?? null;
    if (closedAt === null || closedAt.getTime() < now.getTime() - SEASON_WINNER_NOTICE_WINDOW_MS) {
      return 0;
    }
    const owed = await this.standingModel
      .find({ cycleId: cycleObjectId, winnerNoticePending: true })
      .sort({ rank: 1 })
      .select('userId rank')
      .lean<OwedWinner[]>()
      .exec();
    if (owed.length === 0) {
      return 0;
    }

    const recipients = await this.userModel
      .find({ _id: { $in: owed.map(row => row.userId) } })
      .select('status preferences.language')
      .lean<Recipient[]>()
      .exec();
    const recipientById = new Map(recipients.map(user => [user._id.toString(), user]));

    let settled = 0;
    let failed = 0;
    for (const winner of owed) {
      const userId = winner.userId.toString();
      const outcome = await this.pushTo(cycleId, winner, recipientById.get(userId), cycle);
      if (outcome === null) {
        failed += 1;
        continue;
      }
      await this.standingModel
        .updateOne(
          { _id: winner._id, winnerNoticePending: true },
          {
            $set: {
              winnerNoticePending: false,
              winnerNotifiedAt: now,
              winnerNoticeOutcome: outcome,
            },
          },
        )
        .exec();
      settled += 1;
    }

    this.logger.log(
      `Season ${cycleId}: ${settled} winner push(es) settled, ${failed} to retry, of ${owed.length} owed`,
    );
    if (failed > 0) {
      throw new Error(`Season ${cycleId}: ${failed} of ${owed.length} winner push(es) not sent`);
    }
    return settled;
  }

  /**
   * Pushes one winner, in their language. Returns how the push settled, or
   * null when it failed for a reason a retry can change (FCM down): the
   * winner stays owed.
   */
  private async pushTo(
    cycleId: string,
    winner: OwedWinner,
    recipient: Recipient | undefined,
    cycle: ClosedSeasonPrize | null,
  ): Promise<WinnerNoticeOutcome | null> {
    const userId = winner.userId.toString();
    if (!recipient?.status || !NOTIFIABLE_STATUSES.has(recipient.status)) {
      return WINNER_NOTICE_OUTCOMES.ACCOUNT_CLOSED;
    }

    const locale = noticeLocale(recipient.preferences?.language);
    const winnerPrizeId = cycle?.winnerPrizeId ?? null;
    const prize =
      winnerPrizeId === null ? undefined : cycle?.prizes?.find(p => p._id.equals(winnerPrizeId));
    const defaultName = prize?.name ?? cycle?.winner?.name;
    const prizeName =
      defaultName === undefined
        ? undefined
        : resolveLocalisedText(defaultName, prize?.nameI18n, locale);
    const copy = seasonWinnerCopy(locale, { rank: winner.rank, prizeName });

    // Never throws; reports the provider's answer.
    const result = await this.notificationService.sendNotification({
      type: NotificationType.PUSH,
      trigger: NotificationTrigger.SEASON_PRIZE_WON,
      target: { userId },
      payload: {
        title: copy.title,
        body: copy.body,
        data: { type: 'voting_prize', cycleId, rank: String(winner.rank) },
      },
      priority: NotificationPriority.HIGH,
    });
    if (result.success) {
      return WINNER_NOTICE_OUTCOMES.SENT;
    }
    if (settles(result.error)) {
      return SETTLED_BY[result.error];
    }
    this.logger.warn(
      `Season ${cycleId}: winner push to ${userId} not sent, will retry: ${result.error ?? 'unknown'}`,
    );
    return null;
  }

  /**
   * The catch-up: queues again every season closed longer ago than the grace
   * with a winner push still owed, at most SWEEP_SEASONS. A season whose job
   * still waits, runs or backs off is not queued twice (same job id). Drops
   * the pushes of a season closed before the window. Returns how many seasons
   * it queued.
   *
   * Each season it queues steps aside before it is taken again (`nextSweepAt`
   * on its rows, doubling from the grace), and a row never swept is read
   * first. So seasons whose pushes fail every time cannot fill every sweep: a
   * newer season's winners are reached by the next one (L1-16).
   */
  async sendOwed(now: Date = new Date()): Promise<number> {
    const { expired, due } = await this.owedSeasons(now);
    if (expired.length > 0) {
      const dropped = await this.standingModel
        .updateMany(
          { winnerNoticePending: true, cycleId: { $in: expired } },
          {
            $set: {
              winnerNoticePending: false,
              winnerNoticeOutcome: WINNER_NOTICE_OUTCOMES.EXPIRED,
            },
          },
        )
        .exec();
      if (dropped.modifiedCount > 0) {
        this.logger.warn(
          `Dropped ${dropped.modifiedCount} winner push(es) not sent within the notice window`,
        );
      }
    }
    if (due.length === 0) {
      return 0;
    }

    const owed = await this.standingModel
      .find({
        winnerNoticePending: true,
        cycleId: { $in: due },
        // Matches a missing field as well as null: never swept.
        $or: [{ winnerNoticeNextSweepAt: null }, { winnerNoticeNextSweepAt: { $lte: now } }],
      })
      // Never swept (null) first, then the longest ranked (about the close).
      .sort({ winnerNoticeNextSweepAt: 1, createdAt: 1 })
      // A season has at most recipientCount owed rows; this bounds the read.
      .limit(SWEEP_SEASONS * 10)
      .select('_id cycleId winnerNoticeSweptCount winnerNoticeNextSweepAt')
      .lean<SweptWinner[]>()
      .exec();
    const bySeason = new Map<string, SweptWinner[]>();
    for (const row of owed) {
      const key = row.cycleId.toString();
      const rows = bySeason.get(key);
      if (rows) {
        rows.push(row);
      } else if (bySeason.size < SWEEP_SEASONS) {
        bySeason.set(key, [row]);
      }
    }

    let queued = 0;
    for (const [cycleId, rows] of bySeason) {
      if (await this.enqueue(cycleId)) {
        queued += 1;
        await this.deferNextSweep(rows, now);
      }
    }
    return queued;
  }

  /**
   * The seasons with a winner push still pending, by where their close
   * (`standingsFrozenAt`) puts them: past the window (`expired`), or closed
   * longer ago than the grace and inside the window (`due`). A season not
   * closed yet is neither: its pushes are owed once it closes (L3, L4).
   */
  private async owedSeasons(
    now: Date,
  ): Promise<{ expired: Types.ObjectId[]; due: Types.ObjectId[] }> {
    // Few rows: the pending ones are a partial index, at most recipientCount a season.
    const pending = await this.standingModel
      .distinct<'cycleId', Types.ObjectId>('cycleId', { winnerNoticePending: true })
      .exec();
    if (pending.length === 0) {
      return { expired: [], due: [] };
    }
    const seasons = await this.cycleModel
      .find({ _id: { $in: pending }, standingsFrozenAt: { $ne: null } })
      .select('standingsFrozenAt')
      .lean<{ _id: Types.ObjectId; standingsFrozenAt: Date }[]>()
      .exec();
    const windowStart = now.getTime() - SEASON_WINNER_NOTICE_WINDOW_MS;
    const graceEnd = now.getTime() - SEASON_WINNER_NOTICE_GRACE_MS;
    const expired: Types.ObjectId[] = [];
    const due: Types.ObjectId[] = [];
    for (const season of seasons) {
      const closedAt = season.standingsFrozenAt.getTime();
      if (closedAt < windowStart) {
        expired.push(season._id);
      } else if (closedAt <= graceEnd) {
        due.push(season._id);
      }
    }
    return { expired, due };
  }

  /**
   * Steps a queued season's rows aside until their wait is over. Only from
   * the state this sweep read: two sweeps at once (the cron lock prevents it)
   * count it once.
   */
  private async deferNextSweep(rows: SweptWinner[], now: Date): Promise<void> {
    await this.standingModel.bulkWrite(
      rows.map(row => {
        const sweptCount = row.winnerNoticeSweptCount ?? 0;
        return {
          updateOne: {
            filter: {
              _id: row._id,
              winnerNoticePending: true,
              winnerNoticeNextSweepAt: row.winnerNoticeNextSweepAt ?? null,
            },
            update: {
              $set: {
                winnerNoticeSweptCount: sweptCount + 1,
                winnerNoticeNextSweepAt: nextSweepAt(
                  sweptCount,
                  now,
                  SEASON_WINNER_NOTICE_GRACE_MS,
                  SEASON_WINNER_NOTICE_MAX_SWEEP_WAIT_MS,
                ),
              },
            },
          },
        };
      }),
      { ordered: false },
    );
  }
}
