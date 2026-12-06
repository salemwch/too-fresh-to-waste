import {
  Injectable,
  Logger,
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, PipelineStage, isValidObjectId } from 'mongoose';

import { OffersService } from '../../offers/offers.service';
import { Offer, OfferDocument, OfferStatus } from '../../offers/schemas/offer.schema';
import { paidPriceStages } from '../../offers/utils/paid-price.stages';
import {
  judgedStatus,
  ruleFor,
  windowStillOpen,
} from '../../offers/utils/offer-status-machine.util';
import {
  AdminOfferQueryDto,
  AdminOfferDeletedQueryDto,
  BulkOfferAction,
  BulkOfferActionDto,
  LowPickupRateQueryDto,
  PriceViolationQueryDto,
  ExportOffersQueryDto,
} from '../dto/admin-offer-query.dto';
import { AdminAction } from '../interfaces/admin-analytics.interface';
import { AdminAuditService } from './admin-audit.service';

import { appError, type ErrorCode } from '../../common/errors';
// ─── Interfaces ──────────────────────────────────────────────────────────────

import { RegexSecurityUtil } from '../../common/utils/regex-security.util';

/** Stateless; module scope so specs building the class by prototype still have it. */
const searchRegex = new RegexSecurityUtil();

/**
 * What a single route answers for an offer already as asked (shown, hidden):
 * nothing to do, so the bulk action counts it processed, not failed.
 */
const ALREADY_AS_ASKED: ErrorCode = 'OFFER_STATE_UNCHANGED';

/**
 * What the bulk action lists for an offer it did not finish: the one a
 * failure that is not a refusal stopped it at (its state is not known), and
 * every one after it (not tried).
 */
const NOT_DONE: ErrorCode = 'BULK_ACTION_INTERRUPTED';

/**
 * The code a request was refused with (a 4xx thrown with `appError`), or
 * undefined for anything else: a failure, not a refusal.
 */
function refusalCode(error: unknown): ErrorCode | undefined {
  if (!(error instanceof HttpException) || error.getStatus() >= 500) {
    return undefined;
  }
  // `getResponse()` is the `appError` body, another object, or a plain string
  // (whose `code` is undefined).
  const code = (error.getResponse() as { code?: unknown }).code;
  return typeof code === 'string' ? (code as ErrorCode) : undefined;
}

/** What `bulkAction` did; see there. */
export interface BulkOfferOutcome {
  processed: number;
  failed: string[];
  failedReasons: Record<string, ErrorCode>;
  action: BulkOfferAction;
}

export interface OfferStats {
  countByStatus: Record<string, number>;
  totalOffers: number;
  totalActiveBags: number;
  totalSoldBags: number;
  totalRevenueSaved: number;
  avgDiscountPercentage: number;
  platformPickupRate: number;
  featuredCount: number;
  topCategories: Array<{ category: string; count: number }>;
  offersByType: Record<string, number>;
}

interface CreateAuditParams {
  adminId: string;
  adminEmail: string;
  ipAddress: string;
  userAgent: string;
}

// ─── Service ─────────────────────────────────────────────────────────────────

@Injectable()
export class OfferManagementService {
  private readonly logger = new Logger(OfferManagementService.name);

  constructor(
    @InjectModel(Offer.name)
    private readonly offerModel: Model<OfferDocument>,
    private readonly auditService: AdminAuditService,
    private readonly offersService: OffersService,
  ) {}

  // ── Find Single Offer ──────────────────────────────────────────────────────

  async findById(id: string): Promise<Record<string, unknown>> {
    if (!isValidObjectId(id)) {
      throw new BadRequestException(appError('INVALID_ID'));
    }

    const pipeline: PipelineStage[] = [
      { $match: { _id: new Types.ObjectId(id) } },
      {
        $lookup: {
          from: 'establishments',
          localField: 'establishmentId',
          foreignField: '_id',
          as: 'establishment',
          pipeline: [{ $project: { name: 1, type: 1, city: 1, status: 1 } }],
        },
      },
      { $unwind: { path: '$establishment', preserveNullAndEmptyArrays: true } },
      {
        $lookup: {
          from: 'users',
          localField: 'merchantId',
          foreignField: '_id',
          as: 'merchant',
          pipeline: [{ $project: { name: 1, email: 1 } }],
        },
      },
      { $unwind: { path: '$merchant', preserveNullAndEmptyArrays: true } },
      {
        $addFields: {
          id: { $toString: '$_id' },
          availableQuantity: {
            $subtract: ['$totalQuantity', { $add: ['$reservedQuantity', '$soldQuantity'] }],
          },
          pickupRate: {
            $cond: [
              { $gt: ['$totalQuantity', 0] },
              { $divide: ['$soldQuantity', '$totalQuantity'] },
              0,
            ],
          },
          isFeatured: { $or: ['$isFeaturedManual', '$isFeaturedAuto'] },
        },
      },
    ];

    const results = await this.offerModel.aggregate(pipeline).exec();
    const offer = results[0] as Record<string, unknown> | undefined;

    if (!offer) {
      throw new NotFoundException(appError('OFFER_NOT_FOUND'));
    }

    return offer;
  }

  // ── List All Offers ────────────────────────────────────────────────────────

  async listOffers(
    query: AdminOfferQueryDto,
  ): Promise<{ data: Record<string, unknown>[]; total: number; page: number; limit: number }> {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, 100);
    const skip = (page - 1) * limit;

    // Explicitly exclude deleted — the pre-aggregate middleware adds this,
    // but we include it here so the intent is clear.
    const match: Record<string, unknown> = { isDeleted: { $ne: true } };

    if (query.status) {
      match['status'] = query.status;
    }
    if (query.type) {
      match['type'] = query.type;
    }
    if (query.establishmentId) {
      if (!isValidObjectId(query.establishmentId)) {
        throw new BadRequestException(appError('INVALID_ID'));
      }
      match['establishmentId'] = new Types.ObjectId(query.establishmentId);
    }
    if (query.merchantId) {
      if (!isValidObjectId(query.merchantId)) {
        throw new BadRequestException(appError('INVALID_ID'));
      }
      match['merchantId'] = new Types.ObjectId(query.merchantId);
    }
    if (query.featured === true) {
      match['$or'] = [{ isFeaturedManual: true }, { isFeaturedAuto: true }];
    } else if (query.featured === false) {
      match['isFeaturedManual'] = false;
      match['isFeaturedAuto'] = false;
    }
    if (query.minDiscount !== undefined || query.maxDiscount !== undefined) {
      const discountRange: Record<string, number> = {};
      if (query.minDiscount !== undefined) {
        discountRange['$gte'] = query.minDiscount;
      }
      if (query.maxDiscount !== undefined) {
        discountRange['$lte'] = query.maxDiscount;
      }
      match['pricing.discountPercentage'] = discountRange;
    }
    if (query.dateFrom || query.dateTo) {
      const dateRange: Record<string, Date> = {};
      if (query.dateFrom) {
        dateRange['$gte'] = new Date(query.dateFrom);
      }
      if (query.dateTo) {
        dateRange['$lte'] = new Date(query.dateTo);
      }
      match['createdAt'] = dateRange;
    }
    if (query.search) {
      // Not $text: the Offer soft-delete middleware puts a $match before this
      // one, and $text is only legal in the first stage (it answered 500).
      searchRegex.addWordsSearch(match, query.search, ['title', 'description']);
    }

    const pipeline: PipelineStage[] = [
      { $match: match },
      {
        $lookup: {
          from: 'establishments',
          localField: 'establishmentId',
          foreignField: '_id',
          as: 'establishment',
          pipeline: [{ $project: { name: 1, type: 1, city: 1, status: 1 } }],
        },
      },
      { $unwind: { path: '$establishment', preserveNullAndEmptyArrays: true } },
      {
        $lookup: {
          from: 'users',
          localField: 'merchantId',
          foreignField: '_id',
          as: 'merchant',
          pipeline: [{ $project: { name: 1, email: 1 } }],
        },
      },
      { $unwind: { path: '$merchant', preserveNullAndEmptyArrays: true } },
      {
        $addFields: {
          availableQuantity: {
            $subtract: ['$totalQuantity', { $add: ['$reservedQuantity', '$soldQuantity'] }],
          },
          pickupRate: {
            $cond: [
              { $gt: ['$totalQuantity', 0] },
              { $divide: ['$soldQuantity', '$totalQuantity'] },
              0,
            ],
          },
          isFeatured: { $or: ['$isFeaturedManual', '$isFeaturedAuto'] },
        },
      },
      {
        $project: {
          title: 1,
          status: 1,
          type: 1,
          'pricing.originalPrice': 1,
          'pricing.discountedPrice': 1,
          'pricing.discountPercentage': 1,
          totalQuantity: 1,
          soldQuantity: 1,
          reservedQuantity: 1,
          availableQuantity: 1,
          pickupRate: 1,
          categories: 1,
          isActive: 1,
          isFeaturedManual: 1,
          isFeaturedAuto: 1,
          isFeatured: 1,
          availableFrom: 1,
          availableUntil: 1,
          viewCount: 1,
          favoriteCount: 1,
          createdAt: 1,
          publishedAt: 1,
          expiredAt: 1,
          establishment: 1,
          merchant: 1,
        },
      },
      { $sort: { createdAt: -1 } },
      {
        $facet: {
          data: [{ $skip: skip }, { $limit: limit }],
          total: [{ $count: 'count' }],
        },
      },
    ];

    const [result] = await this.offerModel.aggregate(pipeline);
    const total = (result?.total?.[0]?.count as number | undefined) ?? 0;

    return {
      data: (result?.data as Record<string, unknown>[]) ?? [],
      total,
      page,
      limit,
    };
  }

  // ── Platform Stats ─────────────────────────────────────────────────────────

  async getStats(): Promise<OfferStats> {
    const pipeline: PipelineStage[] = [
      { $match: { isDeleted: { $ne: true } } },
      {
        $facet: {
          countByStatus: [{ $group: { _id: '$status', count: { $sum: 1 } } }],
          totals: [
            // Each bag at what its buyers paid: a dynamic offer's last level is not it.
            ...paidPriceStages(),
            {
              $group: {
                _id: null,
                totalSoldBags: { $sum: '$soldQuantity' },
                totalRevenueSaved: {
                  $sum: { $multiply: ['$soldQuantity', '$paidPrice'] },
                },
                avgDiscount: { $avg: '$paidDiscountPercent' },
                totalActiveBags: {
                  $sum: {
                    $cond: [
                      { $eq: ['$status', OfferStatus.ACTIVE] },
                      {
                        $subtract: [
                          '$totalQuantity',
                          { $add: ['$reservedQuantity', '$soldQuantity'] },
                        ],
                      },
                      0,
                    ],
                  },
                },
              },
            },
          ],
          pickupRateBase: [
            {
              $match: { status: { $in: [OfferStatus.EXPIRED, OfferStatus.SOLD_OUT] } },
            },
            {
              $group: {
                _id: null,
                totalQuantity: { $sum: '$totalQuantity' },
                totalSold: { $sum: '$soldQuantity' },
              },
            },
          ],
          featuredCount: [
            {
              $match: { $or: [{ isFeaturedManual: true }, { isFeaturedAuto: true }] },
            },
            { $count: 'count' },
          ],
          topCategories: [
            { $unwind: '$categories' },
            { $group: { _id: '$categories', count: { $sum: 1 } } },
            { $sort: { count: -1 } },
            { $limit: 10 },
          ],
          offersByType: [{ $group: { _id: '$type', count: { $sum: 1 } } }],
        },
      },
    ];

    const [result] = await this.offerModel.aggregate(pipeline);

    const countByStatus = Object.fromEntries(
      ((result.countByStatus as Array<{ _id: string; count: number }>) ?? []).map(s => [
        s._id,
        s.count,
      ]),
    );
    const totals = (result.totals as Array<Record<string, number>>)?.[0] ?? {};
    const pickupBase = (result.pickupRateBase as Array<Record<string, number>>)?.[0];
    const pickupTotalQty = pickupBase?.['totalQuantity'] ?? 0;
    const pickupTotalSold = pickupBase?.['totalSold'] ?? 0;
    const pickupRate = pickupTotalQty > 0 ? pickupTotalSold / pickupTotalQty : 0;

    return {
      countByStatus,
      totalOffers: Object.values(countByStatus).reduce((a, b) => a + b, 0),
      totalActiveBags: totals['totalActiveBags'] ?? 0,
      totalSoldBags: totals['totalSoldBags'] ?? 0,
      totalRevenueSaved: Math.round((totals['totalRevenueSaved'] ?? 0) * 100) / 100,
      avgDiscountPercentage: Math.round((totals['avgDiscount'] ?? 0) * 10) / 10,
      platformPickupRate: Math.round(pickupRate * 1000) / 1000,
      featuredCount: (result.featuredCount as Array<{ count: number }>)?.[0]?.count ?? 0,
      topCategories: ((result.topCategories as Array<{ _id: string; count: number }>) ?? []).map(
        c => ({ category: c._id, count: c.count }),
      ),
      offersByType: Object.fromEntries(
        ((result.offersByType as Array<{ _id: string; count: number }>) ?? []).map(t => [
          t._id,
          t.count,
        ]),
      ),
    };
  }

  // ── Low Pickup Rate ────────────────────────────────────────────────────────

  async getLowPickupRate(
    query: LowPickupRateQueryDto,
  ): Promise<{ data: Record<string, unknown>[]; total: number }> {
    const threshold = query.threshold ?? 0.2;
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, 100);
    const skip = (page - 1) * limit;

    const pipeline: PipelineStage[] = [
      {
        $match: {
          isDeleted: { $ne: true },
          status: { $in: [OfferStatus.EXPIRED, OfferStatus.SOLD_OUT] },
          totalQuantity: { $gt: 0 },
        },
      },
      {
        $addFields: {
          pickupRate: { $divide: ['$soldQuantity', '$totalQuantity'] },
        },
      },
      { $match: { pickupRate: { $lt: threshold } } },
      {
        $lookup: {
          from: 'establishments',
          localField: 'establishmentId',
          foreignField: '_id',
          as: 'establishment',
          pipeline: [{ $project: { name: 1, type: 1 } }],
        },
      },
      { $unwind: { path: '$establishment', preserveNullAndEmptyArrays: true } },
      {
        $project: {
          title: 1,
          status: 1,
          'pricing.discountPercentage': 1,
          'pricing.discountedPrice': 1,
          totalQuantity: 1,
          soldQuantity: 1,
          pickupRate: 1,
          categories: 1,
          availableFrom: 1,
          availableUntil: 1,
          expiredAt: 1,
          establishment: 1,
        },
      },
      { $sort: { pickupRate: 1 } },
      {
        $facet: {
          data: [{ $skip: skip }, { $limit: limit }],
          total: [{ $count: 'count' }],
        },
      },
    ];

    const [result] = await this.offerModel.aggregate(pipeline);
    return {
      data: (result?.data as Record<string, unknown>[]) ?? [],
      total: (result?.total?.[0]?.count as number | undefined) ?? 0,
    };
  }

  // ── Price Violations ───────────────────────────────────────────────────────

  async getPriceViolations(
    query: PriceViolationQueryDto,
  ): Promise<{ data: Record<string, unknown>[]; total: number }> {
    const minDiscount = query.minDiscount ?? 30;
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, 100);
    const skip = (page - 1) * limit;

    const pipeline: PipelineStage[] = [
      {
        $match: {
          isDeleted: { $ne: true },
          status: { $in: [OfferStatus.ACTIVE, OfferStatus.DRAFT] },
          'pricing.discountPercentage': { $lt: minDiscount },
        },
      },
      {
        $lookup: {
          from: 'establishments',
          localField: 'establishmentId',
          foreignField: '_id',
          as: 'establishment',
          pipeline: [{ $project: { name: 1, type: 1 } }],
        },
      },
      { $unwind: { path: '$establishment', preserveNullAndEmptyArrays: true } },
      {
        $lookup: {
          from: 'users',
          localField: 'merchantId',
          foreignField: '_id',
          as: 'merchant',
          pipeline: [{ $project: { name: 1, email: 1 } }],
        },
      },
      { $unwind: { path: '$merchant', preserveNullAndEmptyArrays: true } },
      {
        $project: {
          title: 1,
          status: 1,
          'pricing.originalPrice': 1,
          'pricing.discountedPrice': 1,
          'pricing.discountPercentage': 1,
          availableFrom: 1,
          availableUntil: 1,
          createdAt: 1,
          establishment: 1,
          merchant: 1,
        },
      },
      { $sort: { 'pricing.discountPercentage': 1 } },
      {
        $facet: {
          data: [{ $skip: skip }, { $limit: limit }],
          total: [{ $count: 'count' }],
        },
      },
    ];

    const [result] = await this.offerModel.aggregate(pipeline);
    return {
      data: (result?.data as Record<string, unknown>[]) ?? [],
      total: (result?.total?.[0]?.count as number | undefined) ?? 0,
    };
  }

  // ── Bulk Action ────────────────────────────────────────────────────────────

  /**
   * Runs the action on each offer, one at a time, through the rule its
   * single admin route runs (`OffersService.applyAdminOfferAction`), so the
   * bulk action cannot drift from it: same guards, same stored fields, same
   * refusals. The cached discovery lists are purged once, after the last
   * offer, and only when an offer was written.
   *
   * - `processed` counts the offers the action leaves as asked: those it
   *   wrote, and those already so (the single route answers
   *   OFFER_STATE_UNCHANGED for them), so a retry after a partial refusal
   *   reports them all.
   * - `failed` lists, in request order, the offers left as they were, and
   *   `failedReasons` the error code the single route refuses each with
   *   (OFFER_HAS_RESERVATIONS, OFFER_CANNOT_TOGGLE, OFFER_NOT_FOUND for a
   *   missing or deleted one, OFFER_CHANGED).
   * - An id sent twice is run, and counted, once.
   *
   * Anything other than a refusal (the database drops the connection, a
   * 5xx) stops the action at that offer: it and every offer after it are
   * listed in `failed` as BULK_ACTION_INTERRUPTED, and the error is logged.
   * The offers before it stay written, so the answer still says which were
   * applied, and they are purged and audited like any others: an error
   * response would say nothing of them (a 5xx carries no details).
   */
  async bulkAction(dto: BulkOfferActionDto, audit: CreateAuditParams): Promise<BulkOfferOutcome> {
    if (dto.action === 'delete' && !dto.reason) {
      throw new BadRequestException(appError('REASON_REQUIRED'));
    }

    let processed = 0;
    let written = 0;
    const failed: string[] = [];
    const failedReasons: Record<string, ErrorCode> = {};
    const offerIds = [...new Set(dto.offerIds)];
    let interruptedAt: string | undefined;
    for (const [index, offerId] of offerIds.entries()) {
      const outcome = await this.applyToOne(offerId, dto, audit.adminId);
      if (outcome === undefined) {
        processed += 1;
        written += 1;
      } else if (outcome === ALREADY_AS_ASKED) {
        processed += 1;
      } else if (typeof outcome === 'string') {
        failed.push(offerId);
        failedReasons[offerId] = outcome;
      } else {
        interruptedAt = offerId;
        this.logger.error(
          `Admin bulk action "${dto.action}" stopped at offer ${offerId} ` +
            `(${index} of ${offerIds.length} done): ${String(outcome.error)}`,
          outcome.error instanceof Error ? outcome.error.stack : undefined,
        );
        for (const notDone of offerIds.slice(index)) {
          failed.push(notDone);
          failedReasons[notDone] = NOT_DONE;
        }
        break;
      }
    }

    if (written > 0) {
      await this.offersService.purgeDiscoveryListsAfter(dto.action);
    }

    await this.auditService.createAuditLog({
      adminId: audit.adminId,
      adminEmail: audit.adminEmail,
      action: AdminAction.BULK_OPERATION,
      targetType: 'offer',
      reason: dto.reason,
      newValue: {
        action: dto.action,
        offerCount: String(processed),
        offerIds: dto.offerIds.join(','),
        ...(interruptedAt !== undefined ? { interruptedAt } : {}),
      },
      ipAddress: audit.ipAddress,
      userAgent: audit.userAgent,
    });

    this.logger.log(
      `Admin bulk action "${dto.action}" on ${processed} offers by ${audit.adminEmail}`,
    );

    return { processed, failed, failedReasons, action: dto.action };
  }

  /**
   * What the single route did to this offer: undefined once it is written,
   * the code it refuses the offer with, or `{ error }` for anything that is
   * not a refusal (the action stops there).
   */
  private async applyToOne(
    offerId: string,
    dto: BulkOfferActionDto,
    adminId: string,
  ): Promise<ErrorCode | { error: unknown } | undefined> {
    try {
      await this.offersService.applyAdminOfferAction(offerId, dto.action, adminId, dto.reason);
      return undefined;
    } catch (error) {
      return refusalCode(error) ?? { error };
    }
  }

  // ── Deleted Offers ─────────────────────────────────────────────────────────

  async getDeletedOffers(
    query: AdminOfferDeletedQueryDto,
  ): Promise<{ data: Record<string, unknown>[]; total: number }> {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, 100);
    const skip = (page - 1) * limit;

    const match: Record<string, unknown> = { isDeleted: true };

    if (query.deletedBy) {
      if (!isValidObjectId(query.deletedBy)) {
        throw new BadRequestException(appError('INVALID_ID'));
      }
      match['deletedBy'] = query.deletedBy;
    }
    if (query.dateFrom || query.dateTo) {
      const range: Record<string, Date> = {};
      if (query.dateFrom) {
        range['$gte'] = new Date(query.dateFrom);
      }
      if (query.dateTo) {
        range['$lte'] = new Date(query.dateTo);
      }
      match['deletedAt'] = range;
    }

    // Use find() with setOptions to bypass the pre-find soft-delete middleware
    const [data, total] = await Promise.all([
      this.offerModel
        .find(match)
        .setOptions({ includeDeleted: true } as Record<string, unknown>)
        .sort({ deletedAt: -1 })
        .skip(skip)
        .limit(limit)
        .select(
          'title status pricing.discountedPrice pricing.discountPercentage totalQuantity soldQuantity deletedAt deletedBy deletionReason establishmentId createdAt',
        )
        .populate('establishmentId', 'name')
        .lean(),
      this.offerModel
        .countDocuments(match)
        .setOptions({ includeDeleted: true } as Record<string, unknown>),
    ]);

    return { data: data as unknown as Record<string, unknown>[], total };
  }

  // ── Restore Offer ──────────────────────────────────────────────────────────

  /**
   * Undoes a deletion. The offer comes back in the status the offer status
   * machine allows (`OFFER_STATUS_RULES`): DRAFT when its row allows moving
   * to DRAFT, otherwise the status deletion left it in. A SUSPENDED one stays
   * SUSPENDED: a restore does not lift moderation. Deletion leaves an
   * offer CANCELLED, and a cancelled offer does not become a draft: from
   * DRAFT its window moves, which would put it back on sale with its old sold
   * count and pickup slot counters. A restored offer goes back on sale the
   * way any cancelled one does, through reactivation (new dates, counts
   * reset), or by undoing the cancel inside the window it still has.
   *
   * The write applies only to the offer as it was read (still deleted, same
   * status), so a concurrent restore or change is never written over.
   *
   * A Surprise Bag offer is not restored (OFFER_RESTORE_DAILY_BAG): its deletion
   * let go of its day, which may hold a new offer since; the shop puts the
   * day on sale again instead. Nothing writes `listingId` after creation.
   */
  async restoreOffer(offerId: string, audit: CreateAuditParams): Promise<Record<string, unknown>> {
    if (!isValidObjectId(offerId)) {
      throw new BadRequestException(appError('INVALID_ID'));
    }

    const offer = await this.offerModel
      .findOne({ _id: offerId, isDeleted: true })
      .setOptions({ includeDeleted: true } as Record<string, unknown>)
      .lean();

    if (!offer) {
      throw new NotFoundException(appError('DELETED_OFFER_NOT_FOUND'));
    }
    if (offer.listingId) {
      throw new BadRequestException(appError('OFFER_RESTORE_DAILY_BAG'));
    }

    const rule = ruleFor(judgedStatus(offer.status, windowStillOpen(offer.availableUntil)));
    // A suspension survives the restore: still under moderation, lifted only
    // by an administrator's reactivation, not by coming back as a draft.
    const keepsItsStatus =
      offer.status === OfferStatus.SUSPENDED || !rule.next.has(OfferStatus.DRAFT);
    const status = keepsItsStatus ? offer.status : OfferStatus.DRAFT;

    const restored = await this.offerModel
      .findOneAndUpdate(
        { _id: new Types.ObjectId(offerId), isDeleted: true, status: offer.status },
        {
          isDeleted: false,
          $unset: { deletedAt: '', deletedBy: '', deletionReason: '' },
          status,
          isActive: false,
        },
        { new: true },
      )
      .setOptions({ includeDeleted: true } as Record<string, unknown>)
      .lean();

    if (!restored) {
      // Restored by someone else meanwhile (no longer deleted), or changed.
      const stillDeleted = await this.offerModel
        .exists({ _id: offerId, isDeleted: true })
        .setOptions({ includeDeleted: true } as Record<string, unknown>);
      throw stillDeleted
        ? new ConflictException(appError('OFFER_CHANGED'))
        : new NotFoundException(appError('DELETED_OFFER_NOT_FOUND'));
    }

    await this.auditService.createAuditLog({
      adminId: audit.adminId,
      adminEmail: audit.adminEmail,
      action: AdminAction.OFFER_RESTORED,
      targetType: 'offer',
      targetId: offerId,
      reason: 'Admin restore from deletion',
      previousValue: { isDeleted: 'true', status: String(offer.status) },
      newValue: { isDeleted: 'false', status: String(status) },
      ipAddress: audit.ipAddress,
      userAgent: audit.userAgent,
    });

    this.logger.log(`Offer ${offerId} restored by admin ${audit.adminEmail}`);
    return restored as Record<string, unknown>;
  }

  // ── Export ─────────────────────────────────────────────────────────────────

  async exportOffers(
    query: ExportOffersQueryDto,
    audit: CreateAuditParams,
  ): Promise<{ data: string; filename: string; contentType: string }> {
    const firstPage = await this.listOffers({ ...query, page: 1, limit: 100 });
    let allData = [...firstPage.data];

    if (firstPage.total > 100) {
      const pages = Math.min(Math.ceil(firstPage.total / 100), 50); // cap at 5 000
      for (let p = 2; p <= pages; p++) {
        const page = await this.listOffers({ ...query, page: p, limit: 100 });
        allData = allData.concat(page.data);
      }
    }

    const timestamp = new Date().toISOString().slice(0, 10);

    await this.auditService.createAuditLog({
      adminId: audit.adminId,
      adminEmail: audit.adminEmail,
      action: AdminAction.DATA_EXPORT,
      targetType: 'offer',
      newValue: { exportedCount: String(allData.length), format: query.format ?? 'json' },
      ipAddress: audit.ipAddress,
      userAgent: audit.userAgent,
    });

    if (query.format === 'csv') {
      return {
        data: this.toCsv(allData),
        filename: `offers-export-${timestamp}.csv`,
        contentType: 'text/csv',
      };
    }

    return {
      data: JSON.stringify(allData, null, 2),
      filename: `offers-export-${timestamp}.json`,
      contentType: 'application/json',
    };
  }

  private toCsv(rows: Record<string, unknown>[]): string {
    if (rows.length === 0) {
      return '';
    }

    const flatRow = (obj: Record<string, unknown>, prefix = ''): Record<string, string> => {
      const out: Record<string, string> = {};
      for (const [key, value] of Object.entries(obj)) {
        const fullKey = prefix ? `${prefix}.${key}` : key;
        if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
          Object.assign(out, flatRow(value as Record<string, unknown>, fullKey));
        } else {
          out[fullKey] = Array.isArray(value) ? value.join(';') : String(value ?? '');
        }
      }
      return out;
    };

    const flatRows = rows.map(r => flatRow(r));
    const headers = [...new Set(flatRows.flatMap(Object.keys))];
    const csvLines = [
      headers.join(','),
      ...flatRows.map(row => headers.map(h => `"${(row[h] ?? '').replace(/"/g, '""')}"`).join(',')),
    ];
    return csvLines.join('\n');
  }
}
