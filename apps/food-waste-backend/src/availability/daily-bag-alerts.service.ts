import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import type { AppLocale } from '../common/i18n/request-locale';
import { configuredWebsiteLink } from '../common/utils/website-link';
import {
  dailyBagAutoNoticeCopy,
  dailyBagPromptCopy,
  noticeLocale,
  type DailyBagCopyFacts,
  type NoticeCopy,
} from '../notifications/i18n/notification-copy';
import { PERMANENT_NOTIFICATION_FAILURES } from '../notifications/notifications.constants';
import { NotificationService } from '../notifications/services/notification.service';
import {
  NotificationPriority,
  NotificationTrigger,
  NotificationType,
} from '../notifications/types/notification.types';
import { User, type UserDocument } from '../users/schemas/user.schema';
import { activeShopStaffFilter } from '../users/utils/shop-staff.util';
import {
  DailyAvailability,
  type DailyAvailabilityDocument,
} from './schemas/daily-availability.schema';
import { DAILY_BAG_MAX_ATTEMPTS } from './utils/daily-bag-sweep.util';

/** The two alerts of a bag's day, each the name of its claim on the day record. */
export type DailyBagAlertKind = 'prompt' | 'notice';

/** One alert to send: the bag, its shop and what the alert says. */
export interface DailyBagAlert extends DailyBagCopyFacts {
  kind: DailyBagAlertKind;
  listingId: Types.ObjectId;
  establishmentId: Types.ObjectId;
  ownerId?: Types.ObjectId | null;
  /** The Tunis day, `YYYY-MM-DD`. */
  date: string;
}

const ALERTS: Readonly<
  Record<
    DailyBagAlertKind,
    {
      trigger: NotificationTrigger;
      copy: (locale: AppLocale, facts: DailyBagCopyFacts) => NoticeCopy;
    }
  >
> = {
  prompt: { trigger: NotificationTrigger.DAILY_BAG_PUBLISH_PROMPT, copy: dailyBagPromptCopy },
  notice: { trigger: NotificationTrigger.DAILY_BAG_AUTO_NOTICE, copy: dailyBagAutoNoticeCopy },
};

/** The claim as it stood once this sweep took it. */
interface ClaimedDay {
  _id: Types.ObjectId;
  prompt?: { attempts?: number; reached?: Types.ObjectId[] };
  notice?: { attempts?: number; reached?: Types.ObjectId[] };
}

interface Recipient {
  _id: Types.ObjectId;
  preferences?: { language?: string };
}

/**
 * A Surprise Bag's alerts (`.claude/work/merchant-daily-availability.md`,
 * Alerts): the prompt to publish and the automatic notice, by push to the
 * shop's owner and its location managers, each in their own language,
 * opening the merchant dashboard.
 *
 * At most once per bag per day: the day record's claim (`prompt.sentAt` /
 * `notice.sentAt`) is taken by compare-and-set before anything is sent, so of
 * two sweeps at once one sends. A crash between the claim and the send loses
 * that alert rather than sending it twice; the dashboard asks the same
 * question either way. Whoever was reached, or never can be (no device, push
 * turned off, push not set up here), is recorded and not tried again. When
 * someone failed for a reason a retry can change, the claim is given back
 * while tries remain (`DAILY_BAG_MAX_ATTEMPTS` in all), and the next sweep
 * still inside the alert's window tries them alone.
 *
 * A shop with nobody to tell (its owner not active and no active location
 * manager) keeps the claim, so the next sweeps do not try again every
 * minute, with nobody recorded as reached (`reached: []`); the alert is
 * logged as a warning and does not count as sent.
 */
@Injectable()
export class DailyBagAlertsService {
  private readonly logger = new Logger(DailyBagAlertsService.name);

  constructor(
    @InjectModel(DailyAvailability.name)
    private readonly dayModel: Model<DailyAvailabilityDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly notificationService: NotificationService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Sends the alert if this call claims it. The day record must exist
   * (`DailyBagsService.ensureDay`). False when another sweep holds the claim,
   * it was sent already, its tries are spent, or there was nobody to tell.
   */
  async send(alert: DailyBagAlert): Promise<boolean> {
    const { kind, listingId, date } = alert;
    const claimedAt = new Date();
    const claimed = await this.dayModel
      .findOneAndUpdate(
        {
          listingId,
          date,
          [`${kind}.sentAt`]: null,
          // Matches a missing count as well as one below the limit.
          [`${kind}.attempts`]: { $not: { $gte: DAILY_BAG_MAX_ATTEMPTS } },
        },
        { $set: { [`${kind}.sentAt`]: claimedAt }, $inc: { [`${kind}.attempts`]: 1 } },
        { new: true, projection: { [kind]: 1 } },
      )
      .lean<ClaimedDay>()
      .exec();
    const claim = claimed?.[kind];
    if (!claim) {
      return false;
    }
    const recipients = await this.userModel
      .find(
        activeShopStaffFilter(
          { _id: alert.establishmentId, ownerId: alert.ownerId ?? null },
          claim.reached ?? [],
        ),
      )
      .select('preferences.language')
      .lean<Recipient[]>()
      .exec();
    if (recipients.length === 0) {
      await this.dayModel
        .updateOne(
          { listingId, date, [`${kind}.sentAt`]: claimedAt },
          { $addToSet: { [`${kind}.reached`]: { $each: [] } } },
        )
        .exec();
      this.logger.warn(
        `Daily bag ${kind} for bag ${listingId.toHexString()} on ${date} (day ${claimed._id.toHexString()}) not sent: nobody to tell (no active owner or location manager)`,
      );
      return false;
    }

    const reached: Types.ObjectId[] = [];
    for (const recipient of recipients) {
      if (await this.tell(alert, recipient)) {
        reached.push(recipient._id);
      }
    }
    const retryOwed =
      reached.length < recipients.length && (claim.attempts ?? 0) < DAILY_BAG_MAX_ATTEMPTS;
    await this.dayModel
      .updateOne(
        { listingId, date, [`${kind}.sentAt`]: claimedAt },
        {
          $addToSet: { [`${kind}.reached`]: { $each: reached } },
          ...(retryOwed && { $set: { [`${kind}.sentAt`]: null } }),
        },
      )
      .exec();
    return true;
  }

  /**
   * One push to one person. True when it is done with: sent, or refused for
   * a reason no retry changes. Never throws (`sendNotification` reports).
   */
  private async tell(alert: DailyBagAlert, recipient: Recipient): Promise<boolean> {
    const { trigger, copy } = ALERTS[alert.kind];
    const locale = noticeLocale(recipient.preferences?.language);
    const words = copy(locale, alert);
    const clickAction = this.dashboardLink(locale);
    const result = await this.notificationService.sendNotification({
      type: NotificationType.PUSH,
      trigger,
      target: {
        userId: recipient._id.toHexString(),
        establishmentId: alert.establishmentId.toHexString(),
      },
      payload: {
        title: words.title,
        body: words.body,
        ...(clickAction !== undefined && { clickAction }),
        // One notification per bag, day and alert: a second bag's alert never
        // replaces the first, and a retry replaces its own.
        tag: `daily-bag-${alert.listingId.toHexString()}-${alert.date}-${alert.kind}`,
        urgent: true,
        data: {
          trigger,
          listingId: alert.listingId.toHexString(),
          establishmentId: alert.establishmentId.toHexString(),
          date: alert.date,
        },
      },
      priority: NotificationPriority.HIGH,
    });
    if (result.success) {
      return true;
    }
    const permanent = PERMANENT_NOTIFICATION_FAILURES.has(result.error ?? '');
    this.logger.warn(
      `Daily bag ${alert.kind} for bag ${alert.listingId.toHexString()} not sent to ${recipient._id.toHexString()}${permanent ? '' : ' (will retry)'}: ${result.error ?? 'unknown'}`,
    );
    return permanent;
  }

  /**
   * The merchant dashboard in the reader's language, as an absolute URL (a web
   * push link must be one); none when the website's address is not configured.
   */
  private dashboardLink(locale: AppLocale): string | undefined {
    return configuredWebsiteLink(this.configService, locale, '/merchant/dashboard');
  }
}
