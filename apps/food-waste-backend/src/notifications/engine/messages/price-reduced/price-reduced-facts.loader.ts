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

import { priceReducedFactsOf, type PriceReducedFactsResult } from './price-reduced.facts';

const OFFER_FIELDS = `${ORDERABLE_FIELDS} title pricing establishmentId merchantId isDeleted dynamicPricing.startPrice dynamicPricing.stoppedAt`;

/** The offer and its shop, read fresh for one price-reduced dispatch (two lean reads by id). */
@Injectable()
export class PriceReducedFactsLoader {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<OfferDocument>,
    @InjectModel(Establishment.name)
    private readonly establishmentModel: Model<EstablishmentDocument>,
  ) {}

  async load(offerId: string, now: Date): Promise<PriceReducedFactsResult> {
    const source = await readOfferSource(
      { offer: this.offerModel, establishment: this.establishmentModel },
      offerId,
      OFFER_FIELDS,
    );
    return priceReducedFactsOf(source, now);
  }
}
