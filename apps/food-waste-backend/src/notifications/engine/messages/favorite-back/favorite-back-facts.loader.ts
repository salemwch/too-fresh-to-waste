import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  Establishment,
  EstablishmentDocument,
} from '../../../../establishments/schemas/establishment.schema';
import { Offer, OfferDocument } from '../../../../offers/schemas/offer.schema';
import { ORDERABLE_FIELDS } from '../../../../offers/utils/orderable.util';

import { type FactsResult, type FactsSource, favoriteBackFactsOf } from './favorite-back.facts';

const OFFER_FIELDS = `${ORDERABLE_FIELDS} title pricing establishmentId merchantId isDeleted`;
const SHOP_FIELDS = 'name type status isActive isDeleted ownerId';

/** The offer and its shop, read fresh for one dispatch (two lean reads by id). */
@Injectable()
export class FavoriteBackFactsLoader {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<OfferDocument>,
    @InjectModel(Establishment.name)
    private readonly establishmentModel: Model<EstablishmentDocument>,
  ) {}

  /** The two reads, nothing judged: an id that is not an ObjectId reads as no offer. */
  async source(offerId: string): Promise<FactsSource> {
    if (!Types.ObjectId.isValid(offerId)) {
      return { offer: null, establishment: null };
    }
    const offer = await this.offerModel
      .findById(offerId)
      .select(OFFER_FIELDS)
      .lean<Record<string, unknown>>()
      .exec();
    const shopId = offer?.['establishmentId'];
    const establishment =
      shopId instanceof Types.ObjectId
        ? await this.establishmentModel
            .findById(shopId)
            .select(SHOP_FIELDS)
            .lean<Record<string, unknown>>()
            .exec()
        : null;
    const source: FactsSource = { offer, establishment };
    return source;
  }

  async load(offerId: string, now: Date): Promise<FactsResult> {
    const result = favoriteBackFactsOf(await this.source(offerId), now);
    return result;
  }
}
