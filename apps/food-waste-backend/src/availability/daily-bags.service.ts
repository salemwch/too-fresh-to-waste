import { DAY_FAILURE_CODES, type DayFailureCode } from '@foodwaste/shared';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types, type UpdateQuery } from 'mongoose';

import { appError, type AppErrorBody } from '../common/errors';
import type { EstablishmentViewer } from '../establishments/utils/establishment-visibility.util';
import {
  OffersService,
  type ListingDayOffer,
  type ListingPublication,
  type OfferViewer,
} from '../offers/offers.service';
import { Offer, OfferStatus, type OfferDocument } from '../offers/schemas/offer.schema';
import { isOwnerHoldRefusal } from '../offers/utils/publish-gate.util';
import { BagListingsService, type StoredBagListing } from './bag-listings.service';
import type { DailyBagDto } from './dto/daily-bag.dto';
import { BagListing, type BagListingDocument } from './schemas/bag-listing.schema';
import {
  DailyAvailability,
  type DailyAvailabilityDocument,
} from './schemas/daily-availability.schema';
import {
  dayActions,
  dayPlan,
  dayRefusal,
  pickupEndsAt,
  shopMoment,
  type DayAction,
  type DayPlan,
  type ShopMoment,
} from './utils/day-plan.util';
import { DAILY_BAG_MAX_ATTEMPTS } from './utils/daily-bag-sweep.util';
import { dayDynamicPricing } from './utils/dynamic-pricing.util';

/** A day's record as stored, read lean. */
interface StoredDay {
  _id: Types.ObjectId;
  listingId: Types.ObjectId;
  date: string;
  quantity?: number;
  skipped?: boolean;
  offerId?: Types.ObjectId;
  failure?: { code: DayFailureCode; at: Date };
}

/** The published offer's fields today's view shows, and its actions read (`dayActions`). */
interface DayOffer {
  _id: Types.ObjectId;
  status: OfferStatus;
  availableUntil?: Date;
  totalQuantity: number;
  reservedQuantity?: number;
  soldQuantity?: number;
}

/**
 * The day's failure once the automatic publication's tries are spent on
 * technical failures, or when the publication refused it for a reason the
 * shop cannot act on today (`refusalOf`).
 */
const PUBLISH_FAILED: DayFailureCode = 'DAILY_BAG_PUBLISH_FAILED';

/** Every code a day's failure may hold (`DAY_FAILURE_CODES`). */
const DAY_FAILURES: ReadonlySet<unknown> = new Set(DAY_FAILURE_CODES);

const DAY_OFFER_FIELDS = 'status availableUntil totalQuantity reservedQuantity soldQuantity';

/** A refusal the automatic publication records on the day without trying (`refuseOnSchedule`). */
export type ScheduledRefusal = Extract<DayFailureCode, 'DAILY_BAG_OWNER_INACTIVE'>;

/**
 * The failure the owner hold alone causes: the day is retried once the hold
 * lifts (`publishOnSchedule`), not left failed for the rest of the day.
 */
const OWNER_INACTIVE: DayFailureCode = 'DAILY_BAG_OWNER_INACTIVE';

/** The statuses in which a day's offer is on sale. */
const ON_SALE: ReadonlySet<unknown> = new Set([OfferStatus.ACTIVE, OfferStatus.SOLD_OUT]);

/**
 * Thrown inside the publication's transaction for a refusal of the
 * publication itself (the publish gate, the offer's own checks), so the
 * caller records `code` on the day once the transaction has rolled back,
 * and answers `refusal`.
 */
class PublicationRefused extends Error {
  constructor(
    readonly refusal: HttpException,
    readonly code: DayFailureCode,
  ) {
    super(code);
  }
}

/**
 * Today's Surprise Bags (`.claude/work/merchant-daily-availability.md`, One
 * bag, one day): what the shop sees and decides for each of its bags today,
 * and the one way a day goes on sale. Only the shop's staff acts, while
 * `FEATURE_DAILY_AVAILABILITY` is on (`BagListingsService.loadForStaff`).
 *
 * The day's record holds only what the shop decided (today's quantity, a
 * pause, the offer, the last refusal). Where the day stands is derived on
 * every read (`dayPlan`, with the offer's status once it has one), and
 * reading writes nothing. Every write before the bags go on sale is
 * conditional on no offer, so nothing changes a day once it is on sale.
 * A day keeps its one offer: cancelled, that same offer goes back on sale.
 */
@Injectable()
export class DailyBagsService {
  constructor(
    @InjectModel(DailyAvailability.name)
    private readonly dayModel: Model<DailyAvailabilityDocument>,
    @InjectModel(BagListing.name)
    private readonly bagListingModel: Model<BagListingDocument>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<OfferDocument>,
    private readonly listings: BagListingsService,
    private readonly offersService: OffersService,
  ) {}

  /** Each of the shop's bags today, in `BagListingsService.list`'s order. Reads only. */
  async today(establishmentId: string, actor: EstablishmentViewer): Promise<DailyBagDto[]> {
    const listings = await this.listings.listForStaff(establishmentId, actor);
    const now = shopMoment(new Date());
    const held = await this.offersService.isHeldForOwner(new Types.ObjectId(establishmentId));
    const days = await this.dayModel
      .find({ establishmentId: new Types.ObjectId(establishmentId), date: now.date })
      .lean<StoredDay[]>()
      .exec();
    const offerIds = days.flatMap(day => (day.offerId ? [day.offerId] : []));
    const offers =
      offerIds.length === 0
        ? []
        : await this.offerModel
            .find({ _id: { $in: offerIds } })
            .select(DAY_OFFER_FIELDS)
            .lean<DayOffer[]>()
            .exec();
    const dayOf = new Map(days.map(day => [String(day.listingId), day]));
    const offerOf = new Map(offers.map(offer => [String(offer._id), offer]));
    return listings.map(listing => {
      const day = dayOf.get(String(listing._id)) ?? null;
      const offer = day?.offerId ? offerOf.get(String(day.offerId)) : undefined;
      return toDailyBagView(listing, day, now, offer, held);
    });
  }

  /**
   * Today's number of bags. Before they go on sale it beats the week's, also
   * on a day the week leaves off. Once on sale it is the offer's total,
   * never below the bags customers booked or collected
   * (`OffersService.setListingOfferTotal`); until the pickup ends.
   *
   * @throws BadRequestException as `dayRefusal` for `quantity`; on sale,
   *         OFFER_QUANTITY_BELOW_COMMITTED and the offer status machine's refusals
   * @throws ConflictException DAILY_BAG_CHANGED, OFFER_CHANGED
   */
  async setQuantity(
    id: string,
    quantity: number,
    actor: EstablishmentViewer,
  ): Promise<DailyBagDto> {
    const { listing, now, day, offer } = await this.loadToday(id, actor);
    if (day?.offerId) {
      assertMay('quantity', listing, day, now, offer);
      await this.offersService.setListingOfferTotal(
        String(day.offerId),
        quantity,
        offerViewerOf(actor),
      );
      const onSale = await this.view(listing, now);
      return onSale;
    }
    const view = await this.decide(
      listing,
      now,
      day,
      offer,
      'quantity',
      {},
      {
        $set: { quantity },
      },
    );
    return view;
  }

  /**
   * Pauses the bag for today: nothing goes on sale from it today.
   *
   * @throws BadRequestException as `dayRefusal` for `pause`
   */
  async pause(id: string, actor: EstablishmentViewer): Promise<DailyBagDto> {
    const { listing, now, day, offer } = await this.loadToday(id, actor);
    const view = await this.decide(
      listing,
      now,
      day,
      offer,
      'pause',
      { skipped: { $ne: true } },
      { $set: { skipped: true } },
    );
    return view;
  }

  /**
   * Takes back today's pause: the day follows today's quantity or the week again.
   *
   * @throws BadRequestException as `dayRefusal` for `resume`
   */
  async resume(id: string, actor: EstablishmentViewer): Promise<DailyBagDto> {
    const { listing, now, day, offer } = await this.loadToday(id, actor);
    const view = await this.decide(
      listing,
      now,
      day,
      offer,
      'resume',
      { skipped: true },
      { $set: { skipped: false } },
    );
    return view;
  }

  /**
   * Puts today's bags on sale at once, any time before the pickup ends: the
   * shop's Yes, its Publish, and its Retry after a refusal. Today's quantity
   * if set, otherwise the week's (also on a day the week leaves off).
   *
   * One offer per bag per day: the day is judged again inside the
   * transaction that saves the offer and marks the day, so of two
   * publications at once one writes and the other (its write conflicting,
   * then retried) finds the day on sale. A day already on sale answers as it
   * is. A refusal of the publication itself (the shop not allowed to sell,
   * the offer's own checks) is recorded on the day before it is thrown, so
   * the day reads `failed` with its code until a publication succeeds.
   *
   * A day whose offer the shop cancelled goes back on sale as that same
   * offer (`reopen`), never a second one, while the offer's own window is
   * open, with the bag's photo as it is now; an offer that ended (expired)
   * answers as it is.
   *
   * @throws BadRequestException as `dayRefusal` for `publish`; reopening,
   *         OFFER_WINDOW_PASSED, OFFER_NO_BAGS_LEFT
   * @throws ForbiddenException the publish gate's codes; reopening, OFFER_SUSPENDED
   */
  async publish(id: string, actor: EstablishmentViewer): Promise<DailyBagDto> {
    const { listing, now, day, offer } = await this.loadToday(id, actor);
    if (!day?.offerId) {
      assertMay('publish', listing, day, now, offer);
      await this.ensureDay(listing, now.date);
      const publication = await this.publishInTransaction(listing._id, now, offerViewerOf(actor));
      if (publication) {
        await this.offersService.afterListingPublished(publication);
      }
    } else if (offer?.status === OfferStatus.CANCELLED) {
      assertMay('publish', listing, day, now, offer);
      await this.reopen(day.offerId, offerViewerOf(actor));
      // A photo set while the day was cancelled is the one back on sale.
      if (listing.image) {
        await this.offersService.showListingPhoto(listing._id, now.date, listing.image, actor);
      }
    }
    const view = await this.view(listing, now);
    return view;
  }

  /**
   * The sweep's automatic publication of an automatic bag at its sale time
   * (`DailyBagsSweepService`), as the shop's owner: the same transaction as
   * the shop's Publish (`publishInTransaction`), so the same checks, the same
   * one offer per bag per day, and a refusal recorded on the day the same
   * way (no automatic retry of a refusal: the day reads `failed`).
   *
   * A technical failure (anything but a refusal) is retried by the next
   * sweeps, at most `DAILY_BAG_MAX_ATTEMPTS` tries in all, each claimed on
   * the day (`autoAttempts`) before it runs; then the day is `failed` with
   * DAILY_BAG_PUBLISH_FAILED, and the shop's Retry publishes it. A day whose
   * tries are spent with no failure written (the last write failed too) is
   * marked failed by the next sweep. True when the bags went on sale.
   *
   * A day failed only by the owner hold (DAILY_BAG_OWNER_INACTIVE) is open
   * to it again: the sweep calls this only once the owner's account lets the
   * shop trade, so the bags go on sale the minute the hold lifts instead of
   * staying failed for the day.
   */
  async publishOnSchedule(
    listing: StoredBagListing,
    now: ShopMoment,
    owner: OfferViewer,
  ): Promise<boolean> {
    await this.ensureDay(listing, now.date);
    await this.letGoOfGoneOffer(await this.findDay(listing._id, now.date));
    const open = {
      listingId: listing._id,
      date: now.date,
      offerId: null,
      $or: [{ failure: null }, { 'failure.code': OWNER_INACTIVE }],
      skipped: { $ne: true },
    };
    const claimed = await this.dayModel
      .findOneAndUpdate(
        { ...open, autoAttempts: { $not: { $gte: DAILY_BAG_MAX_ATTEMPTS } } },
        { $inc: { autoAttempts: 1 } },
        { new: true, projection: { autoAttempts: 1 } },
      )
      .lean<{ autoAttempts: number }>()
      .exec();
    if (!claimed) {
      await this.markPublishFailed(open);
      return false;
    }
    try {
      const publication = await this.publishInTransaction(listing._id, now, owner);
      if (publication) {
        await this.offersService.afterListingPublished(publication);
      }
      return publication !== null;
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() < 500) {
        // Refused: recorded on the day when the publication itself refused,
        // or the day changed under the sweep (paused, published): nothing to retry.
        return false;
      }
      if (claimed.autoAttempts >= DAILY_BAG_MAX_ATTEMPTS) {
        await this.markPublishFailed(open);
      }
      throw error;
    }
  }

  /**
   * The automatic publication refused before it is tried, recorded on the
   * day as a publication's refusal is (`failed` with `code`, for the shop to
   * read and Retry): no try is spent. Written only to a day still off sale,
   * not paused and with no failure yet, so it is recorded once.
   */
  async refuseOnSchedule(
    listing: StoredBagListing,
    now: ShopMoment,
    code: ScheduledRefusal,
  ): Promise<void> {
    await this.ensureDay(listing, now.date);
    await this.letGoOfGoneOffer(await this.findDay(listing._id, now.date));
    await this.recordFailure(
      {
        listingId: listing._id,
        date: now.date,
        offerId: null,
        failure: null,
        skipped: { $ne: true },
      },
      code,
    );
  }

  /**
   * The day off sale with its automatic tries spent: failed, for the shop to
   * Retry. Written only to a day still off sale, with no failure, no pause
   * and every try used, so a publication or a refusal recorded meanwhile wins.
   */
  private async markPublishFailed(open: Record<string, unknown>): Promise<void> {
    await this.recordFailure(
      { ...open, autoAttempts: { $gte: DAILY_BAG_MAX_ATTEMPTS } },
      PUBLISH_FAILED,
    );
  }

  /**
   * Records `code` as the failure of the day `filter` matches: the one write
   * of a day's failure. It runs the schema's validators, so a code outside
   * `DAY_FAILURE_CODES` is refused by the database as well as by the type
   * (`DayFailure.code`'s enum; an update skips validators unless asked).
   */
  private async recordFailure(
    filter: Record<string, unknown>,
    code: DayFailureCode,
  ): Promise<void> {
    await this.dayModel
      .updateOne(filter, { $set: { failure: { code, at: new Date() } } }, { runValidators: true })
      .exec();
  }

  /**
   * Puts the day's cancelled offer back on sale: the same offer, through the
   * offer's own status change (`OffersService.updateStatus`), which judges
   * its window, the bags left and the shop, claims the shop and records the
   * reopening. Of two reopenings at once one writes; the other, told the
   * offer changed, finds it on sale and answers the day as it is, as a
   * second publication does. Any other change it lost to is the shop's to
   * know, and is thrown.
   */
  private async reopen(offerId: Types.ObjectId, actor: OfferViewer): Promise<void> {
    try {
      await this.offersService.updateStatus(String(offerId), OfferStatus.ACTIVE, actor);
    } catch (error) {
      if (
        codeOf(error) !== 'OFFER_CHANGED' ||
        !ON_SALE.has((await this.offerOf(offerId))?.status)
      ) {
        throw error;
      }
    }
  }

  /**
   * The publication's transaction. Null when the day was found on sale
   * already (another publication committed first).
   *
   * @throws PublicationRefused rewrapped: the refusal, after it is recorded
   */
  private async publishInTransaction(
    listingId: Types.ObjectId,
    now: ShopMoment,
    actor: OfferViewer,
  ): Promise<ListingPublication | null> {
    // The shop's owner hold as its owner's account says now, before the
    // transaction opens: its snapshot would not see a hold lifted after it
    // began (`OffersService.settleShopOwnerHold`).
    const shopOf = await this.bagListingModel
      .findById(listingId)
      .select('establishmentId')
      .lean<{ establishmentId: Types.ObjectId }>()
      .exec();
    if (shopOf) {
      await this.offersService.settleShopOwnerHold(shopOf.establishmentId);
    }
    try {
      const publication = await this.inTransaction(async session => {
        const listing = await this.bagListingModel
          .findById(listingId)
          .session(session)
          .lean<StoredBagListing>()
          .exec();
        if (!listing) {
          throw new NotFoundException(appError('DAILY_BAG_NOT_FOUND'));
        }
        const day = await this.findDay(listingId, now.date, session);
        if (day?.offerId) {
          return null;
        }
        // No offer yet: the check above returned for a day that has one.
        const plan = assertMay('publish', listing, day, now, null);
        const offer = listingDayOffer(listing, now.date, plan);
        // Judged on the clock now, not the run's: a run that read 23:59 may
        // write after a pickup that ended at midnight.
        if (offer.availableUntil.getTime() <= Date.now()) {
          throw new PublicationRefused(
            new BadRequestException(appError('DAILY_BAG_WINDOW_OVER')),
            'DAILY_BAG_WINDOW_OVER',
          );
        }
        let published: ListingPublication;
        try {
          published = await this.offersService.publishFromListing(offer, actor, session);
        } catch (error) {
          throw refusalOf(error) ?? error;
        }
        await this.dayModel
          .updateOne(
            { listingId, date: now.date, offerId: null },
            { $set: { offerId: published.offerId }, $unset: { failure: '' } },
            { session },
          )
          .exec();
        return published;
      });
      return publication;
    } catch (error) {
      if (!(error instanceof PublicationRefused)) {
        throw error;
      }
      await this.recordFailure({ listingId, date: now.date, offerId: null }, error.code);
      throw error.refusal;
    }
  }

  /**
   * The bag `id` for its shop's staff (`BagListingsService.loadForStaff`),
   * the shop's moment now, and the day's record and offer as read.
   */
  private async loadToday(
    id: string,
    actor: EstablishmentViewer,
  ): Promise<{
    listing: StoredBagListing;
    now: ShopMoment;
    day: StoredDay | null;
    offer: DayOffer | null;
  }> {
    const listing = await this.listings.loadForStaff(id, actor);
    const now = shopMoment(new Date());
    const found = await this.findDay(listing._id, now.date);
    const offer = found?.offerId ? await this.offerOf(found.offerId) : null;
    const day = offer ? found : await this.letGoOfGoneOffer(found);
    return { listing, now, day, offer };
  }

  /**
   * The day with no pointer to an offer that is gone (deleted without
   * letting go of its day: older data, or a write by hand): a deletion lets
   * go of the day, so it takes the shop's decisions and a new publication
   * again. Only that same pointer is dropped, so a publication that
   * committed meanwhile keeps its own; a deleted offer never comes back
   * (`OFFER_RESTORE_DAILY_BAG`). The day as it is when its offer is live or
   * it has none.
   */
  private async letGoOfGoneOffer(day: StoredDay | null): Promise<StoredDay | null> {
    if (!day?.offerId || (await this.offerOf(day.offerId))) {
      return day;
    }
    await this.dayModel
      .updateOne({ _id: day._id, offerId: day.offerId }, { $unset: { offerId: '' } })
      .exec();
    const { offerId: _gone, ...released } = day;
    return released;
  }

  /**
   * One of the shop's decisions before the bags go on sale: judged on the
   * day as read (`day`), then written only to a day still off sale and
   * still in the state judged (`judged`). When that write finds the day
   * changed, the day is judged again and the caller told why; if it would
   * now be allowed, DAILY_BAG_CHANGED.
   */
  private async decide(
    listing: StoredBagListing,
    now: ShopMoment,
    day: StoredDay | null,
    offer: DayOffer | null,
    action: DayAction,
    judged: Record<string, unknown>,
    update: UpdateQuery<DailyAvailabilityDocument>,
  ): Promise<DailyBagDto> {
    assertMay(action, listing, day, now, offer);
    await this.ensureDay(listing, now.date);
    const written = await this.dayModel
      .updateOne({ listingId: listing._id, date: now.date, offerId: null, ...judged }, update)
      .exec();
    if (written.matchedCount === 0) {
      const changed = await this.findDay(listing._id, now.date);
      const itsOffer = changed?.offerId ? await this.offerOf(changed.offerId) : null;
      assertMay(action, listing, changed, now, itsOffer);
      throw new ConflictException(appError('DAILY_BAG_CHANGED'));
    }
    const view = await this.view(listing, now);
    return view;
  }

  /** Today's view of one bag, read after a decision. */
  private async view(listing: StoredBagListing, now: ShopMoment): Promise<DailyBagDto> {
    const day = await this.findDay(listing._id, now.date);
    const offer = day?.offerId ? await this.offerOf(day.offerId) : null;
    const held = await this.offersService.isHeldForOwner(listing.establishmentId);
    return toDailyBagView(listing, day, now, offer ?? undefined, held);
  }

  /** A day's offer as today's view shows it; null when it is gone. */
  private async offerOf(offerId: Types.ObjectId): Promise<DayOffer | null> {
    const offer = await this.offerModel
      .findById(offerId)
      .select(DAY_OFFER_FIELDS)
      .lean<DayOffer>()
      .exec();
    return offer;
  }

  private async findDay(
    listingId: Types.ObjectId,
    date: string,
    session?: ClientSession,
  ): Promise<StoredDay | null> {
    const day = await this.dayModel
      .findOne({ listingId, date })
      .session(session ?? null)
      .lean<StoredDay>()
      .exec();
    return day;
  }

  /**
   * The day's record, created empty the first time the shop (or the sweep)
   * acts on the day. Two first actions at once create one (the unique index,
   * and the server retries the upsert that loses).
   */
  async ensureDay(
    listing: Pick<StoredBagListing, '_id' | 'establishmentId'>,
    date: string,
  ): Promise<void> {
    await this.dayModel
      .updateOne(
        { listingId: listing._id, date },
        { $setOnInsert: { establishmentId: listing.establishmentId } },
        { upsert: true },
      )
      .exec();
  }

  private async inTransaction<T>(work: (session: ClientSession) => Promise<T>): Promise<T> {
    const session = await this.dayModel.db.startSession();
    try {
      // Driver 6 resolves withTransaction with the callback's value.
      const result = await session.withTransaction(async () => {
        const value = await work(session);
        return value;
      });
      return result;
    } finally {
      await session.endSession();
    }
  }
}

/** The caller as the offers service judges one (`OfferViewer`). */
function offerViewerOf(actor: EstablishmentViewer): OfferViewer {
  return {
    userId: actor.userId,
    role: actor.role,
    ...(actor.assignedEstablishmentId && {
      assignedEstablishmentId: actor.assignedEstablishmentId,
    }),
  };
}

/**
 * Today's plan for the day, when `action` may be done to it.
 *
 * @throws BadRequestException as `dayRefusal`
 */
function assertMay(
  action: DayAction,
  listing: StoredBagListing,
  day: StoredDay | null,
  now: ShopMoment,
  offer: DayOffer | null,
): DayPlan {
  const plan = dayPlan(listing, day, now, offer);
  const refusal = dayRefusal(action, plan, listing);
  if (refusal) {
    throw new BadRequestException(appError(refusal));
  }
  return plan;
}

/**
 * The offer a publishable day puts on sale. A publishable day's listing is
 * complete (`dayRefusal` refused any other), so the parts read here are all
 * there; the check below only satisfies the types.
 *
 * @throws BadRequestException DAILY_BAG_SETUP_NEEDED (unreachable after `dayRefusal`)
 */
function listingDayOffer(listing: StoredBagListing, date: string, plan: DayPlan): ListingDayOffer {
  const { name, description, pricing, pickupWindow } = listing;
  if (!name || !description || !pricing || !pickupWindow || plan.quantity === null) {
    throw new BadRequestException(appError('DAILY_BAG_SETUP_NEEDED'));
  }
  const dynamicPricing = dayDynamicPricing(pricing, listing.dynamicPricing);
  return {
    listingId: listing._id,
    availabilityDate: date,
    establishmentId: listing.establishmentId,
    title: name,
    description,
    categories: listing.categories ?? [],
    images: listing.image ? [listing.image] : [],
    pricing: { originalPrice: pricing.originalPrice, discountedPrice: pricing.discountedPrice },
    totalQuantity: plan.quantity,
    pickupTimeSlots: [{ startTime: pickupWindow.start, endTime: pickupWindow.end }],
    availableUntil: pickupEndsAt(date, pickupWindow),
    ...(dynamicPricing && { dynamicPricing }),
  };
}

/**
 * A refusal of the publication (a 4xx), to record on the day; null for
 * anything else (a technical failure, retried). The day keeps only a code
 * the shop is told (`DAY_FAILURE_CODES`): a publish gate refusal as itself,
 * any other (a code the shop cannot act on today, or none) as
 * DAILY_BAG_PUBLISH_FAILED, for the shop to Retry. The caller is still
 * answered the refusal itself, except the owner hold's, answered as the
 * code it records (DAILY_BAG_OWNER_INACTIVE).
 */
function refusalOf(error: unknown): PublicationRefused | null {
  if (!(error instanceof HttpException) || error.getStatus() >= 500) {
    return null;
  }
  if (isOwnerHoldRefusal(error)) {
    // The owner hold (`ownerHoldRefusal`): the day and the shop are told the
    // hold's own reason, which says what lifts it.
    return new PublicationRefused(new ForbiddenException(appError(OWNER_INACTIVE)), OWNER_INACTIVE);
  }
  const code = codeOf(error);
  return new PublicationRefused(error, isDayFailure(code) ? code : PUBLISH_FAILED);
}

function isDayFailure(code: unknown): code is DayFailureCode {
  return DAY_FAILURES.has(code);
}

/** The code an `HttpException` answers with; undefined for anything else. */
function codeOf(error: unknown): unknown {
  if (!(error instanceof HttpException)) {
    return undefined;
  }
  const body = error.getResponse() as Partial<AppErrorBody> | string;
  return typeof body === 'object' ? body.code : undefined;
}

/** One bag today, as the routes answer it. */
function toDailyBagView(
  listing: StoredBagListing,
  day: StoredDay | null,
  now: ShopMoment,
  offer: DayOffer | undefined,
  held: boolean,
): DailyBagDto {
  const plan = dayPlan(listing, day, now, offer ?? null);
  // On sale, today's number is the offer's.
  const quantity = offer ? offer.totalQuantity : plan.quantity;
  return {
    listingId: String(listing._id),
    ...(listing.name !== undefined && { name: listing.name }),
    ...(listing.image !== undefined && { image: listing.image }),
    date: now.date,
    state: plan.state,
    actions: dayActions(plan, listing, offer ?? null, held),
    ...(quantity !== null && { quantity }),
    autoPublish: listing.autoPublish === true,
    ...(listing.saleTime !== undefined && { saleTime: listing.saleTime }),
    ...(listing.pickupWindow && {
      pickupWindow: { start: listing.pickupWindow.start, end: listing.pickupWindow.end },
    }),
    ...(day?.failure && {
      failure: { code: day.failure.code, at: new Date(day.failure.at).toISOString() },
    }),
    ...(offer && {
      offer: {
        id: String(offer._id),
        status: offer.status,
        totalQuantity: offer.totalQuantity,
        reservedQuantity: offer.reservedQuantity ?? 0,
        soldQuantity: offer.soldQuantity ?? 0,
      },
    }),
  };
}
