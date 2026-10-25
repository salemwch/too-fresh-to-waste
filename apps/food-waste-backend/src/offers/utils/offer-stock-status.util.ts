import type { ClientSession, Model, Types } from 'mongoose';

import { OfferStatus, type OfferDocument } from '../schemas/offer.schema';

/** A status move the stock sync made: the offer, where it went, and the bags left. */
export type SoldOutTransition = { offerId: Types.ObjectId; to: OfferStatus; available: number };

/**
 * ACTIVE -> SOLD_OUT when nothing is left, SOLD_OUT -> ACTIVE when stock comes
 * back. Mongoose pre-save hooks do not run for findByIdAndUpdate, so this must
 * follow every write that changes availability: an order reserving bags
 * (`OrdersService.create`), an order's reservation ending
 * (`orders/utils/offer-inventory.util.ts`) and a new total quantity
 * (`OffersService.update`). The one rule for all of them: a second copy
 * drifts. Pass the offers as that write left them, and the write's session,
 * so the status is judged on the counts written. One write at a time: a
 * transaction's operations share one session.
 */
export async function syncSoldOutStatus(
  offerModel: Model<OfferDocument>,
  offers: readonly (OfferDocument | null)[],
  session?: ClientSession,
): Promise<SoldOutTransition[]> {
  const transitions: SoldOutTransition[] = [];
  const options = session ? { session } : {};
  for (const offer of offers) {
    if (!offer) {
      continue;
    }
    const available = offer.totalQuantity - offer.reservedQuantity - offer.soldQuantity;
    const to =
      available <= 0 && offer.status === OfferStatus.ACTIVE
        ? OfferStatus.SOLD_OUT
        : available > 0 && offer.status === OfferStatus.SOLD_OUT
          ? OfferStatus.ACTIVE
          : null;
    if (to) {
      await offerModel.findByIdAndUpdate(offer._id, { status: to }, options);
      transitions.push({ offerId: offer._id as Types.ObjectId, to, available });
    }
  }
  return transitions;
}
