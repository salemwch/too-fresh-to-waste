import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type FilterQuery, Model, Types } from 'mongoose';

import type { AppLocale } from '../../common/i18n/request-locale';
import { objectIdHexOf } from '../../common/utils/mongo.utils';
import { favoriteBackMessage } from '../engine/messages/favorite-back/favorite-back.message';
import { NotificationSend, NotificationSendDocument } from '../schemas/notification-send.schema';

import {
  NotificationStatsService,
  type StatCounter,
  statsKeyOf,
} from './notification-stats.service';
import {
  OPENABLE_SEND_STATUSES,
  OUTCOME_WINDOW_MS,
  type OptOutKind,
  PURCHASE_WINDOW_MS,
  type PurchaseKind,
} from './outcome-events';

/** A sent row's fields its stats bucket is read from. */
interface SentRow {
  _id: Types.ObjectId;
  type: string;
  sentAt: Date;
  copyVersion?: number;
  locale?: AppLocale;
}

const SENT_ROW_FIELDS = '_id type sentAt copyVersion locale';

/** The once-field each opt-out kind sets, and the counter it moves. */
const OPT_OUT_COUNTERS: Record<OptOutKind, StatCounter> = {
  consent_revoked: 'optOutConsentRevoked',
  push_disabled: 'optOutPushDisabled',
};
const PURCHASE_COUNTERS: Record<PurchaseKind, StatCounter> = {
  after_open: 'purchasedAfterOpen',
  without_open: 'purchasedWithoutOpen',
};

const idOf = (id: string): Types.ObjectId | null => {
  const hex = objectIdHexOf(id);
  return hex === null ? null : new Types.ObjectId(hex);
};

/**
 * What a sent push led to, written once onto its send row (plan 1C, spec
 * "Outcomes and metrics"). Every write carries `<field>: { $exists: false }`
 * in its filter: a replayed event or a second tap matches nothing, and the
 * day's counter (`NotificationStatsService`) moves only when the write
 * matched. Only `sent` rows have outcomes, except the open (any row FCM may
 * have shown keeps it; only a `sent` one counts it).
 */
@Injectable()
export class OutcomeRecorder {
  constructor(
    @InjectModel(NotificationSend.name)
    private readonly sendModel: Model<NotificationSendDocument>,
    private readonly stats: NotificationStatsService,
  ) {}

  /**
   * The person opened their push. The first open sets `openedAt`; a repeat
   * changes nothing and answers the first. A row FCM may have shown
   * (OPENABLE_SEND_STATUSES) keeps the open; the counter moves here only when
   * the row is already `sent`, else when the engine writes `sent` (never for
   * one that ends `unknown`). Null when the row is not this person's, or was
   * never dispatched, so a row's existence never leaks.
   */
  async open(userId: string, sendId: string, now: Date): Promise<{ openedAt: Date } | null> {
    const user = idOf(userId);
    const send = idOf(sendId);
    if (user === null || send === null) {
      return null;
    }
    const mine = { _id: send, userId: user, status: { $in: [...OPENABLE_SEND_STATUSES] } };
    const first = await this.sendModel
      .findOneAndUpdate(
        { ...mine, openedAt: { $exists: false } },
        { $set: { openedAt: now } },
        { new: true },
      )
      .select(`${SENT_ROW_FIELDS} status`)
      .lean<Omit<SentRow, 'sentAt'> & { sentAt?: Date; status: string }>()
      .exec();
    if (first !== null) {
      if (first.status === 'sent' && first.sentAt instanceof Date) {
        await this.stats.increment(statsKeyOf(first, first.sentAt), 'opened');
      }
      return { openedAt: now };
    }
    const seen = await this.sendModel
      .findOne(mine)
      .select('openedAt')
      .lean<{ openedAt?: Date }>()
      .exec();
    return seen?.openedAt instanceof Date ? { openedAt: seen.openedAt } : null;
  }

  /**
   * An order: for each of its offers, the person's latest `sent`
   * favourite-back push of that offer from the PURCHASE_WINDOW_MS before it
   * is its purchase, `after_open` when it was opened at or before the order.
   * A push already credited with a purchase is not credited again, and an
   * older push is not looked for instead: a replay counts once. Returns how
   * many pushes it credited.
   */
  async purchase(order: {
    orderId: string;
    userId: string;
    offerIds: readonly string[];
    createdAt: Date;
  }): Promise<number> {
    const user = idOf(order.userId);
    const orderId = idOf(order.orderId);
    if (user === null || orderId === null || Number.isNaN(order.createdAt.getTime())) {
      return 0;
    }
    const at = order.createdAt;
    let credited = 0;
    for (const offerId of new Set(order.offerIds)) {
      const offer = idOf(offerId);
      if (offer === null) {
        continue;
      }
      const latest = await this.sendModel
        .findOne({
          userId: user,
          offerId: offer,
          type: favoriteBackMessage.type,
          status: 'sent',
          sentAt: { $gte: new Date(at.getTime() - PURCHASE_WINDOW_MS), $lte: at },
        })
        .sort({ sentAt: -1 })
        .select('_id')
        .lean<{ _id: Types.ObjectId }>()
        .exec();
      if (latest === null) {
        continue;
      }
      const openedFirst = {
        $and: [{ $eq: [{ $type: '$openedAt' }, 'date'] }, { $lte: ['$openedAt', at] }],
      };
      const credit = await this.sendModel
        .findOneAndUpdate(
          { _id: latest._id, purchasedAt: { $exists: false } },
          [
            {
              $set: {
                purchasedAt: { $literal: at },
                orderId: { $literal: orderId },
                purchaseKind: { $cond: [openedFirst, 'after_open', 'without_open'] },
              },
            },
          ],
          { new: true },
        )
        .select(`${SENT_ROW_FIELDS} purchaseKind`)
        .lean<SentRow & { purchaseKind: PurchaseKind }>()
        .exec();
      if (credit !== null) {
        credited += 1;
        await this.stats.increment(
          statsKeyOf(credit, credit.sentAt),
          PURCHASE_COUNTERS[credit.purchaseKind],
        );
      }
    }
    return credited;
  }

  /** Consent revoked or the master push switched off, within OUTCOME_WINDOW_MS of each push: one opt-out per push. */
  async optOut(userId: string, kind: OptOutKind, at: Date): Promise<number> {
    const counted = await this.onEachSent(
      userId,
      at,
      {},
      'optOutAt',
      { optOutAt: at, optOutKind: kind },
      OPT_OUT_COUNTERS[kind],
    );
    return counted;
  }

  /** A device's OS permission went from granted to denied. */
  async osPermissionRevoked(userId: string, at: Date): Promise<number> {
    const counted = await this.onEachSent(
      userId,
      at,
      {},
      'osPermissionRevokedAt',
      { osPermissionRevokedAt: at },
      'osPermissionRevoked',
    );
    return counted;
  }

  /** The person removed the offer from their favourites: recorded on its pushes, never an opt-out. */
  async favoriteRemoved(userId: string, offerId: string, at: Date): Promise<number> {
    const offer = idOf(offerId);
    if (offer === null) {
      return 0;
    }
    const counted = await this.onEachSent(
      userId,
      at,
      { offerId: offer },
      'favoriteRemovedAt',
      { favoriteRemovedAt: at },
      'favoriteRemoved',
    );
    return counted;
  }

  /**
   * Sets `field` once on each of the person's `sent` pushes from the
   * OUTCOME_WINDOW_MS before `at`, counting each write that matched. A
   * handful of rows at most (the daily cap): one read, then one write each.
   */
  private async onEachSent(
    userId: string,
    at: Date,
    scope: FilterQuery<NotificationSendDocument>,
    field: string,
    set: Record<string, unknown>,
    counter: StatCounter,
  ): Promise<number> {
    const user = idOf(userId);
    if (user === null || Number.isNaN(at.getTime())) {
      return 0;
    }
    const unset = { [field]: { $exists: false } };
    const rows = await this.sendModel
      .find({
        userId: user,
        ...scope,
        status: 'sent',
        sentAt: { $gte: new Date(at.getTime() - OUTCOME_WINDOW_MS), $lte: at },
        ...unset,
      })
      .select(SENT_ROW_FIELDS)
      .lean<SentRow[]>()
      .exec();
    let counted = 0;
    for (const row of rows) {
      const written = await this.sendModel
        .updateOne({ _id: row._id, ...unset }, { $set: set })
        .exec();
      if (written.modifiedCount === 1) {
        counted += 1;
        await this.stats.increment(statsKeyOf(row, row.sentAt), counter);
      }
    }
    return counted;
  }
}
