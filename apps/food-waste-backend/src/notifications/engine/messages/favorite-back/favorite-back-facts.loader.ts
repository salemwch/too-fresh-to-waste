import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  Establishment,
  EstablishmentDocument,
} from '../../../../establishments/schemas/establishment.schema';
import { Offer, OfferDocument } from '../../../../offers/schemas/offer.schema';
import { ORDERABLE_FIELDS } from '../../../../offers/utils/orderable.util';
import { readOfferSource } from '../offer-source';

import { type FactsResult, type FactsSource, favoriteBackFactsOf } from './favorite-back.facts';

const OFFER_FIELDS = `${ORDERABLE_FIELDS} title pricing establishmentId merchantId isDeleted`;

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
    const source = await readOfferSource(
      { offer: this.offerModel, establishment: this.establishmentModel },
      offerId,
      OFFER_FIELDS,
    );
    return source;
  }

  async load(offerId: string, now: Date): Promise<FactsResult> {
    const result = favoriteBackFactsOf(await this.source(offerId), now);
    return result;
  }
}
