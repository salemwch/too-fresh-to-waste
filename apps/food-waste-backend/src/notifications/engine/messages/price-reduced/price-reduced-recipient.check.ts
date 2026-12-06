import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { Favorite, FavoriteDocument } from '../../../../favorites/schemas/favorite.schema';
import { Order, OrderDocument } from '../../../../orders/schemas/order.schema';
import { User, UserDocument } from '../../../../users/schemas/user.schema';
import {
  recipientVerdict,
  type RecipientResult,
  savedShopFavouriteOf,
} from '../favorite-back/favorite-back-recipient.check';

import type { PriceReducedFacts } from './price-reduced.facts';

/**
 * Whether this person should hear that a bag at a shop they saved costs less,
 * read at dispatch: the favourite-back rules (`recipientVerdict`: an ACTIVE
 * consumer, the favourite saved and not muted, not the shop's owner, no open
 * order on this offer), with the shop's favourite in place of the offer's.
 */
@Injectable()
export class PriceReducedRecipientCheck {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Favorite.name) private readonly favoriteModel: Model<FavoriteDocument>,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
  ) {}

  async check(userId: string, facts: PriceReducedFacts): Promise<RecipientResult> {
    const shop = new Types.ObjectId(facts.shopId);
    const verdict = await recipientVerdict(
      { user: this.userModel, favorite: this.favoriteModel, order: this.orderModel },
      userId,
      {
        offerId: facts.offerId,
        ownerIds: facts.ownerIds,
        // The shop's favourite, whatever the offer: `savedShopFavouriteOf` keys on the shop id.
        favourite: () => savedShopFavouriteOf(shop),
      },
    );
    return verdict;
  }
}
