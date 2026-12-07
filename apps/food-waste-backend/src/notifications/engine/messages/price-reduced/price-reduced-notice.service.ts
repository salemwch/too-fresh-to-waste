import { NotificationTriggerName } from '@foodwaste/shared';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { Favorite, FavoriteDocument } from '../../../../favorites/schemas/favorite.schema';
import { Order, OrderDocument } from '../../../../orders/schemas/order.schema';
import { User, UserDocument } from '../../../../users/schemas/user.schema';
import {
  NotificationPreference,
  NotificationPreferenceDocument,
} from '../../../schemas/notification-preference.schema';
import { tunisDayOf } from '../../ledger/send-ledger';
import { NotificationEngine } from '../../notification-engine.service';
import { capFullOn } from '../../promotional-cap.service';
import type { EngineSettings } from '../../settings/engine-settings';
import { EngineSettingsService } from '../../settings/engine-settings.service';
import {
  liveShopFavouriteOf,
  openOrderOn,
  preferenceBlockOf,
  PUSH_PREFERENCE_FIELDS,
  type PushPreferences,
  RECIPIENT_ACCOUNT,
  targetsOf,
} from '../favorite-back/favorite-back-recipient.check';

import { PriceReducedFactsLoader } from './price-reduced-facts.loader';
import { checkPriceReducedOffer } from './price-reduced.handler';

/** Favourites read per page; each page is checked with one `$in` read per rule. */
export const PRICE_REDUCED_PAGE = 200;

export interface PriceReducedNoticeInput {
  offerId: Types.ObjectId;
  establishmentId: Types.ObjectId;
}

/**
 * Plans the "price reduced" notice of one offer for everyone who saved its
 * shop (`.claude/work/dynamic-pricing.md`). The dynamic-pricing sweep calls
 * it on the first drop of an offer's day; the engine's send key (type,
 * person, offer, Tunis day) makes a second call the same day plan no one
 * again, and a refused key is not counted.
 *
 * Nothing is planned when the offer itself cannot be announced now: the
 * same offer check dispatch makes (`checkPriceReducedOffer`: the switches,
 * the facts, the pickup cutoff). Then the shop's live favourites
 * (`liveShopFavouriteOf`), paged by `_id`, minus anyone dispatch would
 * refuse, by the favourite-back definitions: the shop's owners, not a
 * `RECIPIENT_ACCOUNT`, blocked by their own switches (`preferenceBlockOf`),
 * no device that may show it (`targetsOf`), an open order on the offer
 * (`openOrderOn`), or today's cap full (`capFullOn`). One `$in` read per
 * rule and page, never one per person. Dispatch re-checks all of it.
 */
@Injectable()
export class PriceReducedNoticeService {
  constructor(
    @InjectModel(Favorite.name) private readonly favoriteModel: Model<FavoriteDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(NotificationPreference.name)
    private readonly preferencesModel: Model<NotificationPreferenceDocument>,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    private readonly facts: PriceReducedFactsLoader,
    private readonly config: ConfigService,
    private readonly engineSettings: EngineSettingsService,
    private readonly engine: NotificationEngine,
  ) {}

  /** Throws when the settings or a read fail: whatever was planned before stays planned. */
  async planForOffer(
    input: PriceReducedNoticeInput,
    now: Date = new Date(),
  ): Promise<{ planned: number }> {
    const { settings } = await this.engineSettings.current();
    const offer = await checkPriceReducedOffer(
      this.facts,
      this.config,
      input.offerId.toHexString(),
      settings,
      now,
    );
    if (!offer.ok) {
      return { planned: 0 };
    }
    const { facts } = offer;
    // The facts name the offer's own shop: a caller's stale shop id tells no one.
    if (facts.shopId !== input.establishmentId.toHexString()) {
      return { planned: 0 };
    }
    let planned = 0;
    let after: Types.ObjectId | undefined;
    do {
      const page = await this.favoriteModel
        .find({
          ...liveShopFavouriteOf(input.establishmentId),
          ...(after !== undefined ? { _id: { $gt: after } } : {}),
        })
        .sort({ _id: 1 })
        .limit(PRICE_REDUCED_PAGE)
        .select('_id userId')
        .lean<{ _id: Types.ObjectId; userId: Types.ObjectId }[]>()
        .exec();
      const people = page
        .map(favourite => favourite.userId)
        .filter(id => !facts.ownerIds.includes(id.toHexString()));
      const reachable = await this.reachable(people, input.offerId, settings, now);
      for (const userId of reachable) {
        const result = await this.engine.plan(
          {
            type: NotificationTriggerName.PRICE_REDUCED,
            userId,
            offerId: input.offerId.toHexString(),
            dueAt: now,
          },
          now,
        );
        if (result.planned) {
          planned += 1;
        }
      }
      after = page.length === PRICE_REDUCED_PAGE ? page[page.length - 1]?._id : undefined;
    } while (after !== undefined);
    return { planned };
  }

  /** The people of one page dispatch would not refuse, in page order, as hex ids. */
  private async reachable(
    ids: readonly Types.ObjectId[],
    offerId: Types.ObjectId,
    settings: EngineSettings,
    now: Date,
  ): Promise<string[]> {
    if (ids.length === 0) {
      return [];
    }
    const people = { $in: [...ids] };
    const [users, preferences, capped, ordered] = await Promise.all([
      this.userModel
        .find({ _id: people, ...RECIPIENT_ACCOUNT })
        .select('_id')
        .lean<{ _id: Types.ObjectId }[]>()
        .exec(),
      this.preferencesModel
        .find({ userId: people })
        .select(`userId ${PUSH_PREFERENCE_FIELDS}`)
        .lean<(PushPreferences & { userId: Types.ObjectId })[]>()
        .exec(),
      this.preferencesModel
        .find({
          userId: people,
          ...capFullOn(tunisDayOf(now), settings.maxPromotionalPerDay),
        })
        .select('userId')
        .lean<{ userId: Types.ObjectId }[]>()
        .exec(),
      this.orderModel
        .find({ customerId: people, ...openOrderOn(offerId) })
        .select('customerId')
        .lean<{ customerId: Types.ObjectId }[]>()
        .exec(),
    ]);
    const hexes = (list: readonly Types.ObjectId[]) => new Set(list.map(id => id.toHexString()));
    const eligible = hexes(users.map(user => user._id));
    const open = hexes(
      preferences
        .filter(prefs => preferenceBlockOf(prefs) === null && targetsOf(prefs, now).kind === 'ok')
        .map(prefs => prefs.userId),
    );
    const refused = hexes([
      ...capped.map(prefs => prefs.userId),
      ...ordered.map(order => order.customerId),
    ]);
    return [...new Set(ids.map(id => id.toHexString()))].filter(
      id => eligible.has(id) && open.has(id) && !refused.has(id),
    );
  }
}
