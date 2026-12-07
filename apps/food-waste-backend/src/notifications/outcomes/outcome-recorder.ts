import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type FilterQuery, Model, Types } from 'mongoose';

import type { AppLocale } from '../../common/i18n/request-locale';
import { isDuplicateKeyError, objectIdHexOf } from '../../common/utils/mongo.utils';
import { MESSAGE_CATALOGUE } from '../engine/messages/message-catalogue';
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

/** Every engine message an order may be attributed to: favourite-back and price reduced alike. */
const ENGINE_MESSAGE_TYPES = MESSAGE_CATALOGUE.map(message => message.type);

/** The once-field each opt-out kind sets, and the counter it moves. */
const OPT_OUT_COUNTERS: Record<OptOutKind, StatCounter> = {
  consent_revoked: 'optOutConsentRevoked',
  push_disabled: 'optOutPushDisabled',
};
const ATTRIBUTION_COUNTERS: Record<PurchaseKind, StatCounter> = {
  after_open: 'attributedAfterOpen',
  without_open: 'attributedWithoutOpen',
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
   * An order was placed (P1, owner ruling R2): it is attributed to one push,
   * the person's latest `sent` engine push (any message type: favourite-back,
   * price reduced) of any of its offers from
   * the PURCHASE_WINDOW_MS before it that no other order was attributed to;
   * `after_open` when that push was opened at or before the order. One
   * atomic write picks and claims the row. An order already attributed is
   * not attributed again (a replay, or two at once: the unique `send_order`
   * index refuses the second). Returns whether it attributed the order.
   */
  async attribute(order: {
    orderId: string;
    userId: string;
    offerIds: readonly string[];
    createdAt: Date;
  }): Promise<boolean> {
    const user = idOf(order.userId);
    const orderId = idOf(order.orderId);
    const offers = [...new Set(order.offerIds)].map(idOf).filter(id => id !== null);
    const at = order.createdAt;
    if (user === null || orderId === null || offers.length === 0 || Number.isNaN(at.getTime())) {
      return false;
    }
    const already = await this.sendModel.exists({ orderId }).exec();
    if (already !== null) {
      return false;
    }
    const openedFirst = {
      $and: [{ $eq: [{ $type: '$openedAt' }, 'date'] }, { $lte: ['$openedAt', at] }],
    };
    let credit: (SentRow & { attributionKind: PurchaseKind }) | null;
    try {
      credit = await this.sendModel
        .findOneAndUpdate(
          {
            userId: user,
            offerId: { $in: offers },
            type: { $in: ENGINE_MESSAGE_TYPES },
            status: 'sent',
            sentAt: { $gte: new Date(at.getTime() - PURCHASE_WINDOW_MS), $lte: at },
            orderId: { $exists: false },
          },
          [
            {
              $set: {
                attributedAt: { $literal: at },
                orderId: { $literal: orderId },
                attributionKind: { $cond: [openedFirst, 'after_open', 'without_open'] },
              },
            },
          ],
          { new: true, sort: { sentAt: -1, _id: -1 } },
        )
        .select(`${SENT_ROW_FIELDS} attributionKind`)
        .lean<SentRow & { attributionKind: PurchaseKind }>()
        .exec();
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        return false;
      }
      throw error;
    }
    if (credit === null) {
      return false;
    }
    await this.stats.increment(
      statsKeyOf(credit, credit.sentAt),
      ATTRIBUTION_COUNTERS[credit.attributionKind],
    );
    return true;
  }

  /** Whether the order has a push still waiting for its successful purchase: most orders have none. */
  async awaitsPurchase(orderId: string): Promise<boolean> {
    const order = idOf(orderId);
    if (order === null) {
      return false;
    }
    const pending = await this.sendModel
      .exists({ orderId: order, purchasedAt: { $exists: false } })
      .exec();
    return pending !== null;
  }

  /**
   * The order's push gets its successful purchase (P2, owner rulings R1 /
   * R2), once, of the attribution's kind. The caller has just read the order
   * completed AND paid (`PaidCompletionCheck`); a replayed completion
   * matches nothing. Returns whether it credited.
   */
  async purchaseCompleted(orderId: string, at: Date): Promise<boolean> {
    const order = idOf(orderId);
    if (order === null || Number.isNaN(at.getTime())) {
      return false;
    }
    const credit = await this.sendModel
      .findOneAndUpdate(
        { orderId: order, purchasedAt: { $exists: false } },
        [{ $set: { purchasedAt: { $literal: at }, purchaseKind: '$attributionKind' } }],
        { new: true },
      )
      .select(`${SENT_ROW_FIELDS} purchaseKind`)
      .lean<SentRow & { purchaseKind?: PurchaseKind }>()
      .exec();
    if (credit === null) {
      return false;
    }
    // Every attributed row has a kind (`attribute` writes both at once).
    await this.stats.increment(
      statsKeyOf(credit, credit.sentAt),
      PURCHASE_COUNTERS[credit.purchaseKind ?? 'without_open'],
    );
    return true;
  }

  /**
   * A successful purchase was refunded (P3): recorded once on its push, its
   * own field and counter, never a decrement, so the rate is read net of it.
   * Nothing for an order that was never a successful purchase. Returns
   * whether it recorded the reversal.
   */
  async purchaseReversed(orderId: string, at: Date): Promise<boolean> {
    const order = idOf(orderId);
    if (order === null || Number.isNaN(at.getTime())) {
      return false;
    }
    const reversed = await this.sendModel
      .findOneAndUpdate(
        {
          orderId: order,
          purchasedAt: { $exists: true },
          purchaseReversedAt: { $exists: false },
        },
        { $set: { purchaseReversedAt: at } },
        { new: true },
      )
      .select(SENT_ROW_FIELDS)
      .lean<SentRow>()
      .exec();
    if (reversed === null) {
      return false;
    }
    await this.stats.increment(statsKeyOf(reversed, reversed.sentAt), 'purchaseReversed');
    return true;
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
