import type { ClientSession, Model, Types } from 'mongoose';

import { OfferStatus, type OfferDocument } from '../schemas/offer.schema';

/** A status move the stock sync made: the offer, where it went, and the bags left. */
export type SoldOutTransition = { offerId: Types.ObjectId; to: OfferStatus; available: number };

/**
 * ACTIVE -> SOLD_OUT when nothing is left, SOLD_OUT -> ACTIVE when stock comes
 * back. Mongoose pre-save hooks do not run for findByIdAndUpdate, so this must
 * follow every write that changes availability: an order reserving bags
 * (`OrdersService.create`), an order's reservation ending
 * (`orders/utils/offer-inventory.util.ts`), a new total quantity
 * (`OffersService.update`, which first judges the move `stockStatusTarget`
 * names through the status machine) and an administrator's reservation
 * (`OffersService.reserveQuantity`, `cancelReservation`). The one rule
 * for all of them: a second copy drifts. Pass the offers as that write left them, and the write's session,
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
    const to = stockStatusTarget(offer.status, available);
    if (to) {
      await offerModel.findByIdAndUpdate(offer._id, { status: to }, options);
      transitions.push({ offerId: offer._id as Types.ObjectId, to, available });
    }
  }
  return transitions;
}

/**
 * The status the stock sync moves an offer in `status` with `available`
 * bags left to: SOLD_OUT for an ACTIVE one with none, ACTIVE for a SOLD_OUT
 * one with some, otherwise null (no move).
 */
export function stockStatusTarget(status: unknown, available: number): OfferStatus | null {
  if (available <= 0 && status === OfferStatus.ACTIVE) {
    return OfferStatus.SOLD_OUT;
  }
  if (available > 0 && status === OfferStatus.SOLD_OUT) {
    return OfferStatus.ACTIVE;
  }
  return null;
}
