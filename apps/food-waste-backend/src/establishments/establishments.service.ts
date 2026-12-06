import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types, FlattenMaps, PipelineStage, FilterQuery } from 'mongoose';

import {
  EstablishmentCreatedEvent,
  EstablishmentUpdatedEvent,
  EstablishmentDeletedEvent,
  EstablishmentDocumentUploadedEvent,
  EstablishmentDocumentVerifiedEvent,
  EstablishmentDocumentDeletedEvent,
  EstablishmentStatsUpdatedEvent,
} from '../common/events';
import { DefaultBagListingService } from '../availability/default-bag-listing.service';
import { CacheService } from '../common/services/cache.service';
import { StorePageRevalidationService } from '../common/services/store-page-revalidation.service';
import { RegexSecurityUtil } from '../common/utils/regex-security.util';
import { refIdOf } from '../common/utils/mongo.utils';
import {
  establishmentDetailCacheKey,
  establishmentPlaceCacheKey,
} from './utils/establishment-cache-key.util';
import { establishmentUpdateOf } from './utils/establishment-update.util';
import { forgetStoreReads } from './utils/forget-store-reads.util';
import { MY_ESTABLISHMENT_FIELDS } from './utils/my-establishment.presenter';
import { newTradingStop } from './utils/store-trading.util';

import { CreateEstablishmentDto } from './DTO/create-establishment.dto';
import { SearchEstablishmentsDto } from './DTO/search-establishments.dto';
import { UpdateEstablishmentDto } from './DTO/update-establishment.dto';
import { DocumentType } from './DTO/upload-documents.dto';
import {
  DOCUMENT_METADATA_FIELDS,
  DOCUMENT_PATH_FIELDS,
  isEstablishmentDocumentPath,
  releasedDocumentPath,
  singleDocumentField,
} from './utils/establishment-document-path.util';
import {
  establishmentAccessFor,
  establishmentListViewFor,
  establishmentViewFor,
  isEstablishmentStaff,
  type EstablishmentViewer,
} from './utils/establishment-visibility.util';
import { assertShopStaff } from './utils/shop-staff.util';
import {
  Establishment,
  EstablishmentDocument,
  EstablishmentStatus,
  EstablishmentType,
  DocumentMetadata,
  type PublishingStop,
} from './schemas/establishment.schema';

import { ESTABLISHMENT_IMAGES_MAX, UserRole, type BusinessInfo } from '@foodwaste/shared';

import { appError } from '../common/errors';
// ESTABLISHMENT_LIST_FIELDS import removed - not currently used

/**
 * Lean result type for Establishment documents
 * Use this for results from .lean() queries to maintain type safety
 *
 * Note: When using .lean(), Mongoose returns POJO with FlattenMaps type.
 * We use 'unknown' for _id to accept both ObjectId and FlattenMaps variants.
 */
/** How a sign-up establishment is reached: the merchant's email and E.164 phone. */
export interface SignupContact {
  email: string;
  phoneNumber: string;
}

export type EstablishmentLean = FlattenMaps<Establishment> & { _id: unknown };

export interface FindAllResult {
  establishments: EstablishmentLean[];
  total: number;
}

/** A page of establishments, each row cut to what the viewer may see. */
export interface EstablishmentListResult {
  establishments: Array<Record<string, unknown>>;
  total: number;
}

interface AggregateCountResult {
  total: number;
}

/**
 * How many times a legal document write reads the field again when another
 * write changed it between its read and its write: once, then 409.
 */
const DOCUMENT_WRITE_ATTEMPTS = 2;

/** A saved legal document write, and the private object it left behind (null when none). */
export interface LegalDocumentWrite {
  establishment: EstablishmentDocument;
  releasedPath: string | null;
}

/**
 * What a write to an establishment is: `'owner'` work (closing it, its legal
 * documents) is the owner's or an administrator's; `'point'` work (its
 * settings, its figures) is also the location manager's assigned to it.
 */
export type ManageWork = 'owner' | 'point';

/** The caller is the location manager assigned to this establishment. */
function isPointManagerOf(establishment: { _id?: unknown }, viewer: EstablishmentViewer): boolean {
  const id = refIdOf(establishment._id);
  return (
    viewer.role === UserRole.LOCATION_MANAGER &&
    id !== undefined &&
    viewer.assignedEstablishmentId === id
  );
}

@Injectable()
export class EstablishmentsService {
  private readonly logger = new Logger(EstablishmentsService.name);
  private readonly regexUtil = new RegexSecurityUtil();

  // Cache TTL constants (seconds)
  private static readonly TTL_ESTABLISHMENT = 1800; // 30 min — establishments rarely change
  private static readonly TTL_PLACE_CHECK = 3600; // 1 h — Google Place availability is stable

  constructor(
    @InjectModel(Establishment.name)
    readonly establishmentModel: Model<EstablishmentDocument>,
    private readonly eventEmitter: EventEmitter2,
    private readonly cacheService: CacheService,
    private readonly storePages: StorePageRevalidationService,
    private readonly defaultBag: DefaultBagListingService,
  ) {}

  async create(
    createEstablishmentDto: CreateEstablishmentDto,
    ownerId: string,
  ): Promise<EstablishmentDocument> {
    // Solo merchants (no org) still limited to 1 establishment.
    // Org owners can create multiple — the org service manages the list.
    const org = await this.establishmentModel.db
      .collection('organizations')
      .findOne({ ownerId: new Types.ObjectId(ownerId), isDeleted: { $ne: true } });

    if (!org) {
      const existingEstablishment = await this.establishmentModel.findOne({ ownerId });
      if (existingEstablishment) {
        throw new ConflictException(appError('ESTABLISHMENT_LIMIT_REACHED'));
      }
    }

    if (createEstablishmentDto.googlePlaceId) {
      const taken = await this.isGooglePlaceRegistered(createEstablishmentDto.googlePlaceId);
      if (taken) {
        throw new ConflictException(appError('LOCATION_ALREADY_REGISTERED'));
      }
    }

    const establishment = new this.establishmentModel({
      ...createEstablishmentDto,
      ownerId: new Types.ObjectId(ownerId),
      ...(org ? { organizationId: org._id } : {}),
    });

    const savedEstablishment = await establishment.save();

    // Keep org.establishmentIds in sync when a new location is added
    if (org) {
      await this.establishmentModel.db
        .collection('organizations')
        .updateOne({ _id: org._id }, { $addToSet: { establishmentIds: savedEstablishment._id } });
    }

    this.publishCreated(savedEstablishment, ownerId);

    return savedEstablishment;
  }

  /**
   * Announces a new establishment (`establishment.created`). Called once the
   * write is durable: right after a plain save, or after the commit of a
   * sign-up transaction, never inside one that could still roll back.
   */
  publishCreated(saved: EstablishmentDocument, ownerId: string): void {
    try {
      const event = new EstablishmentCreatedEvent(
        saved._id.toString(),
        ownerId,
        saved.name,
        saved.type,
        saved.status,
        // Created with its contact email (CreateEstablishmentDto requires
        // one); only a later edit may remove it.
        saved.email ?? '',
        {
          street: saved.address.street,
          city: saved.address.city,
          postalCode: saved.address.postalCode,
          country: saved.address.country,
          coordinates: saved.address.coordinates.coordinates,
        },
        {
          hasImages: (saved.images?.length ?? 0) > 0,
          imageCount: saved.images?.length ?? 0,
          hasLegalDocuments: !!saved.legalDocuments,
        },
      );
      this.eventEmitter.emit('establishment.created', event);
      this.logger.log(`Event emitted: establishment.created for ${saved._id.toString()}`);
    } catch (error) {
      this.logger.error(
        `Failed to emit establishment.created event: ${error instanceof Error ? error.message : 'Unknown error'}`,
      );
    }
  }

  /**
   * Returns true when an active, admin-approved establishment already claims
   * this Google Place ID.  Only ACTIVE + isVerified=true establishments block
   * registration — pending/rejected ones do not.
   */
  async isGooglePlaceRegistered(googlePlaceId: string): Promise<boolean> {
    const cacheKey = establishmentPlaceCacheKey(googlePlaceId);
    const result = await this.cacheService.getOrSet(
      cacheKey,
      async () => {
        const count = await this.establishmentModel.countDocuments({
          googlePlaceId,
          status: EstablishmentStatus.ACTIVE,
          isVerified: true,
          isDeleted: { $ne: true },
        });
        return count > 0;
      },
      EstablishmentsService.TTL_PLACE_CHECK,
    );
    return result;
  }

  /**
   * The establishments this owner has (not deleted), id and status only: at
   * most two, enough for a sign-up take-over to tell "one" from "several".
   */
  async findSignupEstablishmentsOf(
    ownerId: string,
  ): Promise<{ _id: Types.ObjectId; status: EstablishmentStatus }[]> {
    const found = await this.establishmentModel
      .find({ ownerId: new Types.ObjectId(ownerId), isDeleted: { $ne: true } })
      .select({ _id: 1, status: 1 })
      .limit(2)
      .lean<{ _id: Types.ObjectId; status: EstablishmentStatus }[]>()
      .exec();
    return found;
  }

  /**
   * Writes the PENDING establishment of a merchant sign-up, inside the
   * sign-up's transaction (`session`). The caller has already refused a place
   * an approved establishment holds; the event is the caller's, after commit.
   */
  async createFromSignup(
    businessInfo: BusinessInfo,
    ownerId: string,
    contact: SignupContact,
    session: ClientSession,
  ): Promise<EstablishmentDocument> {
    const establishment = new this.establishmentModel({
      ...this.signupFields(businessInfo, contact),
      description: 'Establishment pending profile completion',
      ownerId: new Types.ObjectId(ownerId),
      status: EstablishmentStatus.PENDING,
    });
    const saved = await establishment.save({ session });
    return saved;
  }

  /**
   * Gives a still-PENDING sign-up establishment the business just chosen,
   * inside the sign-up's transaction. Null when it is no longer PENDING (an
   * admin decided meanwhile): the caller refuses and the transaction aborts.
   */
  async replacePendingFromSignup(
    establishmentId: Types.ObjectId,
    businessInfo: BusinessInfo,
    contact: SignupContact,
    session: ClientSession,
  ): Promise<EstablishmentDocument | null> {
    // A manual business has no place id: the one the pending row had goes.
    const manual = businessInfo.locationSource === 'manual';
    const updated = await this.establishmentModel
      .findOneAndUpdate(
        { _id: establishmentId, status: EstablishmentStatus.PENDING },
        {
          $set: this.signupFields(businessInfo, contact),
          ...(manual ? { $unset: { googlePlaceId: 1 } } : {}),
        },
        { new: true, runValidators: true, session },
      )
      .exec();
    return updated;
  }

  /**
   * What a sign-up says about the business, as establishment fields. An
   * address component sent blank is absent (the schema requires each one), so
   * its fallback applies. A manual business is stored as such, with no
   * googlePlaceId (BusinessInfoDto refuses one).
   */
  private signupFields(businessInfo: BusinessInfo, contact: SignupContact) {
    const part = (value: string | undefined): string | undefined =>
      value !== undefined && value.trim() !== '' ? value : undefined;
    const components = businessInfo.addressComponents;
    const manual = businessInfo.locationSource === 'manual';
    return {
      name: businessInfo.name,
      type:
        businessInfo.establishmentType ??
        this.mapGoogleTypesToEstablishmentType(businessInfo.types),
      locationSource: manual ? ('manual' as const) : ('google_places' as const),
      ...(manual ? {} : { googlePlaceId: businessInfo.googlePlaceId }),
      address: {
        street: part(components?.street) ?? businessInfo.formattedAddress,
        city: part(components?.city) ?? 'Unknown',
        postalCode: part(components?.postalCode) ?? '0000',
        country: part(components?.country) ?? 'Tunisia',
        coordinates: {
          type: 'Point',
          coordinates: [businessInfo.longitude, businessInfo.latitude],
        },
      },
      phoneNumber: contact.phoneNumber,
      email: contact.email,
    };
  }

  /**
   * Map Google Place types to EstablishmentType enum.
   * Falls back to OTHER if no match is found.
   */
  private mapGoogleTypesToEstablishmentType(googleTypes?: string[]): EstablishmentType {
    if (!googleTypes || googleTypes.length === 0) {
      return EstablishmentType.OTHER;
    }

    const typeMap: Record<string, EstablishmentType> = {
      restaurant: EstablishmentType.RESTAURANT,
      bakery: EstablishmentType.BAKERY,
      pastry_shop: EstablishmentType.PASTRY_SHOP,
      cafe: EstablishmentType.CAFE,
      coffee_shop: EstablishmentType.CAFE,
      meal_takeaway: EstablishmentType.TAKEAWAY,
      takeout_restaurant: EstablishmentType.TAKEAWAY,
      meal_delivery: EstablishmentType.FAST_FOOD,
      fast_food_restaurant: EstablishmentType.FAST_FOOD,
      sushi_restaurant: EstablishmentType.SUSHI_RESTAURANT,
      grocery_or_supermarket: EstablishmentType.GROCERY_STORE,
      grocery_store: EstablishmentType.GROCERY_STORE,
      supermarket: EstablishmentType.SUPERMARKET,
      butcher_shop: EstablishmentType.BUTCHER_SHOP,
      liquor_store: EstablishmentType.BEVERAGE_SHOP,
      pet_store: EstablishmentType.PET_STORE,
      florist: EstablishmentType.FLOWER_PLANT,
      flower_shop: EstablishmentType.FLOWER_PLANT,
      lodging: EstablishmentType.HOTEL,
      hotel: EstablishmentType.HOTEL,
    };

    for (const gType of googleTypes) {
      const mapped = typeMap[gType];
      if (mapped !== null && mapped !== undefined) {
        return mapped;
      }
    }

    return EstablishmentType.OTHER;
  }

  /**
   * One page of establishments for `viewer`. Staff may list any status (all
   * when they name none) and see whole rows. Anyone else lists ACTIVE shops
   * only, a request for another status listing none, and sees each row as
   * `GET /establishments/:id` would show it to them: their own whole, every
   * other one as the public card.
   */
  async findAll(
    page: number,
    limit: number,
    filters: SearchEstablishmentsDto,
    viewer: EstablishmentViewer,
  ): Promise<EstablishmentListResult> {
    const staff = isEstablishmentStaff(viewer);
    // ✅ OPTIMIZATION: Limit max page size to prevent DOS
    const safeLimit = Math.min(limit, 100);
    const skip = (page - 1) * safeLimit;
    // Build non-geo filter
    const filter: FilterQuery<EstablishmentDocument> = {};

    if (filters.search) {
      // Use $regex instead of $text — the pre('aggregate') soft-delete middleware
      // unshifts a $match stage, which breaks MongoDB's requirement that $text
      // must be the first pipeline stage.
      this.regexUtil.addWordsSearch(filter, filters.search, ['name']);
    }
    if (filters.type !== null && filters.type !== undefined) {
      filter['type'] = filters.type;
    }
    if (!staff) {
      // Open shops only, as `getNearby` lists: a shop whose trial or
      // subscription lapsed keeps status ACTIVE with `isActive: false`.
      filter['isActive'] = true;
      filter['status'] =
        filters.status === null ||
        filters.status === undefined ||
        filters.status === EstablishmentStatus.ACTIVE
          ? EstablishmentStatus.ACTIVE
          : { $in: [] };
    } else if (filters.status !== null && filters.status !== undefined) {
      filter['status'] = filters.status;
    }
    if (filters.isVerified !== undefined) {
      filter['isVerified'] = filters.isVerified;
    }
    if (filters.acceptsReservations !== undefined) {
      filter['acceptsReservations'] = filters.acceptsReservations;
    }
    if (filters.minRating) {
      filter['averageRating'] = { $gte: filters.minRating };
    }

    const longitude = filters.longitude;
    const latitude = filters.latitude;
    const hasGeoFilter = longitude !== undefined && latitude !== undefined;
    const ownerFields = ['firstName', 'lastName', 'email', 'phoneNumber'];

    // Build aggregate pipeline
    const pipeline: PipelineStage[] = [];

    if (hasGeoFilter) {
      // $geoNear must be the first stage — replaces both $match and $near
      const geoFilter = { ...filter };

      pipeline.push({
        $geoNear: {
          near: {
            type: 'Point',
            coordinates: [longitude, latitude],
          },
          distanceField: 'distance',
          maxDistance: filters.maxDistance ?? 5000,
          query: geoFilter,
          spherical: true,
        },
      });
      // $geoNear already sorts by distance — no explicit $sort needed
    } else {
      pipeline.push({ $match: filter });
      pipeline.push({ $sort: { createdAt: -1 as const } });
    }

    pipeline.push(
      { $skip: skip },
      { $limit: safeLimit },
      ...this.getOwnerLookupStages(ownerFields),
    );

    // Execute aggregate + count in parallel
    const [establishments, total] = await Promise.all([
      this.establishmentModel.aggregate<EstablishmentLean>(pipeline),
      hasGeoFilter
        ? this.establishmentModel
            .aggregate<AggregateCountResult>([
              {
                $geoNear: {
                  near: {
                    type: 'Point',
                    coordinates: [longitude, latitude],
                  },
                  distanceField: 'distance',
                  maxDistance: filters.maxDistance ?? 5000,
                  query: { ...filter },
                  spherical: true,
                },
              },
              { $count: 'total' },
            ])
            .then(r => r[0]?.total ?? 0)
        : this.establishmentModel.countDocuments(filter),
    ]);

    return { establishments: establishmentListViewFor(establishments, viewer), total };
  }

  async findById(id: string): Promise<EstablishmentDocument> {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException(appError('INVALID_ID'));
    }

    // No populate — internal callers use .save() and only need ownerId as ObjectId.
    // For API responses with populated owner, use findByIdWithOwner() instead.
    const establishment = await this.establishmentModel.findById(id).exec();

    if (!establishment) {
      throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
    }

    return establishment;
  }

  /**
   * Claims the shop for a write that puts one of its offers on sale, inside
   * that write's transaction (`session`): raises `saleRevision` on a shop
   * that is not paused, not held for its owner's account
   * (`Establishment.ownerHold`) and, for a `publication`, whose publishing is
   * not stopped for `day` (`Establishment.publishingStop`). The shop's pause
   * (`ShopPauseService.pause`), the owner hold (`OwnerHoldService`) and an
   * administrator's cancel write the same document in their own
   * transactions, so of the two one conflicts and retries, and judges the
   * other. The claimed shop's owner, for the claim to read the owner's
   * account in the same transaction (`OffersService.claimShopForSale`); null
   * when the shop is paused, held, stopped (for a publication) or gone.
   */
  async claimForSale(
    id: Types.ObjectId,
    session: ClientSession,
    publication: boolean,
    day: string,
  ): Promise<{ ownerId: Types.ObjectId } | null> {
    const claimed = await this.establishmentModel
      .findOneAndUpdate(
        {
          _id: id,
          ordersPause: null,
          ownerHold: null,
          ...(publication ? { 'publishingStop.date': { $ne: day } } : {}),
        },
        { $inc: { saleRevision: 1 } },
        { session, projection: { ownerId: 1 } },
      )
      .lean<{ ownerId: Types.ObjectId }>()
      .exec();
    return claimed;
  }

  /**
   * What decides whether the shop may put an offer on sale now: its pause,
   * its owner hold and its publishing stop, read in `session` (a claim that
   * failed reads why). Null when the shop is gone.
   */
  async saleStateOf(
    id: Types.ObjectId,
    session: ClientSession,
  ): Promise<Pick<Establishment, 'ordersPause' | 'ownerHold' | 'publishingStop'> | null> {
    const state = await this.establishmentModel
      .findById(id)
      .select('ordersPause ownerHold publishingStop')
      .session(session)
      .lean<Pick<Establishment, 'ordersPause' | 'ownerHold' | 'publishingStop'>>()
      .exec();
    return state;
  }

  /**
   * Stops the shop's publications for `stop.date`, in the transaction of the
   * administrator's cancel that decides it (`session`). Replaces any earlier
   * stop: only the newest decision holds.
   */
  async stopPublishing(
    id: Types.ObjectId,
    stop: PublishingStop,
    session: ClientSession,
  ): Promise<void> {
    await this.establishmentModel
      .updateOne({ _id: id }, { $set: { publishingStop: stop } }, { session })
      .exec();
  }

  /**
   * The ids of every establishment `ownerId` owns, for scoping a list to the
   * owner's shops (`GET /offers/my-offers`). One indexed read of `_id` only;
   * soft-deleted establishments are left out by the schema's query hook.
   */
  async findIdsOwnedBy(ownerId: string): Promise<string[]> {
    if (!Types.ObjectId.isValid(ownerId)) {
      return [];
    }
    const rows = await this.establishmentModel
      .find({ ownerId: new Types.ObjectId(ownerId) })
      .select('_id')
      .lean<Array<{ _id: Types.ObjectId }>>()
      .exec();
    return rows.map(row => row._id.toHexString());
  }

  /**
   * The names of the establishments `ids`, by hex id, in one `$in` read of
   * `_id` and `name` (the merchant's shortcut cards name their shop).
   * Soft-deleted establishments and malformed ids are left out.
   */
  async findNamesByIds(ids: readonly string[]): Promise<Map<string, string>> {
    const valid = ids.filter(id => Types.ObjectId.isValid(id));
    if (valid.length === 0) {
      return new Map();
    }
    const rows = await this.establishmentModel
      .find({ _id: { $in: valid.map(id => new Types.ObjectId(id)) } })
      .select('_id name')
      .lean<Array<{ _id: Types.ObjectId; name?: unknown }>>()
      .exec();
    return new Map(
      rows.map(row => [row._id.toHexString(), typeof row.name === 'string' ? row.name : '']),
    );
  }

  /**
   * Find establishments by owner ID
   * ⚠️ ENTERPRISE FIX: Added pagination to prevent loading 1000s of establishments
   */
  async findByOwnerId(
    ownerId: string,
    page: number = 1,
    limit: number = 20,
  ): Promise<FindAllResult> {
    const safeLimit = Math.min(limit, 100);
    const skip = (page - 1) * safeLimit;

    const query = { ownerId: new Types.ObjectId(ownerId) };

    // Aggregate + count in parallel (single DB round-trip per query)
    const [establishments, total] = await Promise.all([
      this.establishmentModel.aggregate<EstablishmentLean>([
        { $match: query },
        { $sort: { createdAt: 1 as const } },
        { $skip: skip },
        { $limit: safeLimit },
        ...this.getOwnerLookupStages(['firstName', 'lastName', 'email', 'phoneNumber']),
      ]),
      this.establishmentModel.countDocuments(query),
    ]);

    return { establishments, total };
  }

  /**
   * Every shop of `ownerId`, oldest first, each read with only the fields
   * `toMyEstablishment` uses (`MY_ESTABLISHMENT_FIELDS`): the owner's list
   * of `GET /establishments/my-establishment`. Not paged: an organization
   * owner has no maximum number of shops (only a merchant without one is held
   * to one, at creation), and a page would hide the shops after it from the
   * dashboard, which shows them all.
   */
  async findOwnShops(ownerId: string): Promise<Array<Record<string, unknown>>> {
    const rows = await this.establishmentModel
      .find({ ownerId: new Types.ObjectId(ownerId) })
      .select(MY_ESTABLISHMENT_FIELDS)
      .sort({ createdAt: 1, _id: 1 })
      .lean<Array<Record<string, unknown>>>()
      .exec();
    return rows;
  }

  async update(
    id: string,
    updateEstablishmentDto: UpdateEstablishmentDto,
    userId: string,
    userRole: string,
    assignedEstablishmentId?: string,
  ): Promise<EstablishmentLean> {
    const establishment = await this.findById(id);

    const viewer = { userId, role: userRole, assignedEstablishmentId };
    this.assertMayManage(establishment, viewer, 'point');

    // The legal identity is the owner's, as on the documents routes: a
    // location manager's PATCH changes the point's settings, not its papers.
    if (userRole === UserRole.LOCATION_MANAGER) {
      delete updateEstablishmentDto.legalDocuments;
    }

    if (
      userRole !== 'admin' &&
      updateEstablishmentDto.status !== null &&
      updateEstablishmentDto.status !== undefined
    ) {
      delete updateEstablishmentDto.status;
    }

    // Track significant changes for event emission
    const updatedFields: string[] = [];
    const changedData: Record<string, unknown> = {};

    if (updateEstablishmentDto.address) {
      updatedFields.push('address');
      changedData['addressChanged'] = true;
      changedData['previousAddress'] = establishment.address;
      changedData['newAddress'] = updateEstablishmentDto.address;
    }

    if (updateEstablishmentDto.phoneNumber || updateEstablishmentDto.email) {
      updatedFields.push('contact');
      changedData['contactChanged'] = true;
    }

    if (updateEstablishmentDto.businessHours) {
      updatedFields.push('businessHours');
      changedData['businessHoursChanged'] = true;
    }

    if (updateEstablishmentDto.type !== null && updateEstablishmentDto.type !== undefined) {
      updatedFields.push('type');
      changedData['typeChanged'] = true;
    }

    // Step 1: Perform mutation (`establishmentUpdateOf`: the fields sent,
    // the website or contact email cleared, each legal detail on its own).
    const update = establishmentUpdateOf(updateEstablishmentDto);
    const saved = await this.establishmentModel
      .findByIdAndUpdate(id, update, { new: true })
      .select('googlePlaceId publicSlug')
      .lean<{ googlePlaceId?: string; publicSlug?: string }>()
      .exec();

    // Every cached read of the store (its public page shows the name,
    // pictures and status this edit may change), then the website's copy.
    await forgetStoreReads(
      { cacheService: this.cacheService, storePages: this.storePages, logger: this.logger },
      { id, googlePlaceId: saved?.googlePlaceId, publicSlug: saved?.publicSlug },
      {
        previous: {
          id,
          googlePlaceId: establishment.googlePlaceId,
          publicSlug: establishment.publicSlug,
        },
      },
    );

    // An administrator's PATCH to ACTIVE is one of the writes that activate
    // a shop: it gets its default Surprise Bag (never throws).
    if (saved && updateEstablishmentDto.status === EstablishmentStatus.ACTIVE) {
      await this.defaultBag.ensureDefaultBagListingSafely(id);
    }

    // Step 2: Fetch updated document with owner via $lookup (single round-trip)
    const updatedEstablishment = await this.findByIdWithOwner(id);

    // ✅ EVENT: Emit establishment updated event (only for significant changes)
    if (updatedFields.length > 0) {
      try {
        const event = new EstablishmentUpdatedEvent(
          id,
          establishment.ownerId.toString(),
          updatedEstablishment.name,
          updatedFields,
          changedData,
        );
        this.eventEmitter.emit('establishment.updated', event);
        this.logger.log(
          `Event emitted: establishment.updated for ${id} (fields: ${updatedFields.join(', ')})`,
        );
      } catch (error) {
        this.logger.error(
          `Failed to emit establishment.updated event: ${error instanceof Error ? error.message : 'Unknown error'}`,
        );
      }
    }

    return updatedEstablishment;
  }

  /**
   * How many photos the shop may still add (`ESTABLISHMENT_IMAGES_MAX` less
   * the ones it holds): asked before an upload, so nothing is stored for a
   * shop that is full. `addPhotos` holds the cap again at the write.
   */
  async photoRoom(id: string): Promise<number> {
    const shop = await this.establishmentModel
      .findById(id)
      .select('images')
      .lean<{ images?: unknown[] } | null>()
      .exec();
    return ESTABLISHMENT_IMAGES_MAX - (shop?.images?.length ?? 0);
  }

  /**
   * Adds uploaded photos after the shop's own, in one write that holds the
   * cap: it matches only while the shop has room for all of them, so two
   * uploads at once never take it past `ESTABLISHMENT_IMAGES_MAX`.
   *
   * @throws ConflictException ESTABLISHMENT_PHOTOS_LIMIT_REACHED, nothing added
   */
  async addPhotos(id: string, urls: readonly string[]): Promise<void> {
    if (urls.length === 0) {
      return;
    }
    const added = await this.establishmentModel
      .updateOne(
        {
          _id: new Types.ObjectId(id),
          $expr: {
            $lte: [{ $size: { $ifNull: ['$images', []] } }, ESTABLISHMENT_IMAGES_MAX - urls.length],
          },
        },
        { $push: { images: { $each: [...urls] } } },
      )
      .exec();
    if (added.matchedCount === 0) {
      throw new ConflictException(appError('ESTABLISHMENT_PHOTOS_LIMIT_REACHED'));
    }
  }

  /**
   * Removes one photo from the shop, by its address, for anyone who may edit
   * it (`update`'s check). A photo it does not hold changes nothing.
   * `removed` says whether this write took it out, so the caller deletes the
   * stored file only of a photo this shop held.
   */
  async removePhoto(
    id: string,
    url: string,
    viewer: EstablishmentViewer,
  ): Promise<{ shop: EstablishmentLean; removed: boolean }> {
    const establishment = await this.findById(id);
    this.assertMayManage(establishment, viewer, 'point');

    const pulled = await this.establishmentModel
      // Matched only while the shop holds it: the schema's timestamps make
      // every matched update "modified", so the filter is what says it was here.
      .updateOne({ _id: establishment._id, images: url }, { $pull: { images: url } })
      .exec();
    await forgetStoreReads(
      { cacheService: this.cacheService, storePages: this.storePages, logger: this.logger },
      { id, googlePlaceId: establishment.googlePlaceId, publicSlug: establishment.publicSlug },
    );

    const shop = await this.findByIdWithOwner(id);
    return { shop, removed: pulled.matchedCount > 0 };
  }

  async updateStats(
    id: string,
    stats: Partial<{
      averageRating: number;
      totalReviews: number;
      totalOffers: number;
      completedOrders: number;
    }>,
  ): Promise<void> {
    const establishment = await this.establishmentModel
      .findByIdAndUpdate(id, stats, { new: true })
      .exec();

    if (!establishment) {
      this.logger.warn(`Attempted to update stats for non-existent establishment: ${id}`);
      return;
    }

    // ✅ EVENT: Emit stats updated event
    try {
      const event = new EstablishmentStatsUpdatedEvent(id, establishment.ownerId.toString(), stats);
      this.eventEmitter.emit('establishment.stats.updated', event);
      this.logger.log(`Event emitted: establishment.stats.updated for ${id}`);
    } catch (error) {
      this.logger.error(
        `Failed to emit establishment.stats.updated event: ${error instanceof Error ? error.message : 'Unknown error'}`,
      );
    }
  }

  /**
   * Soft delete an establishment (admin or owner only)
   * Prevents referential integrity issues with related orders, offers, reviews
   */
  async remove(
    id: string,
    userId: string,
    userRole: string,
    deletionReason?: string,
    assignedEstablishmentId?: string,
  ): Promise<void> {
    const establishment = await this.findById(id);

    this.assertMayManage(establishment, { userId, role: userRole, assignedEstablishmentId });

    const isAdminDeletion = userRole === 'admin';
    const finalDeletionReason =
      deletionReason ?? (isAdminDeletion ? 'Admin deletion' : 'Owner deletion');

    // Soft delete: mark as deleted instead of removing from database
    const deleted = await this.establishmentModel
      .findByIdAndUpdate(
        id,
        {
          isDeleted: true,
          deletedAt: new Date(),
          deletedBy: userId,
          deletionReason: finalDeletionReason,
          isActive: false, // Also mark as inactive
          status: EstablishmentStatus.INACTIVE,
          // Stopped in the same write; the store-stop sweep settles it.
          tradingStop: newTradingStop('STORE_SUSPENDED', new Date(), {
            reason: finalDeletionReason,
          }),
        },
        { new: true },
      )
      .exec();

    // Invalidate all cached data for this establishment, then tell the website
    // to drop its public page (it answers 404 now).
    // Not awaited — the delete already committed — but caught, so a Redis
    // outage is logged rather than swallowed by the global unhandledRejection
    // handler in main.ts. The website is told only once the API's own copy is
    // gone, so its re-render reads the deletion.
    // Each key on its own: a failed delete never skips the website call.
    void forgetStoreReads(
      { cacheService: this.cacheService, storePages: this.storePages, logger: this.logger },
      {
        id,
        googlePlaceId: deleted?.googlePlaceId,
        publicSlug: deleted?.publicSlug,
      },
    );

    // ✅ EVENT: Emit establishment deleted event
    try {
      const event = new EstablishmentDeletedEvent(
        id,
        establishment.ownerId.toString(),
        establishment.name,
        userId,
        finalDeletionReason,
        isAdminDeletion,
        {
          totalOffers: establishment.totalOffers,
          totalReviews: establishment.totalReviews,
          pendingOrders: 0, // Could be fetched from orders service if needed
        },
      );
      this.eventEmitter.emit('establishment.deleted', event);
      this.logger.log(
        `Event emitted: establishment.deleted for ${id} by ${isAdminDeletion ? 'admin' : 'owner'}`,
      );
    } catch (error) {
      this.logger.error(
        `Failed to emit establishment.deleted event: ${error instanceof Error ? error.message : 'Unknown error'}`,
      );
    }
  }

  /**
   * Get nearby establishments with pagination
   * ⚠️ ENTERPRISE FIX: Added pagination params to replace hardcoded limit=20
   */
  /**
   * Active, open establishments near a point, each row as `viewer` may see
   * it (see `findAll`).
   */
  async getNearby(
    viewer: EstablishmentViewer,
    longitude: number,
    latitude: number,
    maxDistance: number = 5000,
    page: number = 1,
    limit: number = 20,
  ): Promise<EstablishmentListResult> {
    const safeLimit = Math.min(limit, 100);
    const skip = (page - 1) * safeLimit;

    const geoFilter = {
      status: EstablishmentStatus.ACTIVE,
      isActive: true,
    };

    const geoNearStage: PipelineStage.GeoNear = {
      $geoNear: {
        near: {
          type: 'Point',
          coordinates: [longitude, latitude],
        },
        distanceField: 'distance',
        maxDistance,
        query: geoFilter,
        spherical: true,
      },
    };

    // Aggregate + count in parallel
    const [establishments, total] = await Promise.all([
      this.establishmentModel.aggregate<EstablishmentLean>([
        geoNearStage,
        { $skip: skip },
        { $limit: safeLimit },
        ...this.getOwnerLookupStages(['firstName', 'lastName', 'email', 'phoneNumber']),
      ]),
      this.establishmentModel
        .aggregate<AggregateCountResult>([geoNearStage, { $count: 'total' }])
        .then(r => r[0]?.total ?? 0),
    ]);

    return { establishments: establishmentListViewFor(establishments, viewer), total };
  }

  /**
   * Refuses anyone but the owner or an administrator - and, for `'point'`
   * work (its settings, its figures), the location manager assigned to it -
   * before anything is written. Closing it and its legal documents stay
   * `'owner'` work. A caller who may not even see the establishment (one never
   * approved that is not theirs, see `establishmentAccessFor`) gets the 404
   * an unknown id gets, so the answer does not reveal that it exists; one who
   * can see it gets 403.
   */
  private assertMayManage(
    establishment: { _id?: unknown; ownerId?: unknown; status?: unknown },
    viewer: EstablishmentViewer,
    work: ManageWork = 'owner',
  ): void {
    if (viewer.role === UserRole.ADMIN || refIdOf(establishment.ownerId) === viewer.userId) {
      return;
    }
    if (work === 'point' && isPointManagerOf(establishment, viewer)) {
      return;
    }
    if (establishmentAccessFor(establishment, viewer) === 'none') {
      throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
    }
    throw new ForbiddenException(appError('ESTABLISHMENT_NOT_YOURS'));
  }

  /**
   * `assertMayManage` for a route that must check before doing anything
   * else, such as uploading the caller's files or reading private figures.
   */
  /**
   * The shop's own staff, its owner or its location manager, deciding for it
   * (pausing, its Surprise Bags): `assertShopStaff`, then `assertCanManage`
   * for the day-to-day work. Never an administrator.
   *
   * @throws ForbiddenException FORBIDDEN (another role), ESTABLISHMENT_NOT_YOURS
   * @throws NotFoundException ESTABLISHMENT_NOT_FOUND
   * @throws BadRequestException INVALID_ID
   */
  async assertShopStaffOf(id: string, actor: EstablishmentViewer): Promise<void> {
    assertShopStaff(actor);
    await this.assertCanManage(id, actor, 'point');
  }

  async assertCanManage(
    id: string,
    viewer: EstablishmentViewer,
    work: ManageWork = 'owner',
  ): Promise<void> {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException(appError('INVALID_ID'));
    }
    const establishment = await this.establishmentModel
      .findById(id)
      .select('ownerId status')
      .lean<{ _id: unknown; ownerId?: unknown; status?: unknown }>()
      .exec();
    if (!establishment) {
      throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
    }
    this.assertMayManage(establishment, viewer, work);
  }

  /**
   * The private object path of one of the establishment's legal documents,
   * for a caller who may read it: exactly those who see the documents on
   * `GET /establishments/:id` (owner, administrator, moderator, and the
   * location manager assigned to it, `establishmentAccessFor` 'full' or
   * 'manager'). Anyone else gets the answer that route gives them: 404 when
   * it is hidden from them, 403 when only its public card is theirs.
   *
   * 404 `FILE_NOT_FOUND` when no document of that type is stored, or what is
   * stored is not a private path of this establishment's own folder (a legacy
   * public URL the release step has not moved, or a value written by hand):
   * only our own private objects are ever signed.
   *
   * An additional document is named by its entry's `_id` (`documentId`, 400
   * `DOCUMENT_ID_REQUIRED` without it; 404 `FILE_NOT_FOUND` when this
   * establishment has no such entry). A single-document type ignores it.
   */
  async documentPathFor(
    id: string,
    documentType: DocumentType,
    viewer: EstablishmentViewer,
    documentId?: string,
  ): Promise<string> {
    const additional = documentType === DocumentType.ADDITIONAL;
    if (additional && documentId === undefined) {
      throw new BadRequestException(appError('DOCUMENT_ID_REQUIRED'));
    }
    const field = additional ? 'additionalDocuments' : singleDocumentField(documentType);
    if (field === null) {
      throw new BadRequestException(appError('DOCUMENT_TYPE_INVALID'));
    }
    const establishment = await this.establishmentModel
      .findById(id)
      .select(`ownerId status legalDocuments.${field}`)
      .lean<{
        _id: unknown;
        ownerId?: unknown;
        status?: unknown;
        legalDocuments?: Record<string, unknown> & {
          additionalDocuments?: Array<{ _id?: unknown; url?: unknown }>;
        };
      }>()
      .exec();
    if (!establishment) {
      throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
    }
    const access = establishmentAccessFor(establishment, viewer);
    if (access === 'none') {
      throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
    }
    if (access === 'public') {
      throw new ForbiddenException(appError('ESTABLISHMENT_NOT_YOURS'));
    }
    const path = additional
      ? establishment.legalDocuments?.additionalDocuments?.find(
          entry => String(entry._id) === documentId?.toLowerCase(),
        )?.url
      : establishment.legalDocuments?.[field];
    if (!isEstablishmentDocumentPath(id, path)) {
      throw new NotFoundException(appError('FILE_NOT_FOUND'));
    }
    return path;
  }

  async getStats(id: string): Promise<{
    totalOffers: number;
    completedOrders: number;
    averageRating: number;
    totalReviews: number;
  }> {
    const establishment = await this.findById(id);

    return {
      totalOffers: establishment.totalOffers,
      completedOrders: establishment.completedOrders,
      averageRating: establishment.averageRating,
      totalReviews: establishment.totalReviews,
    };
  }

  /**
   * Records an uploaded legal document (its private object path) on the
   * establishment. Answers the establishment and `releasedPath`: the private
   * object the document replaced, for the caller to delete now that the write
   * is saved (`releasedDocumentPath`), or null.
   *
   * A single-document type is written compare-and-set on the path it read
   * (`writeDocumentField`): 409 `DOCUMENT_CHANGED_MEANWHILE` when another
   * write keeps changing it. Throws only when nothing was written, so the
   * caller can delete the object it stored for this write.
   */
  async uploadDocument(
    establishmentId: string,
    documentType: DocumentType,
    documentPath: string,
    metadata: {
      fileName: string;
      fileSize: number;
      mimeType: string;
      uploadedBy: string;
      expiryDate?: Date | undefined;
      notes?: string | undefined;
    },
    userId: string,
    userRole: string,
    assignedEstablishmentId?: string,
  ): Promise<LegalDocumentWrite> {
    const viewer = { userId, role: userRole, assignedEstablishmentId };
    const documentMetadata: DocumentMetadata = {
      fileName: metadata.fileName,
      fileSize: metadata.fileSize,
      mimeType: metadata.mimeType,
      uploadedAt: new Date(),
      uploadedBy: userId,
      verified: false,
      expiryDate: metadata.expiryDate,
      notes: metadata.notes,
    };

    let establishment: EstablishmentDocument;
    let previousPath: unknown;
    if (documentType === DocumentType.ADDITIONAL) {
      establishment = await this.findById(establishmentId);
      this.assertMayManage(establishment, viewer);
      // One atomic push: two additions never overwrite each other.
      await this.establishmentModel
        .updateOne(
          { _id: establishment._id },
          {
            $push: {
              'legalDocuments.additionalDocuments': {
                type: metadata.notes ?? 'Additional Document',
                url: documentPath,
                metadata: documentMetadata,
              },
            },
          },
        )
        .exec();
    } else {
      ({ establishment, previous: previousPath } = await this.writeDocumentField(
        establishmentId,
        viewer,
        documentType,
        { path: documentPath, metadata: documentMetadata },
      ));
    }

    // The owner's `GET /establishments/:id` shows the legal documents.
    await this.forgetEstablishmentDetail(establishmentId);

    // ✅ EVENT: Emit document uploaded event
    try {
      const event = new EstablishmentDocumentUploadedEvent(
        establishmentId,
        establishment.ownerId.toString(),
        establishment.name,
        documentType,
        documentPath,
        userId,
        {
          fileName: metadata.fileName,
          fileSize: metadata.fileSize,
          mimeType: metadata.mimeType,
          expiryDate: metadata.expiryDate,
        },
      );
      this.eventEmitter.emit('establishment.document.uploaded', event);
      this.logger.log(
        `Event emitted: establishment.document.uploaded (${documentType}) for ${establishmentId}`,
      );
    } catch (error) {
      this.logger.error(
        `Failed to emit establishment.document.uploaded event: ${error instanceof Error ? error.message : 'Unknown error'}`,
      );
    }

    return {
      establishment,
      releasedPath: releasedDocumentPath(establishmentId, previousPath, documentPath),
    };
  }

  /**
   * Whether any establishment still stores `path` as a legal document. A
   * failed upload's object is deleted only when this answers false, so a
   * write that landed although it reported a failure keeps its file.
   */
  async isDocumentPathStored(path: string): Promise<boolean> {
    const holder = await this.establishmentModel
      .exists({
        $or: [
          ...Object.values(DOCUMENT_PATH_FIELDS).map(field => ({
            [`legalDocuments.${field}`]: path,
          })),
          { 'legalDocuments.additionalDocuments.url': path },
        ],
      })
      .setOptions({ includeDeleted: true })
      .exec();
    return holder !== null;
  }

  /**
   * Writes (`next`) or clears (`null`) one single-document field, with its
   * metadata, compare-and-set on the path it read, so a write never lands on
   * a value it did not see: the caller releases exactly the path this write
   * replaced (`previous`). When another write changed the field in between,
   * it reads again and retries once (the permission is checked again too);
   * when that loses as well, 409 `DOCUMENT_CHANGED_MEANWHILE` and nothing
   * is written.
   */
  private async writeDocumentField(
    establishmentId: string,
    viewer: EstablishmentViewer,
    documentType: DocumentType,
    next: { path: string; metadata: DocumentMetadata } | null,
    { requireDocuments = false }: { requireDocuments?: boolean } = {},
  ): Promise<{ establishment: EstablishmentDocument; previous: unknown }> {
    for (let attempt = 1; ; attempt++) {
      const establishment = await this.findById(establishmentId);
      this.assertMayManage(establishment, viewer);
      if (requireDocuments && !establishment.legalDocuments) {
        throw new BadRequestException(appError('DOCUMENTS_NOT_FOUND'));
      }
      if (documentType === DocumentType.ADDITIONAL) {
        throw new BadRequestException(appError('DOCUMENT_ID_REQUIRED'));
      }
      const field = singleDocumentField(documentType);
      if (field === null) {
        throw new BadRequestException(appError('DOCUMENT_TYPE_INVALID'));
      }
      const pathKey = `legalDocuments.${field}`;
      const metadataKey = `legalDocuments.${DOCUMENT_METADATA_FIELDS[field]}`;
      const previous: unknown = establishment.legalDocuments?.[field];
      const written = await this.establishmentModel
        .updateOne(
          // `null` matches a field never set as well as one cleared.
          { _id: establishment._id, [pathKey]: previous ?? null },
          next === null
            ? { $unset: { [pathKey]: '', [metadataKey]: '' } }
            : { $set: { [pathKey]: next.path, [metadataKey]: next.metadata } },
        )
        .exec();
      if (written.matchedCount === 1) {
        return { establishment, previous };
      }
      if (attempt >= DOCUMENT_WRITE_ATTEMPTS) {
        throw new ConflictException(appError('DOCUMENT_CHANGED_MEANWHILE'));
      }
    }
  }

  /**
   * Drops the cached `GET /establishments/:id` read after a write that is
   * already saved (a legal document, the shop's own pause). Best-effort: a
   * cache failure is logged and neither fails the request nor skips what
   * follows the write (releasing the replaced object).
   */
  async forgetEstablishmentDetail(establishmentId: string): Promise<void> {
    try {
      await this.cacheService.del(establishmentDetailCacheKey(establishmentId));
    } catch (error) {
      this.logger.warn(
        `Could not drop the cached read of establishment ${establishmentId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Verify a document (admin only)
   */
  async verifyDocument(
    establishmentId: string,
    documentType: DocumentType,
    verifiedBy: string,
    notes?: string,
  ): Promise<EstablishmentDocument> {
    const establishment = await this.findById(establishmentId);

    if (!establishment.legalDocuments) {
      throw new BadRequestException(appError('DOCUMENTS_NOT_FOUND'));
    }

    const verificationData = {
      verified: true,
      verifiedAt: new Date(),
      verifiedBy,
      notes,
    };

    // Update verification status based on document type
    switch (documentType) {
      case DocumentType.BUSINESS_LICENSE:
        if (establishment.legalDocuments.businessLicenseMetadata) {
          establishment.legalDocuments.businessLicenseMetadata = {
            ...establishment.legalDocuments.businessLicenseMetadata,
            ...verificationData,
          };
        }
        break;

      case DocumentType.FOOD_SAFETY_LICENSE:
        if (establishment.legalDocuments.foodSafetyLicenseMetadata) {
          establishment.legalDocuments.foodSafetyLicenseMetadata = {
            ...establishment.legalDocuments.foodSafetyLicenseMetadata,
            ...verificationData,
          };
        }
        break;

      case DocumentType.INSURANCE_DOCUMENT:
        if (establishment.legalDocuments.insuranceDocumentMetadata) {
          establishment.legalDocuments.insuranceDocumentMetadata = {
            ...establishment.legalDocuments.insuranceDocumentMetadata,
            ...verificationData,
          };
        }
        break;

      case DocumentType.TAX_CERTIFICATE:
        if (establishment.legalDocuments.taxCertificateMetadata) {
          establishment.legalDocuments.taxCertificateMetadata = {
            ...establishment.legalDocuments.taxCertificateMetadata,
            ...verificationData,
          };
        }
        break;

      case DocumentType.OWNER_ID_DOCUMENT:
        if (establishment.legalDocuments.ownerIdDocumentMetadata) {
          establishment.legalDocuments.ownerIdDocumentMetadata = {
            ...establishment.legalDocuments.ownerIdDocumentMetadata,
            ...verificationData,
          };
        }
        break;

      case DocumentType.ADDITIONAL:
        throw new BadRequestException(appError('DOCUMENT_ID_REQUIRED'));

      default:
        throw new BadRequestException(appError('DOCUMENT_TYPE_INVALID'));
    }

    await establishment.save();
    // The owner's `GET /establishments/:id` shows the legal documents.
    await this.forgetEstablishmentDetail(establishmentId);

    // Check if all required documents are verified
    const allDocumentsVerified =
      establishment.legalDocuments.businessLicenseMetadata?.verified === true &&
      establishment.legalDocuments.foodSafetyLicenseMetadata?.verified === true;

    // ✅ EVENT: Emit document verified event
    try {
      // Get verifier email (would need to fetch from users service in real implementation)
      const verifiedByEmail = 'admin@example.com'; // Placeholder

      const event = new EstablishmentDocumentVerifiedEvent(
        establishmentId,
        establishment.ownerId.toString(),
        establishment.name,
        documentType,
        verifiedBy,
        verifiedByEmail,
        allDocumentsVerified,
        notes,
      );
      this.eventEmitter.emit('establishment.document.verified', event);
      this.logger.log(
        `Event emitted: establishment.document.verified (${documentType}) for ${establishmentId}`,
      );
    } catch (error) {
      this.logger.error(
        `Failed to emit establishment.document.verified event: ${error instanceof Error ? error.message : 'Unknown error'}`,
      );
    }

    return establishment;
  }

  /**
   * Removes a legal document from an establishment. Answers the establishment
   * and `releasedPath`: the private object it held, for the caller to delete
   * now that the write is saved (`releasedDocumentPath`), or null.
   *
   * Compare-and-set on the path it read (`writeDocumentField`): a document
   * uploaded meanwhile is the one removed and released, never the stale read;
   * 409 `DOCUMENT_CHANGED_MEANWHILE` when another write keeps changing it.
   */
  async deleteDocument(
    establishmentId: string,
    documentType: DocumentType,
    userId: string,
    userRole: string,
    assignedEstablishmentId?: string,
  ): Promise<LegalDocumentWrite> {
    const isAdminDeletion = userRole === 'admin';
    const { establishment, previous } = await this.writeDocumentField(
      establishmentId,
      { userId, role: userRole, assignedEstablishmentId },
      documentType,
      null,
      { requireDocuments: true },
    );

    // The owner's `GET /establishments/:id` shows the legal documents.
    await this.forgetEstablishmentDetail(establishmentId);

    // ✅ EVENT: Emit document deleted event
    try {
      const event = new EstablishmentDocumentDeletedEvent(
        establishmentId,
        establishment.ownerId.toString(),
        establishment.name,
        documentType,
        userId,
        isAdminDeletion,
        isAdminDeletion ? 'Admin deleted document' : 'Owner deleted document',
      );
      this.eventEmitter.emit('establishment.document.deleted', event);
      this.logger.log(
        `Event emitted: establishment.document.deleted (${documentType}) for ${establishmentId}`,
      );
    } catch (error) {
      this.logger.error(
        `Failed to emit establishment.document.deleted event: ${error instanceof Error ? error.message : 'Unknown error'}`,
      );
    }

    return {
      establishment,
      releasedPath: releasedDocumentPath(establishmentId, previous, undefined),
    };
  }

  /**
   * Builds $lookup + $unwind stages to join owner (user) data.
   * Uses the pipeline form of $lookup for field-level projection,
   * reducing network I/O compared to populate().
   * @param fields - Owner fields to project (default: firstName, lastName, email)
   * @see https://www.mongodb.com/docs/manual/reference/operator/aggregation/lookup/#join-conditions-and-subqueries-on-a-joined-collection
   */
  private getOwnerLookupStages(
    fields: string[] = ['firstName', 'lastName', 'email'],
  ): PipelineStage[] {
    const projection: Record<string, 1> = { _id: 1 };
    for (const field of fields) {
      projection[field] = 1;
    }

    return [
      {
        $lookup: {
          from: 'users',
          let: { ownerObjId: '$ownerId' },
          pipeline: [
            { $match: { $expr: { $eq: ['$_id', '$$ownerObjId'] } } },
            { $project: projection },
          ],
          as: 'ownerId',
        },
      },
      {
        $unwind: {
          path: '$ownerId',
          preserveNullAndEmptyArrays: true,
        },
      },
    ];
  }

  /**
   * Read-only findById with $lookup for API responses.
   * Returns a lean object with populated owner — used by controllers.
   * Mutation callers should use findById() which returns a Mongoose document.
   */
  async findByIdWithOwner(id: string): Promise<EstablishmentLean> {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException(appError('INVALID_ID'));
    }

    const cacheKey = establishmentDetailCacheKey(id);
    const result = await this.cacheService.getOrSet(
      cacheKey,
      async () => {
        const [establishment] = await this.establishmentModel.aggregate<EstablishmentLean>([
          { $match: { _id: new Types.ObjectId(id) } },
          { $limit: 1 },
          ...this.getOwnerLookupStages(['firstName', 'lastName', 'email', 'phoneNumber']),
        ]);

        if (!establishment) {
          throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
        }

        return establishment;
      },
      EstablishmentsService.TTL_ESTABLISHMENT,
    );
    return result;
  }

  /**
   * `GET /establishments/:id`: the establishment as this caller may see it
   * (see `establishmentViewFor`). The lookup is cached once per establishment
   * for every caller; the caller's view is cut from that copy per request and
   * never written back, so the cache key carries no viewer.
   *
   * A never-approved establishment the caller may not see is answered exactly
   * like an unknown id.
   */
  async findByIdForViewer(
    id: string,
    viewer: EstablishmentViewer,
  ): Promise<Record<string, unknown>> {
    const establishment = await this.findByIdWithOwner(id);
    const view = establishmentViewFor(establishment as Record<string, unknown>, viewer);
    if (view === null) {
      throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
    }
    return view;
  }

  /**
   * Retrieve all establishments belonging to a given organization.
   * Used by the Organizations controller to list locations under one org.
   */
  async findByOrganizationId(
    organizationId: string,
    page: number = 1,
    limit: number = 50,
  ): Promise<FindAllResult> {
    const safeLimit = Math.min(limit, 100);
    const skip = (page - 1) * safeLimit;

    const query = { organizationId: new Types.ObjectId(organizationId) };

    const [establishments, total] = await Promise.all([
      this.establishmentModel
        .find(query)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(safeLimit)
        .lean(),
      this.establishmentModel.countDocuments(query),
    ]);

    return { establishments, total };
  }
}
