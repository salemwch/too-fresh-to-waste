import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { FeatureFlag, isFeatureEnabled } from '../app-config/feature-flags';
import { appError } from '../common/errors';
import { EstablishmentsService } from '../establishments/establishments.service';
import type { EstablishmentViewer } from '../establishments/utils/establishment-visibility.util';
import { OffersService } from '../offers/offers.service';
import { validatedOfferPricing } from '../offers/utils/offer-pricing.util';
import { pickupMinutes } from '../offers/utils/pickup-time.util';
import type {
  BagListingDto,
  CreateBagListingDto,
  UpdateBagListingDto,
} from './dto/bag-listing.dto';
import {
  BagListing,
  type BagListingDocument,
  type BagPickupWindow,
  type BagPricing,
  type BagValuePromise,
  type BagWeek,
} from './schemas/bag-listing.schema';
import {
  missingSetup,
  saleBeforePickupEnds,
  setupRefusal,
  type BagListingStatus,
} from './utils/bag-listing-setup.util';
import { shopMoment } from './utils/day-plan.util';
import {
  assertDynamicPricingFits,
  DYNAMIC_PRICING_OFF,
  type DynamicPricingSetting,
} from './utils/dynamic-pricing.util';

/** A listing as stored, read lean. */
export interface StoredBagListing {
  _id: Types.ObjectId;
  establishmentId: Types.ObjectId;
  name?: string;
  description?: string;
  categories?: string[];
  pricing?: BagPricing;
  valuePromise?: BagValuePromise;
  image?: string;
  pickupWindow?: BagPickupWindow;
  saleTime?: string;
  weekly?: BagWeek;
  autoPublish?: boolean;
  dynamicPricing?: DynamicPricingSetting;
  status: BagListingStatus;
  isDefault?: boolean;
  revision?: number;
  createdAt: Date;
  updatedAt: Date;
}

/** The parts a merchant sets, as an update writes them. */
type ListingChanges = Partial<
  Pick<
    StoredBagListing,
    | 'name'
    | 'description'
    | 'categories'
    | 'pricing'
    | 'valuePromise'
    | 'pickupWindow'
    | 'saleTime'
    | 'weekly'
    | 'autoPublish'
    | 'dynamicPricing'
    | 'image'
  >
>;

/**
 * Surprise Bag listings: the bag a shop sets up once and puts on sale day
 * after day (`.claude/work/merchant-daily-availability.md`, Bag setup). Only
 * the shop's owner or its location manager sets one up, and only while
 * `FEATURE_DAILY_AVAILABILITY` is on.
 *
 * What holds after every write: a listing is `active` only when nothing is
 * missing (`missingSetup`), so its value promise was given for its current
 * original price. Every write names the revision it judged, so two writes
 * judged on the same listing never both land (`DAILY_BAG_CHANGED`).
 */
@Injectable()
export class BagListingsService {
  constructor(
    @InjectModel(BagListing.name)
    private readonly bagListingModel: Model<BagListingDocument>,
    private readonly establishmentsService: EstablishmentsService,
    private readonly configService: ConfigService,
    private readonly offersService: OffersService,
  ) {}

  /**
   * The shop's bags: its default bag first, then the others oldest first.
   * Reads only.
   */
  async list(establishmentId: string, actor: EstablishmentViewer): Promise<BagListingDto[]> {
    const rows = await this.listForStaff(establishmentId, actor);
    return rows.map(toBagListingView);
  }

  /**
   * The shop's listings as stored, in `list`'s order, for its staff while
   * the feature is on: what every route over a shop's bags reads first.
   *
   * @throws ForbiddenException DAILY_BAGS_UNAVAILABLE, FORBIDDEN, ESTABLISHMENT_NOT_YOURS
   * @throws NotFoundException ESTABLISHMENT_NOT_FOUND
   */
  async listForStaff(
    establishmentId: string,
    actor: EstablishmentViewer,
  ): Promise<StoredBagListing[]> {
    this.assertEnabled();
    await this.establishmentsService.assertShopStaffOf(establishmentId, actor);
    const rows = await this.bagListingModel
      .find({ establishmentId: new Types.ObjectId(establishmentId) })
      .sort({ createdAt: 1, _id: 1 })
      .lean<StoredBagListing[]>()
      .exec();
    return [...rows.filter(row => row.isDefault), ...rows.filter(row => !row.isDefault)];
  }

  /**
   * One listing as stored, for its shop's staff while the feature is on:
   * what every route over one bag reads first.
   *
   * @throws ForbiddenException DAILY_BAGS_UNAVAILABLE, FORBIDDEN, ESTABLISHMENT_NOT_YOURS
   * @throws NotFoundException DAILY_BAG_NOT_FOUND
   */
  async loadForStaff(id: string, actor: EstablishmentViewer): Promise<StoredBagListing> {
    this.assertEnabled();
    const listing = await this.load(id);
    await this.establishmentsService.assertShopStaffOf(String(listing.establishmentId), actor);
    return listing;
  }

  /**
   * A complete bag, active at once. The merchant must promise its value for
   * its original price (`acceptValuePromise`).
   *
   * @throws BadRequestException the offer pricing rule's codes, OFFER_SLOT_ORDER,
   *         DAILY_BAG_SALE_TIME, DAILY_BAG_VALUE_PROMISE
   */
  async create(
    establishmentId: string,
    dto: CreateBagListingDto,
    actor: EstablishmentViewer,
  ): Promise<BagListingDto> {
    this.assertEnabled();
    await this.establishmentsService.assertShopStaffOf(establishmentId, actor);
    const pricing = validatedOfferPricing(dto.pricing);
    if (dto.acceptValuePromise !== true) {
      throw new BadRequestException(appError('DAILY_BAG_VALUE_PROMISE'));
    }
    assertPickupAndSale(dto.pickupWindow, dto.saleTime);
    const dynamicPricing = dto.dynamicPricing ?? DYNAMIC_PRICING_OFF;
    assertDynamicPricingFits(pricing, dynamicPricing);

    const doc = await this.bagListingModel.create({
      establishmentId: new Types.ObjectId(establishmentId),
      name: dto.name,
      description: dto.description,
      categories: dto.categories ?? [],
      pricing,
      valuePromise: promiseFor(pricing, actor),
      pickupWindow: { start: dto.pickupWindow.start, end: dto.pickupWindow.end },
      saleTime: dto.saleTime,
      weekly: dto.weekly,
      autoPublish: dto.autoPublish ?? false,
      dynamicPricing: {
        enabled: dynamicPricing.enabled,
        deepestDiscount: dynamicPricing.deepestDiscount,
      },
      status: 'active',
      isDefault: false,
    });
    // Without the schema's transform, which drops `_id` (`applyStandardSchemaConfig`).
    return toBagListingView(doc.toObject<StoredBagListing>({ transform: false, virtuals: false }));
  }

  /**
   * Replaces each part the request sends. A new original price needs the
   * promise in the same request; a listing that becomes complete becomes
   * active, unless the shop switched it off.
   *
   * @throws NotFoundException DAILY_BAG_NOT_FOUND
   * @throws BadRequestException as `create`, and OFFER_PRICES_REQUIRED for a
   *         promise with no price
   * @throws ConflictException DAILY_BAG_CHANGED
   */
  async update(
    id: string,
    dto: UpdateBagListingDto,
    actor: EstablishmentViewer,
  ): Promise<BagListingDto> {
    const listing = await this.loadForStaff(id, actor);

    const changes: ListingChanges = {
      ...(dto.name !== undefined && { name: dto.name }),
      ...(dto.description !== undefined && { description: dto.description }),
      ...(dto.categories !== undefined && { categories: dto.categories }),
      ...(dto.pricing !== undefined && { pricing: validatedOfferPricing(dto.pricing) }),
      ...(dto.pickupWindow !== undefined && {
        pickupWindow: { start: dto.pickupWindow.start, end: dto.pickupWindow.end },
      }),
      ...(dto.saleTime !== undefined && { saleTime: dto.saleTime }),
      ...(dto.weekly !== undefined && { weekly: dto.weekly }),
      ...(dto.autoPublish !== undefined && { autoPublish: dto.autoPublish }),
      ...(dto.dynamicPricing !== undefined && {
        dynamicPricing: {
          enabled: dto.dynamicPricing.enabled,
          deepestDiscount: dto.dynamicPricing.deepestDiscount,
        },
      }),
    };

    const pricing = changes.pricing ?? listing.pricing;
    // A new price is judged against the setting it will run with, and a new setting against the price.
    if (changes.pricing !== undefined || changes.dynamicPricing !== undefined) {
      assertDynamicPricingFits(
        pricing,
        changes.dynamicPricing ?? listing.dynamicPricing ?? DYNAMIC_PRICING_OFF,
      );
    }
    if (dto.acceptValuePromise === true) {
      if (!pricing) {
        throw new BadRequestException(appError('OFFER_PRICES_REQUIRED'));
      }
      changes.valuePromise = promiseFor(pricing, actor);
    } else if (
      changes.pricing &&
      changes.pricing.originalPrice !== listing.valuePromise?.originalPrice
    ) {
      throw new BadRequestException(appError('DAILY_BAG_VALUE_PROMISE'));
    }

    if (changes.pickupWindow !== undefined || changes.saleTime !== undefined) {
      const pickupWindow = changes.pickupWindow ?? listing.pickupWindow;
      const saleTime = changes.saleTime ?? listing.saleTime;
      if (changes.pickupWindow) {
        assertPickupOrder(changes.pickupWindow);
      }
      if (pickupWindow && saleTime !== undefined) {
        assertSaleBeforePickupEnds(saleTime, pickupWindow);
      }
    }

    const complete = missingSetup({ ...listing, ...changes }).length === 0;
    const status: BagListingStatus =
      listing.status === 'inactive' ? 'inactive' : complete ? 'active' : 'setup_needed';
    const written = await this.writeJudged(listing, { ...changes, status });
    return toBagListingView(written);
  }

  /**
   * Switches the bag off: nothing more goes on sale from it. A bag already on
   * sale today stays on sale; the shop pauses that offer if it wants.
   *
   * @throws BadRequestException DAILY_BAG_STATE_UNCHANGED
   * @throws ConflictException DAILY_BAG_CHANGED
   */
  async deactivate(id: string, actor: EstablishmentViewer): Promise<BagListingDto> {
    const listing = await this.loadForStaff(id, actor);
    if (listing.status === 'inactive') {
      throw new BadRequestException(appError('DAILY_BAG_STATE_UNCHANGED'));
    }
    const written = await this.writeJudged(listing, { status: 'inactive' });
    return toBagListingView(written);
  }

  /**
   * Switches the bag on, only when nothing is missing. When the promise is
   * all that is missing (given for another price), says so.
   *
   * @throws BadRequestException DAILY_BAG_STATE_UNCHANGED,
   *         DAILY_BAG_VALUE_PROMISE, DAILY_BAG_SETUP_NEEDED
   * @throws ConflictException DAILY_BAG_CHANGED
   */
  async activate(id: string, actor: EstablishmentViewer): Promise<BagListingDto> {
    const listing = await this.loadForStaff(id, actor);
    if (listing.status === 'active') {
      throw new BadRequestException(appError('DAILY_BAG_STATE_UNCHANGED'));
    }
    const refusal = setupRefusal(listing);
    if (refusal) {
      throw new BadRequestException(appError(refusal));
    }
    const written = await this.writeJudged(listing, { status: 'active' });
    return toBagListingView(written);
  }

  /**
   * Whether `actor` may change this bag, checked before a photo is uploaded
   * so a refused caller stores nothing.
   *
   * @throws ForbiddenException DAILY_BAGS_UNAVAILABLE, FORBIDDEN, ESTABLISHMENT_NOT_YOURS
   * @throws NotFoundException DAILY_BAG_NOT_FOUND
   */
  async assertMayEdit(id: string, actor: EstablishmentViewer): Promise<void> {
    await this.loadForStaff(id, actor);
  }

  /**
   * The bag's photo, already uploaded (`image` is the storage URL, never
   * client input). Not a compare-and-set: the photo decides nothing about
   * whether the bag can be active, so an edit meanwhile need not refuse it;
   * the revision still rises, so that edit is refused instead of judging an
   * older bag.
   *
   * Today's offer of the bag shows it at once while on sale or paused
   * (`OffersService.showListingPhoto`, owner 2026-12-06); a day not yet on
   * sale copies it when it is published. A shop on hold or stopped may set
   * it too: its paused offer takes it for when it sells again.
   *
   * @throws NotFoundException DAILY_BAG_NOT_FOUND
   */
  async setImage(id: string, image: string, actor: EstablishmentViewer): Promise<BagListingDto> {
    await this.assertMayEdit(id, actor);
    const written = await this.bagListingModel
      .findOneAndUpdate(
        { _id: new Types.ObjectId(id) },
        { $set: { image }, $inc: { revision: 1 } },
        { new: true },
      )
      .lean<StoredBagListing>()
      .exec();
    if (!written) {
      throw new NotFoundException(appError('DAILY_BAG_NOT_FOUND'));
    }
    await this.offersService.showListingPhoto(
      written._id,
      shopMoment(new Date()).date,
      image,
      actor,
    );
    return toBagListingView(written);
  }

  /** @throws ForbiddenException DAILY_BAGS_UNAVAILABLE while the flag is off */
  private assertEnabled(): void {
    if (!isFeatureEnabled(this.configService, FeatureFlag.DAILY_AVAILABILITY)) {
      throw new ForbiddenException(appError('DAILY_BAGS_UNAVAILABLE'));
    }
  }

  /**
   * @throws BadRequestException INVALID_ID (for a caller other than the
   *         routes, which validate the id first)
   * @throws NotFoundException DAILY_BAG_NOT_FOUND
   */
  private async load(id: string): Promise<StoredBagListing> {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException(appError('INVALID_ID'));
    }
    const listing = await this.bagListingModel.findById(id).lean<StoredBagListing>().exec();
    if (!listing) {
      throw new NotFoundException(appError('DAILY_BAG_NOT_FOUND'));
    }
    return listing;
  }

  /**
   * Writes `set` only over the revision `listing` was judged on, raising it.
   * A listing stored before revisions existed has none; it is matched as
   * such (`null` matches a missing field).
   *
   * @throws ConflictException DAILY_BAG_CHANGED when another write landed first
   */
  private async writeJudged(
    listing: StoredBagListing,
    set: ListingChanges & { status: BagListingStatus },
  ): Promise<StoredBagListing> {
    const written = await this.bagListingModel
      .findOneAndUpdate(
        { _id: listing._id, revision: listing.revision ?? null },
        { $set: set, $inc: { revision: 1 } },
        { new: true },
      )
      .lean<StoredBagListing>()
      .exec();
    if (!written) {
      throw new ConflictException(appError('DAILY_BAG_CHANGED'));
    }
    return written;
  }
}

/** The merchant's promise for this price, given now by `actor`. */
function promiseFor(pricing: BagPricing, actor: EstablishmentViewer): BagValuePromise {
  return {
    originalPrice: pricing.originalPrice,
    acceptedAt: new Date(),
    acceptedBy: new Types.ObjectId(actor.userId),
  };
}

/** @throws BadRequestException OFFER_SLOT_ORDER */
function assertPickupOrder(pickupWindow: BagPickupWindow): void {
  const { start, end } = pickupMinutes(pickupWindow.start, pickupWindow.end);
  if (start >= end) {
    throw new BadRequestException(appError('OFFER_SLOT_ORDER'));
  }
}

/** @throws BadRequestException DAILY_BAG_SALE_TIME */
function assertSaleBeforePickupEnds(saleTime: string, pickupWindow: BagPickupWindow): void {
  if (!saleBeforePickupEnds(saleTime, pickupWindow)) {
    throw new BadRequestException(appError('DAILY_BAG_SALE_TIME'));
  }
}

/** @throws BadRequestException OFFER_SLOT_ORDER, DAILY_BAG_SALE_TIME */
function assertPickupAndSale(pickupWindow: BagPickupWindow, saleTime: string): void {
  assertPickupOrder(pickupWindow);
  assertSaleBeforePickupEnds(saleTime, pickupWindow);
}

/** A stored listing as the routes answer it: no revision, no promise author. */
function toBagListingView(listing: StoredBagListing): BagListingDto {
  return {
    id: String(listing._id),
    establishmentId: String(listing.establishmentId),
    ...(listing.name !== undefined && { name: listing.name }),
    ...(listing.description !== undefined && { description: listing.description }),
    categories: listing.categories ?? [],
    ...(listing.pricing && {
      pricing: {
        originalPrice: listing.pricing.originalPrice,
        discountedPrice: listing.pricing.discountedPrice,
        discountPercentage: listing.pricing.discountPercentage,
        currency: listing.pricing.currency,
      },
    }),
    ...(listing.valuePromise && {
      valuePromise: {
        originalPrice: listing.valuePromise.originalPrice,
        acceptedAt: new Date(listing.valuePromise.acceptedAt).toISOString(),
      },
    }),
    ...(listing.image !== undefined && { image: listing.image }),
    ...(listing.pickupWindow && {
      pickupWindow: { start: listing.pickupWindow.start, end: listing.pickupWindow.end },
    }),
    ...(listing.saleTime !== undefined && { saleTime: listing.saleTime }),
    ...(listing.weekly && { weekly: weekOf(listing.weekly) }),
    autoPublish: listing.autoPublish ?? false,
    dynamicPricing: {
      enabled: listing.dynamicPricing?.enabled ?? DYNAMIC_PRICING_OFF.enabled,
      deepestDiscount:
        listing.dynamicPricing?.deepestDiscount ?? DYNAMIC_PRICING_OFF.deepestDiscount,
    },
    status: listing.status,
    isDefault: listing.isDefault ?? false,
    missing: missingSetup(listing),
    createdAt: new Date(listing.createdAt).toISOString(),
    updatedAt: new Date(listing.updatedAt).toISOString(),
  };
}

/** The week as the routes answer it: each day's two fields, nothing stored beside them. */
function weekOf(week: BagWeek): BagWeek {
  const day = (d: BagWeek['monday']) => ({ enabled: d.enabled, quantity: d.quantity });
  return {
    monday: day(week.monday),
    tuesday: day(week.tuesday),
    wednesday: day(week.wednesday),
    thursday: day(week.thursday),
    friday: day(week.friday),
    saturday: day(week.saturday),
    sunday: day(week.sunday),
  };
}
