import { Types, type Model } from 'mongoose';

import type { EstablishmentDocument } from '../../../establishments/schemas/establishment.schema';
import type { OfferDocument } from '../../../offers/schemas/offer.schema';

/** The two lean reads a message's facts are built from; anything in them may be missing or malformed. */
export interface OfferSource {
  offer: Record<string, unknown> | null;
  establishment: Record<string, unknown> | null;
}

/** The shop fields every offer message reads (name, kind, whether it may be advertised, its owner). */
export const SHOP_SOURCE_FIELDS = 'name type status isActive isDeleted ownerId';

/**
 * The offer and its shop, read fresh for one dispatch: two lean reads by id,
 * nothing judged. An id that is not an ObjectId reads as no offer. Each
 * message type names the offer fields it needs.
 */
export async function readOfferSource(
  models: { offer: Model<OfferDocument>; establishment: Model<EstablishmentDocument> },
  offerId: string,
  offerFields: string,
): Promise<OfferSource> {
  if (!Types.ObjectId.isValid(offerId)) {
    return { offer: null, establishment: null };
  }
  const offer = await models.offer
    .findById(offerId)
    .select(offerFields)
    .lean<Record<string, unknown>>()
    .exec();
  const shopId = offer?.['establishmentId'];
  const establishment =
    shopId instanceof Types.ObjectId
      ? await models.establishment
          .findById(shopId)
          .select(SHOP_SOURCE_FIELDS)
          .lean<Record<string, unknown>>()
          .exec()
      : null;
  return { offer, establishment };
}
