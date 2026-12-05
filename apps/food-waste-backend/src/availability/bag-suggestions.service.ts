import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import type { EstablishmentViewer } from '../establishments/utils/establishment-visibility.util';
import { Offer, OfferStatus, OfferType, type OfferDocument } from '../offers/schemas/offer.schema';
import { BagListingsService, type StoredBagListing } from './bag-listings.service';
import {
  BagSuggestionDismissal,
  type BagSuggestionDismissalDocument,
} from './schemas/bag-suggestion-dismissal.schema';
import {
  BAG_SUGGESTION_DISMISS_DAYS,
  bagSuggestionsOf,
  lookbackStart,
  normalizedName,
  type BagSuggestion,
  type HandOffer,
} from './utils/bag-suggestion.util';

/** What `bagSuggestionsOf` reads of an offer. */
const HAND_OFFER_FIELDS =
  'title description items categories pricing totalQuantity pickupTimeSlots availableFrom';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Daily bag suggestions (less-work idea 3, owner answers 2026-12-04): the
 * same Surprise Bag offer made by hand on 3 consecutive Tunis days is
 * suggested as a daily bag, prefilled. Accepting it is the normal
 * `POST /establishments/:id/bag-listings`; "Not now" is stored for the shop,
 * so it holds on every device, for `BAG_SUGGESTION_DISMISS_DAYS`. Only the
 * shop's staff, while `FEATURE_DAILY_AVAILABILITY` is on
 * (`BagListingsService.listForStaff`).
 */
@Injectable()
export class BagSuggestionsService {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<OfferDocument>,
    @InjectModel(BagSuggestionDismissal.name)
    private readonly dismissalModel: Model<BagSuggestionDismissalDocument>,
    private readonly listings: BagListingsService,
  ) {}

  /** The shop's suggestions now. Reads only. */
  async suggestions(establishmentId: string, actor: EstablishmentViewer): Promise<BagSuggestion[]> {
    const listings = await this.listings.listForStaff(establishmentId, actor);
    const current = await this.current(establishmentId, listings, new Date());
    return current;
  }

  /**
   * "Not now": the suggestion stays hidden for the shop until
   * `BAG_SUGGESTION_DISMISS_DAYS` from now. A key the shop is not shown
   * stores nothing. Answers the suggestions left.
   */
  async dismiss(
    establishmentId: string,
    key: string,
    actor: EstablishmentViewer,
  ): Promise<BagSuggestion[]> {
    const listings = await this.listings.listForStaff(establishmentId, actor);
    const now = new Date();
    const current = await this.current(establishmentId, listings, now);
    if (current.some(suggestion => suggestion.key === key)) {
      await this.dismissalModel
        .updateOne(
          { establishmentId: new Types.ObjectId(establishmentId), key },
          {
            $set: {
              until: new Date(now.getTime() + BAG_SUGGESTION_DISMISS_DAYS * DAY_MS),
              dismissedBy: new Types.ObjectId(actor.userId),
            },
          },
          { upsert: true },
        )
        .exec();
    }
    return current.filter(suggestion => suggestion.key !== key);
  }

  private async current(
    establishmentId: string,
    listings: readonly StoredBagListing[],
    now: Date,
  ): Promise<BagSuggestion[]> {
    const shopId = new Types.ObjectId(establishmentId);
    const [offers, dismissals] = await Promise.all([
      this.offerModel
        .find({
          establishmentId: shopId,
          type: OfferType.SURPRISE_BAG,
          // Made by hand: a bag listing's own offers carry its id.
          listingId: null,
          // Put on sale at least once.
          publishedAt: { $ne: null },
          status: { $ne: OfferStatus.DRAFT },
          availableFrom: { $gte: lookbackStart(now) },
        })
        .select(HAND_OFFER_FIELDS)
        .lean<HandOffer[]>()
        .exec(),
      this.dismissalModel
        .find({ establishmentId: shopId, until: { $gt: now } })
        .select('key')
        .lean<Array<{ key: string }>>()
        .exec(),
    ]);
    const coveredNames = new Set(
      listings
        .filter(listing => listing.status === 'active' && typeof listing.name === 'string')
        .map(listing => normalizedName(listing.name ?? '')),
    );
    return bagSuggestionsOf(offers, {
      now,
      coveredNames,
      dismissed: new Set(dismissals.map(dismissal => dismissal.key)),
    });
  }
}
