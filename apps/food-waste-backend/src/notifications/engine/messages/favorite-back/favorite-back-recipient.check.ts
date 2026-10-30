import { UserRole, UserStatus } from '@foodwaste/shared';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import type { AppLocale } from '../../../../common/i18n/request-locale';
import { objectIdHexOf } from '../../../../common/utils/mongo.utils';
import {
  Favorite,
  FavoriteDocument,
  FavoriteType,
} from '../../../../favorites/schemas/favorite.schema';
import { OPEN_ORDER_STATUSES } from '../../../../orders/constants/open-order-statuses.constant';
import { Order, OrderDocument } from '../../../../orders/schemas/order.schema';
import { User, UserDocument } from '../../../../users/schemas/user.schema';
import { noticeLocale } from '../../../i18n/notification-copy';

import type { FavoriteBackFacts } from './favorite-back.facts';

export const RECIPIENT_REASONS = [
  'user_ineligible',
  'not_favourite',
  'owner',
  'open_order',
] as const;
type RecipientReason = (typeof RECIPIENT_REASONS)[number];
type RecipientResult = { ok: true; locale: AppLocale } | { ok: false; reason: RecipientReason };

/**
 * Whether this person should still hear that this offer is back, read at
 * dispatch: three reads at once (account, favourite, open order), judged in
 * order. Each read is served by an index: `_id`; `user_favorites_lookup`
 * ({ userId, type, isActive }) then `itemId`; `{ customerId, status, createdAt }`.
 */
@Injectable()
export class FavoriteBackRecipientCheck {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Favorite.name) private readonly favoriteModel: Model<FavoriteDocument>,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
  ) {}

  async check(userId: string, facts: FavoriteBackFacts): Promise<RecipientResult> {
    // One spelling for the id, so the owner rule below compares like with like.
    const hex = objectIdHexOf(userId);
    if (hex === null) {
      return { ok: false, reason: 'user_ineligible' };
    }
    const person = new Types.ObjectId(hex);
    const offer = new Types.ObjectId(facts.offerId);
    const [user, favourite, openOrder] = await Promise.all([
      this.userModel
        .findById(person)
        .select('status role preferences.language')
        .lean<{ status?: unknown; role?: unknown; preferences?: { language?: unknown } }>()
        .exec(),
      this.favoriteModel.exists({
        userId: person,
        type: FavoriteType.OFFER,
        itemId: offer,
        isActive: true,
        'preferences.pushNotifications': { $ne: false },
      }),
      this.orderModel.exists({
        customerId: person,
        status: { $in: OPEN_ORDER_STATUSES },
        'items.offerId': offer,
      }),
    ]);
    if (user?.status !== UserStatus.ACTIVE || user.role !== UserRole.CONSUMER) {
      return { ok: false, reason: 'user_ineligible' };
    }
    if (favourite === null) {
      return { ok: false, reason: 'not_favourite' };
    }
    if (facts.ownerIds.includes(hex)) {
      return { ok: false, reason: 'owner' };
    }
    if (openOrder !== null) {
      return { ok: false, reason: 'open_order' };
    }
    return { ok: true, locale: noticeLocale(user.preferences?.language) };
  }
}
