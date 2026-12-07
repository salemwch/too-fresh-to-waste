import { dynamicPricingStep, millimesOf } from '@foodwaste/shared';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { FeatureFlag, isFeatureEnabled } from '../app-config/feature-flags';
import { tunisDayOf } from '../notifications/engine/ledger/send-ledger';
import { PriceReducedNoticeService } from '../notifications/engine/messages/price-reduced/price-reduced-notice.service';
import { OffersService } from '../offers/offers.service';
import { Offer, OfferStatus, type OfferDocument } from '../offers/schemas/offer.schema';

/** A day offer as the sweep reads it. */
interface PricedOffer {
  _id: Types.ObjectId;
  establishmentId: Types.ObjectId;
  availabilityDate?: string;
  availableFrom: Date;
  availableUntil: Date;
  totalQuantity: number;
  reservedQuantity?: number;
  soldQuantity?: number;
  pricing: { originalPrice: number; discountedPrice: number };
  dynamicPricing: { levels: number[]; level: number; checkpoint: number };
}

const PRICED_OFFER_FIELDS =
  'establishmentId availabilityDate availableFrom availableUntil totalQuantity reservedQuantity soldQuantity pricing dynamicPricing';

/** What one run did, for the log. */
export interface DynamicPricingSummary {
  /** Fifths judged and written, whether or not the price moved. */
  judged: number;
  /** Of those, the ones that lowered the price. */
  lowered: number;
  /** Offers whose "Price reduced" notice this run claimed and planned. */
  noticed: number;
}

/**
 * Dynamic pricing of daily Surprise Bags (`.claude/work/dynamic-pricing.md`),
 * every five minutes (`DynamicPricingSweepTask`), while
 * `FEATURE_DAILY_AVAILABILITY` is on. For each ACTIVE day offer that carries
 * dynamic pricing, not stopped by a price set by hand and still in its window,
 * the next fifth of the window is judged (`dynamicPricingStep`): one level
 * down when bookings are behind pace, otherwise the same level; never up. The
 * write is guarded on what was read (`OffersService.writeDynamicPricingStep`),
 * so a run overlapping another, or a booking or a price set by hand landing
 * meanwhile, never steps twice nor overwrites. Each offer is handled on its
 * own, so one failing does not stop the rest.
 */
@Injectable()
export class DynamicPricingService {
  private readonly logger = new Logger(DynamicPricingService.name);

  constructor(
    @InjectModel(Offer.name)
    private readonly offerModel: Model<OfferDocument>,
    private readonly offersService: OffersService,
    private readonly configService: ConfigService,
    private readonly priceReducedNotice: PriceReducedNoticeService,
  ) {}

  /** One run, at `now`. Reads and writes nothing while the feature is off. */
  async run(now: Date = new Date()): Promise<DynamicPricingSummary> {
    const summary: DynamicPricingSummary = { judged: 0, lowered: 0, noticed: 0 };
    if (!isFeatureEnabled(this.configService, FeatureFlag.DAILY_AVAILABILITY)) {
      return summary;
    }
    // `offers_dynamic_pricing_sweep`; a deleted offer is hidden by the Offer model's find hook.
    const offers = await this.offerModel
      .find({
        status: OfferStatus.ACTIVE,
        availableUntil: { $gt: now },
        'dynamicPricing.startPrice': { $exists: true },
        'dynamicPricing.stoppedAt': { $exists: false },
      })
      .select(PRICED_OFFER_FIELDS)
      .lean<PricedOffer[]>()
      .exec();
    for (const offer of offers) {
      try {
        const lowered = await this.judge(offer, now);
        if (lowered !== null) {
          summary.judged += 1;
          summary.lowered += lowered ? 1 : 0;
        }
        if (lowered === true && (await this.notifyPriceReduced(offer, now))) {
          summary.noticed += 1;
        }
      } catch (error) {
        this.logger.error(
          `Dynamic pricing failed for offer ${String(offer._id)}: ${(error as Error).message}`,
          (error as Error).stack,
        );
      }
    }
    return summary;
  }

  /** One offer's fifth: null when nothing was due or written, else whether the price went down. */
  private async judge(offer: PricedOffer, now: Date): Promise<boolean | null> {
    const { levels, level, checkpoint } = offer.dynamicPricing;
    const step = dynamicPricingStep({
      level,
      checkpoint,
      from: new Date(offer.availableFrom),
      until: new Date(offer.availableUntil),
      now,
      total: offer.totalQuantity,
      booked: (offer.reservedQuantity ?? 0) + (offer.soldQuantity ?? 0),
    });
    const price = levels[step?.level ?? level];
    if (step === null || price === undefined) {
      return null;
    }
    const written = await this.offersService.writeDynamicPricingStep(
      offer._id,
      {
        level,
        checkpoint,
        price: offer.pricing.discountedPrice,
        stock: {
          totalQuantity: offer.totalQuantity,
          reservedQuantity: offer.reservedQuantity,
          soldQuantity: offer.soldQuantity,
        },
      },
      { ...step, price, originalPrice: offer.pricing.originalPrice },
    );
    if (!written) {
      return null;
    }
    // Judged on the price, not the level: a level held at the price before it
    // (`dynamicPriceLevels` "held") moves the level and leaves the price.
    return millimesOf(price) < millimesOf(offer.pricing.discountedPrice);
  }

  /**
   * The "Price reduced" notice of a drop just written: at most once per offer
   * per Tunis day (owner, 2026-12-06). The day is claimed on the offer first
   * (compare-and-set on `dynamicPricing.noticeDate`), so a later drop the same
   * day, or a sweep overlapping this one, plans nothing; the engine's send key
   * (type, person, offer, day) would refuse a second send anyway. Claimed
   * before planning: a planning failure loses that day's notice rather than
   * risking it twice, as the daily-bag alerts do. Returns whether it planned
   * the notice for anyone.
   */
  private async notifyPriceReduced(offer: PricedOffer, now: Date): Promise<boolean> {
    const day = tunisDayOf(now);
    const claim = await this.offerModel
      .updateOne(
        { _id: offer._id, 'dynamicPricing.noticeDate': { $ne: day } },
        { $set: { 'dynamicPricing.noticeDate': day } },
      )
      .exec();
    if (claim.modifiedCount === 0) {
      return false;
    }
    try {
      const { planned } = await this.priceReducedNotice.planForOffer(
        { offerId: offer._id, establishmentId: offer.establishmentId },
        now,
      );
      return planned > 0;
    } catch (error) {
      this.logger.error(
        `Price reduced notice failed for offer ${String(offer._id)}: ${(error as Error).message}`,
        (error as Error).stack,
      );
      return false;
    }
  }
}
