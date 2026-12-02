import {
  SUPPORT_EMAIL,
  type EstablishmentSuspensionKind,
  type SuspensionOpenOrderChoice,
} from '@foodwaste/shared';
import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, PipelineStage } from 'mongoose';

import {
  AdminEstablishmentApprovedEvent,
  AdminEstablishmentRejectedEvent,
  AdminEstablishmentStatusChangedEvent,
  AdminEstablishmentSuspendedEvent,
  AdminEstablishmentReactivatedEvent,
  AdminEstablishmentVerifiedEvent,
  AdminEstablishmentReactivationScheduledEvent,
  EstablishmentTrialExtendedEvent,
  EstablishmentMarkedAsPaidEvent,
} from '../../common/events/admin-establishment.events';
import {
  IAdminEstablishmentDetail,
  IEstablishment,
  IEstablishmentOverview,
  IEstablishmentStats,
  IEstablishmentListResponse,
  ITodayPublishingStop,
} from '../../common/interfaces/establishment.interface';
import { EstablishmentMapper } from '../../common/mappers/establishment.mapper';
import { CacheService } from '../../common/services/cache.service';
import { StorePageRevalidationService } from '../../common/services/store-page-revalidation.service';
import { forgetStoreReads } from '../../establishments/utils/forget-store-reads.util';
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { LeanDocument } from '../../common/types/mongoose.types';
import { RegexSecurityUtil, type WordCondition } from '../../common/utils/regex-security.util';
import { BUSINESS_TIMEZONE } from '../../common/utils/timezone.util';
import {
  Establishment,
  EstablishmentDocument,
  EstablishmentStatus,
  EstablishmentType,
  type PublishingStop,
} from '../../establishments/schemas/establishment.schema';
import { ISendNotificationRequest } from '../../notifications/interfaces/notification.interfaces';
import { NotificationService } from '../../notifications/services/notification.service';
import {
  ADMIN_STOP_STATUSES,
  newTradingStop,
  reactivatedTradingState,
  tradingStateAfter,
  type TradingState,
  trialEndAtTunisMidnight,
} from '../../establishments/utils/store-trading.util';
import { claimPublicIdentity } from '../../establishments/utils/public-identity.util';
import {
  NotificationTrigger,
  NotificationPriority,
} from '../../notifications/types/notification.types';
import {
  establishmentApprovedCopy,
  establishmentRejectedCopy,
  establishmentStatusCopy,
  noticeLocale,
} from '../../notifications/i18n/notification-copy';
import type { AppLocale } from '../../common/i18n/request-locale';
import { websiteLink } from '../../common/utils/website-link';
import { Offer, OfferDocument, OfferStatus } from '../../offers/schemas/offer.schema';
import { FULFILLED_STATUSES } from '../../orders/constants/fulfilled-statuses.constant';
import { Order, OrderDocument, OrderStatus } from '../../orders/schemas/order.schema';
import {
  ApproveEstablishmentDto,
  UpdateEstablishmentStatusDto,
  EstablishmentSearchDto,
  EstablishmentStatsDto,
  ExtendTrialDto,
  MarkAsPaidDto,
  type PublishingStopLiftDto,
} from '../dto/establishment-management.dto';
import { publishingDayOf } from '../../offers/utils/publish-gate.util';
import {
  nextSubscriptionExpiry,
  toSubscriptionCycle,
} from '../../subscription/subscription-period';
import { AdminAction } from '../interfaces/admin-analytics.interface';
import { IEstablishmentManagementService } from '../interfaces/establishment-management.service.interface';
import { AdminAuditLogDocument } from '../schemas/admin-audit-log.schema';

import { AdminAuditService } from './admin-audit.service';
import { StoreStopService } from './store-stop.service';

import { appError } from '../../common/errors';
// MongoDB aggregation result interfaces
interface EstablishmentAggregationGroup {
  _id: string;
  count: number;
}

interface EstablishmentAggregationResult {
  establishmentsByType: EstablishmentAggregationGroup[];
  establishmentsByStatus: EstablishmentAggregationGroup[];
  activeLastThirtyDays: Array<{ count: number }>;
}

type EstablishmentAggregateLookupResult = NonNullable<
  Parameters<typeof EstablishmentMapper.toInterface>[0]
>;

/** The detail read: the establishment, its publishing stop, and who and what that stop names. */
type EstablishmentDetailLookupResult = EstablishmentAggregateLookupResult & {
  publishingStop?: PublishingStop;
  publishingStopBy?: Array<{ email?: string }>;
  publishingStopOffer?: Array<{ title?: string }>;
};

/**
 * Who stopped the shop and the offer whose cancel stopped it, looked up only
 * when a stop is stored (an absent `publishingStop` matches no `_id`).
 */
const PUBLISHING_STOP_LOOKUP_STAGES: PipelineStage[] = [
  {
    $lookup: {
      from: 'users',
      localField: 'publishingStop.by',
      foreignField: '_id',
      pipeline: [{ $project: { _id: 0, email: 1 } }],
      as: 'publishingStopBy',
    },
  },
  {
    $lookup: {
      from: 'offers',
      localField: 'publishingStop.offerId',
      foreignField: '_id',
      pipeline: [{ $project: { _id: 0, title: 1 } }],
      as: 'publishingStopOffer',
    },
  },
];

/**
 * Today's stop of the shop's publications, or null: none stored, or one from
 * an earlier day, which ended by itself (`assertPublishingNotStopped`).
 */
function todayPublishingStopOf(
  read: EstablishmentDetailLookupResult,
  now: Date,
): ITodayPublishingStop | null {
  const stop = read.publishingStop;
  if (stop?.date !== publishingDayOf(now)) {
    return null;
  }
  return {
    at: stop.at,
    cancelledOfferId: stop.offerId.toString(),
    cancelledOfferTitle: read.publishingStopOffer?.[0]?.title ?? null,
    stoppedByEmail: read.publishingStopBy?.[0]?.email ?? null,
  };
}

interface TopRatedEstablishment {
  _id: string;
  name: string;
  type: EstablishmentType;
  averageRating: number;
  totalReviews: number;
  address: {
    city: string;
  };
}

interface PopularOffer {
  _id: string;
  title: string;
  originalPrice: number;
  discountPrice: number;
  totalOrders: number;
  averageRating: number;
}

interface MonthlyRevenueData {
  month: string;
  revenue: number;
  orders: number;
}

// Production-grade aggregation result interfaces
interface OrderStatsAggregation {
  _id: null;
  totalOrders: number;
  totalRevenue: number;
  completedOrders: number;
  cancelledOrders: number;
  averageOrderValue: number;
}

interface OfferStatsAggregation {
  _id: null;
  totalOffers: number;
  activeOffers: number;
  avgRating: number;
}

interface MonthlyRevenueAggregation {
  _id: {
    year: number;
    month: number;
  };
  revenue: number;
  orders: number;
}

interface CustomerRetentionAggregation {
  _id: null;
  totalCustomers: number;
  returningCustomers: number;
  retentionRate: number;
}

// Professional MongoDB aggregation filter interfaces
interface OrderMatchFilter extends Record<string, unknown> {
  establishmentId?: Types.ObjectId;
  createdAt?: DateFilter;
  status?: OrderStatus | { $in: OrderStatus[] } | { $nin: OrderStatus[] };
}

interface OfferMatchFilter extends Record<string, unknown> {
  establishmentId?: Types.ObjectId;
  createdAt?: DateFilter;
  status?: OfferStatus | { $in: OfferStatus[] } | { $nin: OfferStatus[] };
}

// Utility type for creating professional aggregation pipelines
type EstablishmentPipeline = PipelineStage[];

// Free trial duration granted on merchant approval: 2 months (60 days)
const TRIAL_DURATION_DAYS = 60;
const TRIAL_DURATION_MS = TRIAL_DURATION_DAYS * 24 * 60 * 60 * 1000;

// Pipeline stage builder functions for reusability
interface PipelineBuilder {
  buildMatchStage(filter: Record<string, unknown>): PipelineStage.Match;
  buildGroupStage(groupSpec: Record<string, unknown>): PipelineStage.Group;
  buildSortStage(sortSpec: Record<string, 1 | -1>): PipelineStage.Sort;
  buildLimitStage(limit: number): PipelineStage.Limit;
  buildProjectStage(projection: Record<string, unknown>): PipelineStage.Project;
  buildLookupStage(lookup: {
    from: string;
    localField: string;
    foreignField: string;
    as: string;
  }): PipelineStage.Lookup;
}

// Search filter interface for MongoDB queries
interface EstablishmentSearchFilter {
  /** The search and the city filter: one condition per word (addWordsSearch). */
  $and?: WordCondition[];
  status?: EstablishmentStatus;
  type?: EstablishmentType;
  isVerified?: boolean;
  isActive?: boolean;
}

// Sort configuration interface
interface EstablishmentSortConfig {
  [key: string]: 1 | -1;
}

// Date filter interface for statistics
interface DateFilter {
  $gte?: Date;
  $lte?: Date;
}

// Populated owner interface
interface PopulatedOwner {
  _id: string;
  email: string;
  /** The owner's email language (User.preferences.language), English when unset. */
  language: AppLocale;
  firstName?: string;
  lastName?: string;
  phoneNumber?: string;
}

/**
 * The owner as the notification senders need it, or null when the value is not
 * a populated user with an email.
 *
 * A populated owner's `_id` is an ObjectId. The previous guard required a
 * string, so it rejected every real owner and the approval, rejection and
 * status-change emails were never sent.
 */
function toPopulatedOwner(owner: unknown): PopulatedOwner | null {
  if (typeof owner !== 'object' || owner === null) {
    return null;
  }
  const o = owner as Record<string, unknown>;
  const id = o['_id'];
  const idString =
    typeof id === 'string' ? id : id instanceof Types.ObjectId ? id.toString() : undefined;
  // The optional fields are copied only when they are strings, so a missing
  // or null name never stops the email.
  if (idString === undefined || typeof o['email'] !== 'string' || o['email'] === '') {
    return null;
  }
  const preferences = o['preferences'] as { language?: unknown } | undefined;
  return {
    _id: idString,
    email: o['email'],
    language: noticeLocale(preferences?.language),
    ...(typeof o['firstName'] === 'string' ? { firstName: o['firstName'] } : {}),
    ...(typeof o['lastName'] === 'string' ? { lastName: o['lastName'] } : {}),
    ...(typeof o['phoneNumber'] === 'string' ? { phoneNumber: o['phoneNumber'] } : {}),
  };
}

function isEstablishmentAggregationResult(
  result: unknown,
): result is EstablishmentAggregationResult {
  if (!Array.isArray(result) || result.length === 0) {
    return false;
  }
  const first: unknown = result[0];
  if (typeof first !== 'object' || first === null) {
    return false;
  }
  const r = first as Record<string, unknown>;
  return (
    Array.isArray(r['establishmentsByType']) &&
    Array.isArray(r['establishmentsByStatus']) &&
    Array.isArray(r['activeLastThirtyDays'])
  );
}

export interface EstablishmentListResponse {
  establishments: EstablishmentDocument[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  hasNext: boolean;
  hasPrev: boolean;
}

export interface EstablishmentOverview {
  totalEstablishments: number;
  pendingApproval: number;
  activeEstablishments: number;
  suspendedEstablishments: number;
  rejectedEstablishments: number;
  establishmentsByType: Record<string, number>;
  establishmentsByStatus: Record<string, number>;
  recentSubmissions: EstablishmentDocument[];
  topRatedEstablishments: TopRatedEstablishment[];
}

export interface EstablishmentStats {
  totalOrders: number;
  totalRevenue: number;
  totalOffers: number;
  averageRating: number;
  completedOrders: number;
  cancelledOrders: number;
  completionRate: number;
  monthlyRevenue: MonthlyRevenueData[];
  popularOffers: PopularOffer[];
  customerRetention: number;
}

class ProfessionalPipelineBuilder implements PipelineBuilder {
  buildMatchStage(filter: Record<string, unknown>): PipelineStage.Match {
    return { $match: filter };
  }

  buildGroupStage(groupSpec: Record<string, unknown> & { _id: unknown }): PipelineStage.Group {
    return { $group: groupSpec };
  }

  buildSortStage(sortSpec: Record<string, 1 | -1>): PipelineStage.Sort {
    return { $sort: sortSpec };
  }

  buildLimitStage(limit: number): PipelineStage.Limit {
    return { $limit: limit };
  }

  buildProjectStage(projection: Record<string, unknown>): PipelineStage.Project {
    return { $project: projection };
  }

  buildLookupStage(lookup: {
    from: string;
    localField: string;
    foreignField: string;
    as: string;
  }): PipelineStage.Lookup {
    return { $lookup: lookup };
  }

  buildUnwindStage(path: string, preserveNullAndEmptyArrays = false): PipelineStage.Unwind {
    return {
      $unwind: {
        path,
        preserveNullAndEmptyArrays,
      },
    };
  }

  buildAddFieldsStage(fields: Record<string, unknown>): PipelineStage.AddFields {
    return { $addFields: fields };
  }

  buildFacetStage(facets: Record<string, PipelineStage.FacetPipelineStage[]>): PipelineStage.Facet {
    return { $facet: facets };
  }
}

/** A due scheduled reactivation, with the fields the trading rule reads. */
type ReactivationCandidate = Pick<
  Establishment,
  'subscriptionStatus' | 'trialEndsAt' | 'subscriptionExpiresAt' | 'tradingStop'
> & { _id: Types.ObjectId };

@Injectable()
export class EstablishmentManagementService implements IEstablishmentManagementService {
  private readonly logger = new Logger(EstablishmentManagementService.name);
  private readonly pipelineBuilder = new ProfessionalPipelineBuilder();

  constructor(
    @InjectModel(Establishment.name)
    private readonly establishmentModel: Model<EstablishmentDocument>,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @InjectModel(Offer.name) private readonly offerModel: Model<OfferDocument>,
    private readonly auditService: AdminAuditService,
    private readonly eventBus: EventBusService,
    private readonly configService: ConfigService,
    private readonly regexSecurityUtil: RegexSecurityUtil,
    private readonly cacheService: CacheService,
    private readonly storeStop: StoreStopService,
    private readonly storePages: StorePageRevalidationService,
    @Optional() private readonly notificationService?: NotificationService,
  ) {}

  /**
   * Drops the cached `GET /establishments/:id` read after a change it shows
   * (status, verification, activity), so the change shows at once rather than
   * when the entry expires, and the sign-up check of its Google place, which
   * the same fields decide. Called after the write committed: a cache failure
   * is logged and does not undo or fail the change.
   *
   * Then, once the API's own copy is gone, tells the website to drop the
   * store's public page (fire-and-forget, `StorePageRevalidationService`), so
   * a store hidden, suspended, rejected or reactivated shows so at once.
   * `tellWebsite: false` for a second clear after the same change.
   */
  private async forgetCachedEstablishment(
    establishmentId: string,
    { tellWebsite = true }: { tellWebsite?: boolean } = {},
  ): Promise<void> {
    try {
      const store = await this.establishmentModel
        .findById(establishmentId)
        .setOptions({ includeDeleted: true })
        .select('googlePlaceId publicSlug')
        .lean<{ googlePlaceId?: string; publicSlug?: string }>()
        .exec();
      // Each key on its own: a failed delete never skips the website call.
      await forgetStoreReads(
        { cacheService: this.cacheService, storePages: this.storePages, logger: this.logger },
        { id: establishmentId, ...store },
        { tellWebsite },
      );
    } catch (error) {
      this.logger.warn(
        `Could not drop the cached read of establishment ${establishmentId}: ${String(error)}`,
      );
    }
  }

  async getEstablishmentOverview(): Promise<IEstablishmentOverview> {
    try {
      const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

      const [totalEstablishments, establishmentStats, recentSubmissions] = await Promise.all([
        this.establishmentModel.countDocuments(),

        this.establishmentModel.aggregate<EstablishmentAggregationResult>([
          {
            $facet: {
              establishmentsByType: [{ $group: { _id: '$type', count: { $sum: 1 } } }],
              establishmentsByStatus: [{ $group: { _id: '$status', count: { $sum: 1 } } }],
              activeLastThirtyDays: [
                {
                  $match: {
                    status: EstablishmentStatus.ACTIVE,
                    updatedAt: { $gte: thirtyDaysAgo },
                  },
                },
                { $count: 'count' },
              ],
            },
          },
        ]),

        this.establishmentModel.aggregate([
          { $match: { createdAt: { $gte: thirtyDaysAgo } } },
          { $sort: { createdAt: -1 as const } },
          { $limit: 10 },
          ...this.getOwnerLookupStages(),
        ]),

        this.getTopRatedEstablishments(),
      ]);

      if (!isEstablishmentAggregationResult(establishmentStats)) {
        throw new Error('Invalid aggregation result format');
      }
      const stats = establishmentStats[0];
      if (!stats) {
        throw new Error('Missing establishment aggregation stats');
      }
      const establishmentsByStatus = this.formatGroupedResults(stats.establishmentsByStatus);

      const overviewData = {
        total: totalEstablishments,
        pending: establishmentsByStatus[EstablishmentStatus.PENDING] ?? 0,
        active: establishmentsByStatus[EstablishmentStatus.ACTIVE] ?? 0,
        suspended: establishmentsByStatus[EstablishmentStatus.SUSPENDED] ?? 0,
        rejected: establishmentsByStatus[EstablishmentStatus.REJECTED] ?? 0,
        recentApprovals: recentSubmissions?.length ?? 0,
        avgApprovalTime: 24, // Calculate actual average approval time later
        activeLastThirtyDays: stats.activeLastThirtyDays[0]?.count ?? 0,
      };

      return EstablishmentMapper.toOverviewInterface(overviewData);
    } catch (error) {
      this.logger.error('Failed to get establishment overview:', error);
      throw error;
    }
  }

  async searchEstablishments(query: EstablishmentSearchDto): Promise<IEstablishmentListResponse> {
    try {
      const {
        page = 1,
        limit = 20,
        search,
        status,
        type,
        city,
        isVerified,
        isActive,
        sortBy = 'createdAt',
        sortOrder = 'desc',
      } = query;

      // Build filter conditions
      const filter: EstablishmentSearchFilter = {};

      if (search) {
        this.regexSecurityUtil.addWordsSearch(filter, search, [
          'name',
          'description',
          { path: 'email', literal: true },
        ]);
      }

      if (status !== null && status !== undefined) {
        filter.status = status;
      }

      if (type !== null && type !== undefined) {
        filter.type = type;
      }

      if (city) {
        this.regexSecurityUtil.addWordsSearch(filter, city, ['address.city']);
      }

      if (isVerified !== undefined) {
        filter.isVerified = isVerified;
      }

      if (isActive !== undefined) {
        filter.isActive = isActive;
      }

      // Calculate pagination
      const skip = (page - 1) * limit;

      // Sort configuration
      const sort: EstablishmentSortConfig = {};
      sort[sortBy] = sortOrder === 'asc' ? 1 : -1;

      // Execute aggregate + count in parallel (single DB round-trip per query)
      const [establishments, total] = await Promise.all([
        this.establishmentModel.aggregate([
          { $match: filter },
          { $sort: sort },
          { $skip: skip },
          { $limit: limit },
          ...this.getOwnerLookupStages(['firstName', 'lastName', 'email', 'lastLoginAt']),
          ...this.getActivityLookupStages(),
        ]),
        this.establishmentModel.countDocuments(filter),
      ]);

      const totalPages = Math.ceil(total / limit);

      const listData = {
        establishments,
        total,
        page,
        limit,
        totalPages,
      };

      return EstablishmentMapper.toListResponse(listData);
    } catch (error) {
      this.logger.error('Failed to search establishments:', error);
      throw error;
    }
  }

  /**
   * The public page address and Founding Partner date of a store just
   * approved (`claimPublicIdentity`). The approval is already saved: a failure
   * here is logged and does not fail it; the next deploy's
   * `public-store-identity` release step gives the store its address and,
   * approved before the cutoff, its Founding Partner date.
   */
  private async claimPublicIdentitySafely(id: Types.ObjectId, approvedAt: Date): Promise<void> {
    try {
      const slug = await claimPublicIdentity(this.establishmentModel, id, approvedAt);
      if (slug === null) {
        // The release step tries again on the next deploy and counts it.
        this.logger.warn(
          `Establishment ${id.toHexString()} approved without a public page address: every candidate is taken`,
        );
      }
    } catch (error) {
      this.logger.error(
        `Public page address not claimed for establishment ${id.toHexString()}`,
        error,
      );
    }
  }

  async getEstablishmentById(establishmentId: string): Promise<IAdminEstablishmentDetail> {
    try {
      const [establishment] =
        await this.establishmentModel.aggregate<EstablishmentDetailLookupResult>([
          { $match: { _id: new Types.ObjectId(establishmentId) } },
          ...this.getOwnerLookupStages([
            'firstName',
            'lastName',
            'email',
            'phoneNumber',
            'lastLoginAt',
          ]),
          ...this.getActivityLookupStages(),
          ...PUBLISHING_STOP_LOOKUP_STAGES,
          { $limit: 1 },
        ]);

      if (establishment === null || establishment === undefined) {
        throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
      }

      return {
        ...EstablishmentMapper.toInterface(establishment),
        publishingStop: todayPublishingStopOf(establishment, new Date()),
      };
    } catch (error) {
      this.logger.error(`Failed to get establishment ${establishmentId}:`, error);
      throw error;
    }
  }

  async approveEstablishment(
    establishmentId: string,
    approveDto: ApproveEstablishmentDto,
    adminId: string,
    adminEmail: string,
    ipAddress: string,
    userAgent: string,
  ): Promise<IEstablishment> {
    try {
      const establishment = await this.establishmentModel.findById(establishmentId);

      if (!establishment) {
        throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
      }

      if (establishment.status !== EstablishmentStatus.PENDING) {
        throw new BadRequestException(appError('ESTABLISHMENT_NOT_PENDING'));
      }

      const previousValue = {
        status: establishment.status,
        rejectionReason: establishment.rejectionReason,
        verifiedAt: establishment.verifiedAt,
      };

      // Update establishment status
      if (approveDto.approved) {
        establishment.status = EstablishmentStatus.ACTIVE;
        establishment.isVerified = true;
        establishment.verifiedAt = new Date();
        // Start the 2-month free trial — clock begins on admin approval, not registration
        establishment.subscriptionStatus = 'trial';
        // Ends at the Tunis midnight after its last day, not at the hour of approval.
        establishment.trialEndsAt = trialEndAtTunisMidnight(
          new Date(Date.now() + TRIAL_DURATION_MS),
        );
        delete (establishment as { trialExpiringNotifiedAt?: Date }).trialExpiringNotifiedAt;
        delete (establishment as { rejectionReason?: string }).rejectionReason;
      } else {
        establishment.status = EstablishmentStatus.REJECTED;
        if (approveDto.reason !== undefined) {
          establishment.rejectionReason = approveDto.reason;
        }
        establishment.isVerified = false;
      }

      const updatedEstablishment = await establishment.save();
      if (approveDto.approved && establishment.verifiedAt) {
        await this.claimPublicIdentitySafely(establishment._id, establishment.verifiedAt);
      }
      await this.forgetCachedEstablishment(establishmentId);

      // Log the action
      await this.auditService.logEstablishmentAction({
        adminId,
        adminEmail,
        action: approveDto.approved
          ? AdminAction.ESTABLISHMENT_APPROVED
          : AdminAction.ESTABLISHMENT_REJECTED,
        establishmentId,
        previousValue,
        newValue: {
          status: establishment.status,
          isVerified: establishment.isVerified,
          reason: approveDto.reason,
          adminNotes: approveDto.adminNotes,
          verifiedAt: establishment.verifiedAt,
        },
        reason: approveDto.reason,
        ipAddress,
        userAgent,
      });

      this.logger.log(
        `Establishment ${establishmentId} ${approveDto.approved ? 'approved' : 'rejected'} by admin ${adminEmail}. Reason: ${approveDto.reason}`,
      );

      // Emit domain event for cross-module reactions
      await this.emitApprovalEvent(establishment, approveDto, adminId, adminEmail);

      // Send notification if required
      if (approveDto.sendNotification === true) {
        await this.sendApprovalNotification(establishment, approveDto);
      }

      return EstablishmentMapper.toInterface(
        updatedEstablishment as unknown as Parameters<typeof EstablishmentMapper.toInterface>[0],
      );
    } catch (error) {
      this.logger.error(
        `Failed to ${approveDto.approved ? 'approve' : 'reject'} establishment ${establishmentId}:`,
        error,
      );
      throw error;
    }
  }

  async updateEstablishmentStatus(
    establishmentId: string,
    updateDto: UpdateEstablishmentStatusDto,
    adminId: string,
    adminEmail: string,
    ipAddress: string,
    userAgent: string,
  ): Promise<IEstablishment> {
    try {
      const establishment = await this.establishmentModel.findById(establishmentId);

      if (!establishment) {
        throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
      }

      // PENDING is the review an establishment waits in before its first
      // approval; nothing sends it back there (the admin app only suspends
      // and reactivates), and a store moved there would keep its offers on
      // sale or keep a stale stop. Refused before anything is written.
      if (
        updateDto.status === EstablishmentStatus.PENDING &&
        establishment.status !== EstablishmentStatus.PENDING
      ) {
        throw new BadRequestException(appError('ESTABLISHMENT_CANNOT_RETURN_TO_PENDING'));
      }

      // Validated before anything is written, so a bad date cannot leave a
      // suspension saved with no schedule.
      const reactivationDate = this.parseReactivationDate(updateDto);
      const suspension =
        updateDto.status === EstablishmentStatus.SUSPENDED
          ? this.suspensionChoice(updateDto)
          : undefined;

      const previousStatus = establishment.status;
      const previousValue = {
        status: establishment.status,
        rejectionReason: establishment.rejectionReason,
        lastActiveAt: establishment.lastActiveAt,
      };

      // Update establishment status
      establishment.status = updateDto.status;
      // Whether this change leaves a stop to settle (see below).
      let stops = false;

      if (ADMIN_STOP_STATUSES.includes(updateDto.status)) {
        establishment.isActive = false;
        // The stop is recorded in the same write as the status, so a
        // stopped store always has a stop the sweep can find, even if
        // everything after this save fails. Only a suspension has a kind
        // and may keep the open orders (`suspension` is set exactly for
        // SUSPENDED); INACTIVE and REJECTED always cancel them, and the
        // choice fields, documented as SUSPENDED only, are ignored there.
        establishment.tradingStop = newTradingStop('STORE_SUSPENDED', new Date(), {
          kind: suspension?.kind,
          cancelOpenOrders: suspension ? suspension.openOrders === 'cancel' : true,
          reason: updateDto.reason,
        });
        stops = true;
        if (updateDto.status === EstablishmentStatus.REJECTED) {
          establishment.rejectionReason = updateDto.reason;
        }
      } else if (updateDto.status === EstablishmentStatus.ACTIVE) {
        delete (establishment as { rejectionReason?: string }).rejectionReason;
        stops = this.applyReactivatedState(establishment, new Date());
      }

      const updatedEstablishment = await establishment.save();
      if (updateDto.status === EstablishmentStatus.ACTIVE) {
        await this.claimPublicIdentitySafely(establishment._id, new Date());
      }
      await this.forgetCachedEstablishment(establishmentId);

      // The store stops trading now: offers withdrawn, open orders cancelled
      // unless kept, customers told. Saved first, so order creation already
      // refuses (`storeStopCode`) while this runs. Never throws: a failure
      // is left to the sweep, and the audit, events and notice still follow.
      // The request writes its own audit entry below, with what was cancelled.
      const stopped = stops
        ? await this.storeStop.settleSafely(establishmentId, { audit: 'caller' })
        : undefined;

      // Log the action
      await this.auditService.logEstablishmentAction({
        adminId,
        adminEmail,
        action: this.getActionForStatusChange(updateDto.status),
        establishmentId,
        previousValue,
        newValue: {
          status: establishment.status,
          isActive: establishment.isActive,
          reason: updateDto.reason,
          adminNotes: updateDto.adminNotes,
          reactivationDate: updateDto.reactivationDate,
          ...(suspension
            ? { suspensionKind: suspension.kind, openOrders: suspension.openOrders }
            : {}),
          ...(stopped
            ? {
                stopCode: establishment.tradingStop?.code,
                offersWithdrawn: stopped.offersWithdrawn,
                cancelledOrders: stopped.cancelled.map(order => order.orderNumber),
                ordersLeftForSweep: stopped.failed,
              }
            : {}),
        },
        reason: updateDto.reason,
        ipAddress,
        userAgent,
      });

      this.logger.log(
        `Establishment ${establishmentId} status changed from ${previousStatus} to ${updateDto.status} by admin ${adminEmail}. Reason: ${updateDto.reason}`,
      );

      // Emit domain event for cross-module reactions
      await this.emitStatusChangeEvent(
        establishment,
        previousStatus,
        updateDto,
        adminId,
        adminEmail,
      );

      // Send notification if required
      if (updateDto.sendNotification === true) {
        await this.sendStatusChangeNotification(establishment, updateDto);
      }

      // A suspension with a date replaces any earlier schedule; every other
      // change, including a suspension without a date, cancels it, so an old
      // date can never end a later, indefinite suspension. (The schema's save
      // hook also cancels on any status change; this covers re-suspending an
      // establishment that is already suspended.)
      if (reactivationDate) {
        await this.scheduleReactivation(establishmentId, reactivationDate, adminId, adminEmail);
      } else {
        await this.cancelScheduledReactivation(establishmentId);
      }
      // Cleared again after the last write: the clear after `save()` lets the
      // status show at once, but a read since then (the audit, the events and
      // the notification run in between) cached the shop without its schedule.
      // The website was told after the first clear; the schedule is not on its page.
      await this.forgetCachedEstablishment(establishmentId, { tellWebsite: false });

      return EstablishmentMapper.toInterface(
        updatedEstablishment as unknown as Parameters<typeof EstablishmentMapper.toInterface>[0],
      );
    } catch (error) {
      this.logger.error(`Failed to update establishment ${establishmentId} status:`, error);
      throw error;
    }
  }

  /**
   * Applies, before the save, what an admin reactivation leaves on a store:
   * the shared rule (`reactivatedTradingState`) the scheduled reactivation
   * uses too. A store that trades again is switched on and its stop cleared;
   * one whose trial or paid period is over stays off with that stop.
   *
   * @returns true when a stop is left to settle
   */
  private applyReactivatedState(establishment: EstablishmentDocument, now: Date): boolean {
    const state = reactivatedTradingState(establishment, now);
    establishment.lastActiveAt = state.lastActiveAt;
    return this.applyTradingState(establishment, state);
  }

  /**
   * Writes a trading state (`tradingStateAfter`) on the document before its
   * save: switched on with its stop cleared only when it trades; otherwise
   * off, its stop kept or the new one recorded.
   *
   * @returns true when a stop is left to settle
   */
  private applyTradingState(establishment: EstablishmentDocument, state: TradingState): boolean {
    establishment.isActive = state.isActive;
    if (state.tradingStop === null) {
      establishment.set('tradingStop', undefined);
    } else if (state.tradingStop !== establishment.tradingStop) {
      establishment.tradingStop = state.tradingStop;
    }
    return state.settle;
  }

  async verifyEstablishmentDocuments(
    establishmentId: string,
    adminId: string,
    adminEmail: string,
    ipAddress: string,
    userAgent: string,
  ): Promise<IEstablishment> {
    try {
      const establishment = await this.establishmentModel.findById(establishmentId);

      if (!establishment) {
        throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
      }

      establishment.isVerified = true;
      establishment.verifiedAt = new Date();

      const updatedEstablishment = await establishment.save();
      await this.forgetCachedEstablishment(establishmentId);

      // Log the action
      await this.auditService.logEstablishmentAction({
        adminId,
        adminEmail,
        action: AdminAction.ESTABLISHMENT_UPDATED,
        establishmentId,
        previousValue: { isVerified: false },
        newValue: { isVerified: true, verifiedAt: new Date() },
        reason: 'Documents manually verified by admin',
        ipAddress,
        userAgent,
      });

      this.logger.log(`Establishment ${establishmentId} documents verified by admin ${adminEmail}`);

      // Emit verification event
      await this.eventBus.emit(
        'admin.establishment.verified',
        new AdminEstablishmentVerifiedEvent(
          establishmentId,
          adminId,
          adminEmail,
          establishment.name,
          establishment.ownerId.toString(),
        ),
      );

      return EstablishmentMapper.toInterface(
        updatedEstablishment as unknown as Parameters<typeof EstablishmentMapper.toInterface>[0],
      );
    } catch (error) {
      this.logger.error(`Failed to verify documents for establishment ${establishmentId}:`, error);
      throw error;
    }
  }
  async getEstablishmentStats(
    establishmentId: string,
    statsDto: EstablishmentStatsDto,
  ): Promise<IEstablishmentStats> {
    try {
      const establishment = await this.establishmentModel.findById(establishmentId);

      if (!establishment) {
        throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
      }

      // Build date filter for aggregations
      const dateFilter: DateFilter = {};
      const periodStart = statsDto.startDate
        ? new Date(statsDto.startDate)
        : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000); // Default: 30 days ago
      const periodEnd = statsDto.endDate ? new Date(statsDto.endDate) : new Date();

      dateFilter.$gte = periodStart;
      dateFilter.$lte = periodEnd;

      const establishmentObjectId = new Types.ObjectId(establishmentId);

      // Execute all aggregations in parallel for optimal performance
      const [orderStats, offerStats, monthlyRevenue, popularOffers, customerRetention] =
        await Promise.all([
          this.getOrderStatistics(establishmentObjectId, dateFilter),
          this.getOfferStatistics(establishmentObjectId, dateFilter),
          this.getMonthlyRevenue(establishmentObjectId, dateFilter),
          this.getPopularOffers(establishmentObjectId, dateFilter),
          this.getCustomerRetention(establishmentObjectId, dateFilter),
        ]);

      // Calculate completion rate
      const completionRate =
        orderStats.totalOrders > 0
          ? (orderStats.completedOrders / orderStats.totalOrders) * 100
          : 0;

      // Prepare stats response
      const stats = {
        totalOrders: orderStats.totalOrders,
        totalRevenue: orderStats.totalRevenue,
        totalOffers: offerStats.totalOffers,
        averageRating: offerStats.avgRating,
        completedOrders: orderStats.completedOrders,
        cancelledOrders: orderStats.cancelledOrders,
        completionRate: Math.round(completionRate * 100) / 100, // Round to 2 decimal places
        monthlyRevenue,
        popularOffers,
        customerRetention: customerRetention.retentionRate,
        periodStart,
        periodEnd,
        activeOffers: offerStats.activeOffers,
        averageOrderValue: orderStats.averageOrderValue,
      };

      return EstablishmentMapper.toStatsInterface(stats);
    } catch (error) {
      this.logger.error(`Failed to get stats for establishment ${establishmentId}:`, error);
      throw error;
    }
  }

  /**
   * Get top-rated establishments using professional aggregation
   */
  private async getTopRatedEstablishments(): Promise<TopRatedEstablishment[]> {
    try {
      const pipeline: EstablishmentPipeline = [
        this.pipelineBuilder.buildMatchStage({
          status: EstablishmentStatus.ACTIVE,
          averageRating: { $gte: 4.0 },
        }),
        this.pipelineBuilder.buildSortStage({
          averageRating: -1,
          totalReviews: -1,
        }),
        this.pipelineBuilder.buildLimitStage(10),
        this.pipelineBuilder.buildProjectStage({
          name: 1,
          type: 1,
          averageRating: 1,
          totalReviews: 1,
          'address.city': 1,
        }),
      ];

      return await this.establishmentModel.aggregate<TopRatedEstablishment>(pipeline);
    } catch (error) {
      this.logger.error('Failed to get top-rated establishments:', error);
      return [];
    }
  }

  /**
   * Get order statistics for the establishment using professional pipelines
   */
  private async getOrderStatistics(
    establishmentId: Types.ObjectId,
    dateFilter: DateFilter,
  ): Promise<OrderStatsAggregation> {
    try {
      const matchFilter: OrderMatchFilter = {
        establishmentId,
        createdAt: dateFilter,
      };

      const pipeline: EstablishmentPipeline = [
        this.pipelineBuilder.buildMatchStage(matchFilter),
        this.pipelineBuilder.buildGroupStage({
          _id: null,
          totalOrders: { $sum: 1 },
          totalRevenue: { $sum: '$pricing.total' },
          completedOrders: {
            $sum: {
              $cond: [{ $in: ['$status', [...FULFILLED_STATUSES]] }, 1, 0],
            },
          },
          cancelledOrders: {
            $sum: {
              $cond: [{ $eq: ['$status', OrderStatus.CANCELLED] }, 1, 0],
            },
          },
          averageOrderValue: { $avg: '$pricing.total' },
        }),
      ];

      const result = await this.orderModel.aggregate<OrderStatsAggregation>(pipeline);

      return (
        result[0] ?? {
          _id: null,
          totalOrders: 0,
          totalRevenue: 0,
          completedOrders: 0,
          cancelledOrders: 0,
          averageOrderValue: 0,
        }
      );
    } catch (error) {
      this.logger.error('Failed to get order statistics:', error);
      throw error;
    }
  }

  /**
   * Get offer statistics for the establishment using professional pipelines
   */
  private async getOfferStatistics(
    establishmentId: Types.ObjectId,
    dateFilter: DateFilter,
  ): Promise<OfferStatsAggregation> {
    try {
      const matchFilter: OfferMatchFilter = {
        establishmentId,
        createdAt: dateFilter,
      };

      const pipeline: EstablishmentPipeline = [
        this.pipelineBuilder.buildMatchStage(matchFilter),
        this.pipelineBuilder.buildGroupStage({
          _id: null,
          totalOffers: { $sum: 1 },
          activeOffers: {
            $sum: {
              $cond: [{ $eq: ['$status', OfferStatus.ACTIVE] }, 1, 0],
            },
          },
          avgRating: { $avg: '$averageRating' },
        }),
      ];

      const result = await this.offerModel.aggregate<OfferStatsAggregation>(pipeline);

      return (
        result[0] ?? {
          _id: null,
          totalOffers: 0,
          activeOffers: 0,
          avgRating: 0,
        }
      );
    } catch (error) {
      this.logger.error('Failed to get offer statistics:', error);
      throw error;
    }
  }

  /**
   * Get monthly revenue trends using professional pipelines with $nin instead of $ne
   */
  private async getMonthlyRevenue(
    establishmentId: Types.ObjectId,
    dateFilter: DateFilter,
  ): Promise<MonthlyRevenueData[]> {
    try {
      const matchFilter: OrderMatchFilter = {
        establishmentId,
        createdAt: dateFilter,
        status: { $in: [...FULFILLED_STATUSES] },
      };

      const pipeline: EstablishmentPipeline = [
        this.pipelineBuilder.buildMatchStage(matchFilter),
        this.pipelineBuilder.buildGroupStage({
          // Tunis months: in UTC the first hour of each went to the previous one.
          _id: {
            year: { $year: { date: '$createdAt', timezone: BUSINESS_TIMEZONE } },
            month: { $month: { date: '$createdAt', timezone: BUSINESS_TIMEZONE } },
          },
          // The food only: a delivery fee is the driver's and the platform's.
          revenue: { $sum: '$pricing.subtotal' },
          orders: { $sum: 1 },
        }),
        this.pipelineBuilder.buildSortStage({
          '_id.year': 1,
          '_id.month': 1,
        }),
        this.pipelineBuilder.buildLimitStage(12),
      ];

      const result = await this.orderModel.aggregate<MonthlyRevenueAggregation>(pipeline);

      return result.map(item => ({
        month: `${item._id.year}-${item._id.month.toString().padStart(2, '0')}`,
        revenue: Math.round(item.revenue * 100) / 100,
        orders: item.orders,
      }));
    } catch (error) {
      this.logger.error('Failed to get monthly revenue:', error);
      return [];
    }
  }

  /**
   * Get popular offers using professional aggregation pipelines
   */
  private async getPopularOffers(
    establishmentId: Types.ObjectId,
    dateFilter: DateFilter,
  ): Promise<PopularOffer[]> {
    try {
      const matchFilter: OrderMatchFilter = {
        establishmentId,
        createdAt: dateFilter,
        status: { $in: [...FULFILLED_STATUSES] },
      };

      const pipeline: EstablishmentPipeline = [
        this.pipelineBuilder.buildMatchStage(matchFilter),
        this.pipelineBuilder.buildUnwindStage('$items'),
        this.pipelineBuilder.buildGroupStage({
          _id: '$items.offerId',
          title: { $first: '$items.offerTitle' },
          originalPrice: { $first: '$items.originalPrice' },
          discountedPrice: { $first: '$items.unitPrice' },
          totalOrders: { $sum: '$items.quantity' },
          totalRevenue: { $sum: '$items.totalPrice' },
        }),
        this.pipelineBuilder.buildLookupStage({
          from: 'offers',
          localField: '_id',
          foreignField: '_id',
          as: 'offerDetails',
        }),
        this.pipelineBuilder.buildUnwindStage('$offerDetails', true),
        this.pipelineBuilder.buildAddFieldsStage({
          averageRating: { $ifNull: ['$offerDetails.averageRating', 0] },
        }),
        this.pipelineBuilder.buildSortStage({
          totalOrders: -1,
          totalRevenue: -1,
        }),
        this.pipelineBuilder.buildLimitStage(10),
        this.pipelineBuilder.buildProjectStage({
          _id: { $toString: '$_id' },
          title: 1,
          originalPrice: 1,
          discountPrice: '$discountedPrice',
          totalOrders: 1,
          averageRating: 1,
        }),
      ];

      const result = await this.orderModel.aggregate<PopularOffer>(pipeline);
      return result;
    } catch (error) {
      this.logger.error('Failed to get popular offers:', error);
      return [];
    }
  }

  /**
   * Calculate customer retention rate using professional pipelines
   */
  private async getCustomerRetention(
    establishmentId: Types.ObjectId,
    dateFilter: DateFilter,
  ): Promise<CustomerRetentionAggregation> {
    try {
      const matchFilter: OrderMatchFilter = {
        establishmentId,
        createdAt: dateFilter,
        status: { $in: [...FULFILLED_STATUSES] },
      };

      const pipeline: EstablishmentPipeline = [
        this.pipelineBuilder.buildMatchStage(matchFilter),
        this.pipelineBuilder.buildGroupStage({
          _id: '$customerId',
          orderCount: { $sum: 1 },
          firstOrder: { $min: '$createdAt' },
          lastOrder: { $max: '$createdAt' },
        }),
        this.pipelineBuilder.buildGroupStage({
          _id: null,
          totalCustomers: { $sum: 1 },
          returningCustomers: {
            $sum: {
              $cond: [{ $gt: ['$orderCount', 1] }, 1, 0],
            },
          },
        }),
        this.pipelineBuilder.buildAddFieldsStage({
          retentionRate: {
            $cond: [
              { $gt: ['$totalCustomers', 0] },
              { $multiply: [{ $divide: ['$returningCustomers', '$totalCustomers'] }, 100] },
              0,
            ],
          },
        }),
      ];

      const result = await this.orderModel.aggregate<CustomerRetentionAggregation>(pipeline);

      return (
        result[0] ?? {
          _id: null,
          totalCustomers: 0,
          returningCustomers: 0,
          retentionRate: 0,
        }
      );
    } catch (error) {
      this.logger.error('Failed to get customer retention:', error);
      return {
        _id: null,
        totalCustomers: 0,
        returningCustomers: 0,
        retentionRate: 0,
      };
    }
  }

  async getPendingApprovals(limit: number = 50): Promise<IEstablishment[]> {
    try {
      const establishments = await this.establishmentModel.aggregate([
        { $match: { status: EstablishmentStatus.PENDING } },
        { $sort: { createdAt: 1 as const } }, // Oldest first
        { $limit: limit },
        ...this.getOwnerLookupStages(['firstName', 'lastName', 'email', 'phoneNumber']),
      ]);

      return EstablishmentMapper.toInterfaceArray(establishments);
    } catch (error) {
      this.logger.error('Failed to get pending approvals:', error);
      throw error;
    }
  }

  async getEstablishmentActivity(
    establishmentId: string,
    _days: number = 30,
  ): Promise<LeanDocument<AdminAuditLogDocument>[]> {
    try {
      // Get audit logs related to this establishment
      return await this.auditService.getAuditLogsByTarget('establishment', establishmentId, 50);
    } catch (error) {
      this.logger.error(`Failed to get activity for establishment ${establishmentId}:`, error);
      throw error;
    }
  }
  // Helper Methods

  /**
   * Builds $lookup + $unwind stages to join owner (user) data.
   * Uses the pipeline form of $lookup for field-level projection,
   * reducing network I/O compared to populate().
   * @param fields - Owner fields to project (default: firstName, lastName, email)
   * @see https://www.mongodb.com/docs/manual/reference/operator/aggregation/lookup/#join-conditions-and-subqueries-on-a-joined-collection
   */
  /**
   * Builds $lookup stages that fetch the most recent order date, most recent
   * offer date, and owner's lastLoginAt for each establishment.
   * Uses the existing indexes on { establishmentId: 1, status: 1 } for O(log n) per doc.
   */
  private getActivityLookupStages(): PipelineStage[] {
    return [
      {
        $lookup: {
          from: 'orders',
          let: { estId: '$_id' },
          pipeline: [
            { $match: { $expr: { $eq: ['$establishmentId', '$$estId'] } } },
            { $sort: { createdAt: -1 as const } },
            { $limit: 1 },
            { $project: { _id: 0, createdAt: 1 } },
          ],
          as: '_lastOrder',
        },
      },
      {
        $lookup: {
          from: 'offers',
          let: { estId: '$_id' },
          pipeline: [
            { $match: { $expr: { $eq: ['$establishmentId', '$$estId'] } } },
            { $sort: { createdAt: -1 as const } },
            { $limit: 1 },
            { $project: { _id: 0, createdAt: 1 } },
          ],
          as: '_lastOffer',
        },
      },
      {
        $addFields: {
          lastOrderAt: { $arrayElemAt: ['$_lastOrder.createdAt', 0] },
          lastOfferCreatedAt: { $arrayElemAt: ['$_lastOffer.createdAt', 0] },
          ownerLastLoginAt: '$ownerId.lastLoginAt',
          lastActivityAt: {
            $max: [
              { $arrayElemAt: ['$_lastOrder.createdAt', 0] },
              { $arrayElemAt: ['$_lastOffer.createdAt', 0] },
              '$ownerId.lastLoginAt',
            ],
          },
        },
      },
      { $project: { _lastOrder: 0, _lastOffer: 0 } },
    ];
  }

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

  private formatGroupedResults(
    results: Array<{ _id: string; count: number }>,
  ): Record<string, number> {
    return results.reduce(
      (acc, item) => {
        acc[item._id] = item.count;
        return acc;
      },
      {} as Record<string, number>,
    );
  }

  private getActionForStatusChange(status: EstablishmentStatus): AdminAction {
    switch (status) {
      case EstablishmentStatus.ACTIVE:
        return AdminAction.ESTABLISHMENT_REACTIVATED;
      case EstablishmentStatus.SUSPENDED:
        return AdminAction.ESTABLISHMENT_SUSPENDED;
      case EstablishmentStatus.REJECTED:
        return AdminAction.ESTABLISHMENT_REJECTED;
      case EstablishmentStatus.PENDING:
      case EstablishmentStatus.INACTIVE:
        return AdminAction.ESTABLISHMENT_UPDATED;
      default:
        return AdminAction.ESTABLISHMENT_UPDATED;
    }
  }

  /**
   * The establishment's owner, read on its own. Every caller holds an
   * establishment loaded without population, and populating it in place would
   * change `ownerId` for the code that runs after the notification.
   */
  private async loadOwner(establishment: EstablishmentDocument): Promise<PopulatedOwner | null> {
    const populated = toPopulatedOwner(establishment.ownerId);
    if (populated) {
      return populated;
    }
    const row = await this.establishmentModel
      .findById(establishment._id)
      .select('ownerId')
      .populate({
        path: 'ownerId',
        select: 'email firstName lastName phoneNumber preferences.language',
      })
      .lean<{ ownerId?: unknown }>()
      .exec();
    return toPopulatedOwner(row?.ownerId);
  }

  /**
   * The email's "View details" button, to the web merchant dashboard where the
   * owner sees the establishment's status, in the owner's language. Same base
   * URL as every other email link (WEB_FRONTEND_URL). No button when the web
   * URL is not configured: none beats one to localhost.
   */
  private merchantDashboardAction(
    locale: AppLocale,
  ): { clickAction: string } | Record<string, never> {
    const base = this.configService.get<string>('WEB_FRONTEND_URL')?.trim();
    return base ? { clickAction: websiteLink(base, locale, '/merchant/dashboard') } : {};
  }

  private async sendApprovalNotification(
    establishment: EstablishmentDocument,
    approveDto: ApproveEstablishmentDto,
  ): Promise<void> {
    try {
      if (!this.notificationService) {
        this.logger.warn('Notification service not available');
        return;
      }

      const owner = await this.loadOwner(establishment);
      if (!owner) {
        this.logger.error(
          `No owner with an email found for establishment ${establishment._id.toString()}`,
        );
        return;
      }

      const isApproved = approveDto.approved;
      // In the owner's language (User.preferences.language).
      const copy = isApproved
        ? establishmentApprovedCopy(owner.language, {
            name: establishment.name,
            trialDays: TRIAL_DURATION_DAYS,
            trialEndsAt: establishment.trialEndsAt,
          })
        : establishmentRejectedCopy(owner.language, {
            name: establishment.name,
            reason: approveDto.reason,
          });
      const notificationData: ISendNotificationRequest = {
        type: 'email',
        trigger: isApproved
          ? NotificationTrigger.ESTABLISHMENT_APPROVED
          : NotificationTrigger.ESTABLISHMENT_REJECTED,
        target: {
          userId: owner._id,
          establishmentId: establishment._id.toString(),
        },
        payload: {
          title: copy.title,
          body: copy.body,
          ...this.merchantDashboardAction(owner.language),
          data: {
            establishmentId: establishment._id.toString(),
            establishmentName: establishment.name,
            status: establishment.status,
            approved: isApproved,
            reason: approveDto.reason,
          },
        },
        priority: NotificationPriority.HIGH,
        templateVariables: {
          establishmentName: establishment.name,
          ownerName: `${owner.firstName ?? ''} ${owner.lastName ?? ''}`.trim() || 'Owner',
          status: establishment.status,
          reason: approveDto.reason ?? 'Not specified',
          supportEmail: this.configService.get<string>('SUPPORT_EMAIL', SUPPORT_EMAIL),
        },
      };

      // Send the notification
      const result = await this.notificationService.sendNotification(notificationData);

      if (result.success) {
        this.logger.log(
          `${isApproved ? 'Approval' : 'Rejection'} notification sent to owner ${owner._id} for establishment ${establishment._id.toString()}`,
        );
      } else {
        this.logger.error(
          `Failed to send ${isApproved ? 'approval' : 'rejection'} notification: ${result.error}`,
        );
      }
    } catch (error) {
      this.logger.error(
        `Error sending approval notification for establishment ${establishment._id.toString()}:`,
        error,
      );
    }
  }

  private async sendStatusChangeNotification(
    establishment: EstablishmentDocument,
    updateDto: UpdateEstablishmentStatusDto,
  ): Promise<void> {
    try {
      if (!this.notificationService) {
        this.logger.warn('Notification service not available');
        return;
      }

      // Get establishment owner information with type guard
      const owner = await this.loadOwner(establishment);
      if (!owner) {
        this.logger.error(
          `No owner with an email found for establishment ${establishment._id.toString()}`,
        );
        return;
      }

      // Content in the owner's language (User.preferences.language).
      const copy = establishmentStatusCopy(owner.language, {
        name: establishment.name,
        status: updateDto.status,
        reason: updateDto.reason,
      });
      const priority =
        updateDto.status === EstablishmentStatus.ACTIVE ||
        updateDto.status === EstablishmentStatus.SUSPENDED ||
        updateDto.status === EstablishmentStatus.REJECTED
          ? NotificationPriority.HIGH
          : NotificationPriority.MEDIUM;

      const notificationData: ISendNotificationRequest = {
        type: 'email',
        trigger: NotificationTrigger.ESTABLISHMENT_STATUS_CHANGED,
        target: {
          userId: owner._id,
          establishmentId: establishment._id.toString(),
        },
        payload: {
          title: copy.title,
          body: copy.body,
          ...this.merchantDashboardAction(owner.language),
          data: {
            establishmentId: establishment._id.toString(),
            establishmentName: establishment.name,
            previousStatus: establishment.status,
            newStatus: updateDto.status,
            reason: updateDto.reason,
            reactivationDate: updateDto.reactivationDate,
          },
        },
        priority,
        templateVariables: {
          establishmentName: establishment.name,
          ownerName: `${owner.firstName ?? ''} ${owner.lastName ?? ''}`.trim() || 'Owner',
          newStatus: updateDto.status,
          reason: updateDto.reason ?? 'Not specified',
          reactivationDate: updateDto.reactivationDate?.toLocaleDateString() ?? 'Not specified',
          supportEmail: this.configService.get<string>('SUPPORT_EMAIL', SUPPORT_EMAIL),
        },
      };

      // Send the notification
      const result = await this.notificationService.sendNotification(notificationData);

      if (result.success) {
        this.logger.log(
          `Status change notification sent to owner ${owner._id} for establishment ${establishment._id.toString()}`,
        );
      } else {
        this.logger.error(`Failed to send status change notification: ${result.error}`);
      }
    } catch (error) {
      this.logger.error(
        `Error sending status change notification for establishment ${establishment._id.toString()}:`,
        error,
      );
    }
  }

  /**
   * Records a scheduled reactivation on the establishment. MongoDB is the
   * record; reactivateDueEstablishments (EstablishmentReactivationTask, every
   * five minutes) carries it out.
   *
   * This used to add a delayed job to an `establishment-management` Bull
   * queue that was never registered and had no processor: the queue was
   * always undefined, so the method logged "MANUAL REACTIVATION REQUIRED" and
   * returned without storing anything, and no suspension ever ended on its own.
   * The admin who scheduled it is stored so the automatic reactivation is
   * audited under their name.
   */
  /**
   * The admin's suspension choice, defaults applied: an administrative
   * suspension that cancels the open orders. A safety suspension always
   * cancels them (food that may not be safe is not handed over), so asking to
   * keep them is refused before anything is written.
   */
  private suspensionChoice(updateDto: UpdateEstablishmentStatusDto): {
    kind: EstablishmentSuspensionKind;
    openOrders: SuspensionOpenOrderChoice;
  } {
    const kind = updateDto.suspensionKind ?? 'administrative';
    const openOrders = updateDto.openOrders ?? 'cancel';
    if (kind === 'safety' && openOrders === 'keep') {
      throw new BadRequestException(appError('SAFETY_SUSPENSION_CANCELS_ORDERS'));
    }
    return { kind, openOrders };
  }

  /**
   * The reactivation date of a suspension, or undefined when there is none.
   * Rejects an unparseable or non-future date with a 400 before anything is
   * written.
   */
  private parseReactivationDate(updateDto: UpdateEstablishmentStatusDto): Date | undefined {
    const raw = updateDto.reactivationDate as Date | string | undefined;
    if (updateDto.status !== EstablishmentStatus.SUSPENDED || raw === undefined || raw === null) {
      return undefined;
    }
    const date = raw instanceof Date ? raw : new Date(raw);
    if (Number.isNaN(date.getTime())) {
      throw new BadRequestException(appError('INVALID_DATE'));
    }
    if (date.getTime() <= Date.now()) {
      throw new BadRequestException(appError('REACTIVATION_DATE_IN_PAST'));
    }
    return date;
  }

  private async scheduleReactivation(
    establishmentId: string,
    reactivationDate: Date,
    adminId: string,
    adminEmail: string,
  ): Promise<void> {
    if (reactivationDate.getTime() <= Date.now()) {
      this.logger.warn(
        `Reactivation date ${reactivationDate.toISOString()} is in the past for establishment ${establishmentId}; not scheduled`,
      );
      return;
    }

    await this.establishmentModel.updateOne(
      { _id: new Types.ObjectId(establishmentId) },
      {
        $set: {
          'metadata.scheduledReactivation': {
            scheduledFor: reactivationDate,
            scheduledAt: new Date(),
            status: 'pending',
            scheduledByAdminId: adminId,
            scheduledByAdminEmail: adminEmail,
          },
        },
      },
    );

    this.logger.log(
      `Reactivation scheduled for establishment ${establishmentId} on ${reactivationDate.toISOString()}`,
    );

    await this.eventBus.emit(
      'admin.establishment.reactivation_scheduled',
      new AdminEstablishmentReactivationScheduledEvent(
        establishmentId,
        adminId,
        adminEmail,
        reactivationDate,
      ),
    );
  }

  /**
   * Cancels a pending scheduled reactivation. Called on every status change
   * other than a (re-)suspension, so an establishment an admin reactivated or
   * rejected by hand is never reactivated later by the sweep.
   */
  async cancelScheduledReactivation(establishmentId: string): Promise<void> {
    try {
      await this.establishmentModel.updateOne(
        {
          _id: new Types.ObjectId(establishmentId),
          'metadata.scheduledReactivation.status': 'pending',
          // The schema defaults `status` to 'pending' on every establishment,
          // so only a record with a date is a real schedule.
          'metadata.scheduledReactivation.scheduledFor': { $exists: true },
        },
        {
          $set: {
            'metadata.scheduledReactivation.status': 'cancelled',
            'metadata.scheduledReactivation.cancelledAt': new Date(),
          },
        },
      );
    } catch (error) {
      this.logger.error(
        `Failed to cancel scheduled reactivation for establishment ${establishmentId}:`,
        error,
      );
    }
  }

  /**
   * Reactivates every suspended establishment whose scheduled reactivation is
   * due. Each one is claimed with an atomic conditional update (still
   * SUSPENDED, still pending, due), so two runs can never both act on it, and
   * a cancelled or manually changed establishment is never touched. It then
   * leaves the same trail as a manual reactivation: an audit entry under the
   * admin who scheduled it, and the status-change events other modules react
   * to.
   *
   * @returns how many establishments were reactivated
   */
  async reactivateDueEstablishments(now: Date = new Date()): Promise<number> {
    // `scheduledFor <= now` also excludes the schema's default record, which
    // has status 'pending' and no date on every establishment.
    const dueFilter = {
      status: EstablishmentStatus.SUSPENDED,
      'metadata.scheduledReactivation.status': 'pending',
      'metadata.scheduledReactivation.scheduledFor': { $lte: now },
    };

    const due = await this.establishmentModel
      .find(dueFilter)
      .select('_id subscriptionStatus trialEndsAt subscriptionExpiresAt tradingStop')
      .limit(EstablishmentManagementService.REACTIVATION_BATCH)
      .lean<ReactivationCandidate[]>()
      .exec();

    let reactivated = 0;
    for (const candidate of due) {
      try {
        if (await this.reactivateOne(candidate, dueFilter, now)) {
          reactivated += 1;
        }
      } catch (error) {
        // One failure must not stop the rest of the batch.
        this.logger.error(
          `Scheduled reactivation failed for establishment ${candidate._id.toString()}:`,
          error,
        );
      }
    }
    return reactivated;
  }

  /**
   * Claims and reactivates one due establishment; false when another run got
   * it first or it changed since it was read.
   *
   * What it becomes is the rule the admin ACTIVE path applies
   * (`reactivatedTradingState`), read on the store as it was read: a store
   * that trades again is switched on and its stop cleared; one whose trial
   * or subscription lapsed during the suspension stays off and is stopped
   * for that end (its open orders cancelled, any the suspension kept
   * included), then settled. The claim pins every field the rule read, so a
   * store paid, extended or stopped meanwhile is not reactivated on a stale
   * reading; the next run reads it again.
   * Audit, events and the owner notification run after the claim, each on its
   * own, so one failing does not skip the others.
   */
  private async reactivateOne(
    candidate: ReactivationCandidate,
    dueFilter: Record<string, unknown>,
    now: Date,
  ): Promise<boolean> {
    const state = reactivatedTradingState(candidate, now);
    const establishment = await this.establishmentModel.findOneAndUpdate(
      {
        _id: candidate._id,
        ...dueFilter,
        subscriptionStatus: candidate.subscriptionStatus ?? { $exists: false },
        // `null` also matches a missing field.
        trialEndsAt: candidate.trialEndsAt ?? null,
        subscriptionExpiresAt: candidate.subscriptionExpiresAt ?? null,
        'tradingStop.at': candidate.tradingStop?.at ?? null,
      },
      {
        $set: {
          status: EstablishmentStatus.ACTIVE,
          isActive: state.isActive,
          lastActiveAt: state.lastActiveAt,
          'metadata.scheduledReactivation.status': 'completed',
          'metadata.scheduledReactivation.completedAt': now,
          ...(state.tradingStop ? { tradingStop: state.tradingStop } : {}),
        },
        $unset: { rejectionReason: '', ...(state.tradingStop ? {} : { tradingStop: '' }) },
      },
      { new: true },
    );
    if (!establishment) {
      return false;
    }
    await this.forgetCachedEstablishment(candidate._id.toString());

    const schedule = establishment.metadata?.scheduledReactivation;
    const adminId = schedule?.scheduledByAdminId;
    const adminEmail = schedule?.scheduledByAdminEmail ?? 'scheduled-reactivation';
    const reason = 'Scheduled reactivation: suspension period ended';
    const establishmentId = establishment._id.toString();
    const update = {
      status: EstablishmentStatus.ACTIVE,
      reason,
      sendNotification: true,
    } as UpdateEstablishmentStatusDto;

    // Its trial or subscription is over: the stop just recorded is settled
    // now (the system audit lists what it cancels). Never throws.
    if (state.settle) {
      await this.storeStop.settleSafely(establishmentId);
    }

    await this.runIsolated(`audit for ${establishmentId}`, async () => {
      if (adminId === undefined || !Types.ObjectId.isValid(adminId)) {
        this.logger.warn(
          `Establishment ${establishmentId} reactivated on schedule with no recorded scheduling admin; no audit entry written`,
        );
        return;
      }
      await this.auditService.logEstablishmentAction({
        adminId,
        adminEmail,
        action: this.getActionForStatusChange(EstablishmentStatus.ACTIVE),
        establishmentId,
        previousValue: { status: EstablishmentStatus.SUSPENDED, isActive: false },
        newValue: { status: EstablishmentStatus.ACTIVE, isActive: state.isActive, reason },
        reason,
        userAgent: 'establishment-reactivation-task',
      });
    });
    await this.runIsolated(`events for ${establishmentId}`, async () => {
      await this.emitStatusChangeEvent(
        establishment,
        EstablishmentStatus.SUSPENDED,
        update,
        adminId ?? '',
        adminEmail,
      );
    });
    await this.runIsolated(`owner notification for ${establishmentId}`, async () => {
      await this.sendStatusChangeNotification(establishment, update);
    });

    this.logger.log(`Establishment ${establishmentId} reactivated on schedule`);
    return true;
  }

  /** Runs one side effect of a committed change; logs a failure instead of throwing. */
  private async runIsolated(label: string, task: () => Promise<void>): Promise<void> {
    try {
      await task();
    } catch (error) {
      this.logger.error(`Scheduled reactivation: ${label} failed:`, error);
    }
  }

  /** Bounded per run; the next run takes the rest. */
  private static readonly REACTIVATION_BATCH = 100;

  /**
   * Emit approval/rejection event for establishment
   * Triggers search indexing, merchant onboarding, analytics
   */
  private async emitApprovalEvent(
    establishment: EstablishmentDocument,
    approveDto: ApproveEstablishmentDto,
    adminId: string,
    adminEmail: string,
  ): Promise<void> {
    try {
      const ownerId = establishment.ownerId.toString();

      if (approveDto.approved) {
        await this.eventBus.emit(
          'admin.establishment.approved',
          new AdminEstablishmentApprovedEvent(
            establishment._id.toString(),
            adminId,
            adminEmail,
            establishment.name,
            ownerId,
            approveDto.adminNotes,
          ),
        );
      } else {
        await this.eventBus.emit(
          'admin.establishment.rejected',
          new AdminEstablishmentRejectedEvent(
            establishment._id.toString(),
            adminId,
            adminEmail,
            establishment.name,
            ownerId,
            approveDto.reason ?? 'No reason provided',
            approveDto.adminNotes,
          ),
        );
      }

      this.logger.debug(
        `Emitted ${approveDto.approved ? 'approval' : 'rejection'} event for establishment ${establishment._id.toString()}`,
      );
    } catch (error) {
      this.logger.error(
        `Failed to emit approval event for establishment ${establishment._id.toString()}:`,
        error,
      );
    }
  }

  /**
   * Emits the status change events other modules react to (notifications,
   * search, analytics). Withdrawing a suspended store's offers is not one of
   * them: the store stop does that (`StoreStopService`), in the request.
   */
  private async emitStatusChangeEvent(
    establishment: EstablishmentDocument,
    previousStatus: EstablishmentStatus,
    updateDto: UpdateEstablishmentStatusDto,
    adminId: string,
    adminEmail: string,
  ): Promise<void> {
    try {
      const establishmentId = establishment._id.toString();
      const ownerId = establishment.ownerId.toString();

      // Emit generic status change event
      await this.eventBus.emit(
        'admin.establishment.status_changed',
        new AdminEstablishmentStatusChangedEvent(
          establishmentId,
          adminId,
          adminEmail,
          previousStatus,
          updateDto.status,
          updateDto.reason,
        ),
      );

      // Emit specific status events for targeted reactions
      if (updateDto.status === EstablishmentStatus.SUSPENDED) {
        await this.eventBus.emit(
          'admin.establishment.suspended',
          new AdminEstablishmentSuspendedEvent(
            establishmentId,
            adminId,
            adminEmail,
            establishment.name,
            ownerId,
            updateDto.reason || 'No reason provided',
            updateDto.reactivationDate,
            updateDto.adminNotes,
          ),
        );
      } else if (
        updateDto.status === EstablishmentStatus.ACTIVE &&
        previousStatus === EstablishmentStatus.SUSPENDED
      ) {
        await this.eventBus.emit(
          'admin.establishment.reactivated',
          new AdminEstablishmentReactivatedEvent(
            establishmentId,
            adminId,
            adminEmail,
            establishment.name,
            ownerId,
            updateDto.reason,
          ),
        );
      }

      this.logger.debug(
        `Emitted status change events for establishment ${establishmentId}: ${previousStatus} → ${updateDto.status}`,
      );
    } catch (error) {
      this.logger.error(
        `Failed to emit status change events for establishment ${establishment._id.toString()}:`,
        error,
      );
    }
  }

  /**
   * Extends a merchant's free trial. Accepts either an absolute `trialEndsAt` or
   * a relative `extendByDays` offset. Flips `subscriptionStatus` back to 'trial'
   * if the merchant was already suspended, clears the expiring-soon notification
   * gate so the 2-day warning can fire again, and emits an audit event.
   */
  async extendTrial(
    establishmentId: string,
    extendDto: ExtendTrialDto,
    adminId: string,
    adminEmail: string,
    ipAddress: string,
    userAgent: string,
  ): Promise<IEstablishment> {
    const establishment = await this.establishmentModel.findById(establishmentId);
    if (!establishment) {
      throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
    }

    if (extendDto.trialEndsAt === undefined && extendDto.extendByDays === undefined) {
      throw new BadRequestException(appError('TRIAL_EXTENSION_REQUIRED'));
    }

    const previousTrialEndsAt = establishment.trialEndsAt;
    const previousSubscriptionStatus = establishment.subscriptionStatus;

    let newTrialEndsAt: Date;
    if (extendDto.trialEndsAt !== undefined) {
      newTrialEndsAt = new Date(extendDto.trialEndsAt);
      if (Number.isNaN(newTrialEndsAt.getTime()) || newTrialEndsAt.getTime() <= Date.now()) {
        throw new BadRequestException(appError('TRIAL_END_IN_PAST'));
      }
    } else {
      const base =
        previousTrialEndsAt && previousTrialEndsAt.getTime() > Date.now()
          ? previousTrialEndsAt
          : new Date();
      newTrialEndsAt = new Date(
        base.getTime() + (extendDto.extendByDays ?? 0) * 24 * 60 * 60 * 1000,
      );
    }

    // What is stored, audited, logged and announced: the Tunis midnight
    // after the last trial day, not the instant asked for.
    const trialEndsAt = trialEndAtTunisMidnight(newTrialEndsAt);
    establishment.trialEndsAt = trialEndsAt;
    establishment.subscriptionStatus = 'trial';
    delete (establishment as { trialExpiringNotifiedAt?: Date }).trialExpiringNotifiedAt;
    if (establishment.status === EstablishmentStatus.SUSPENDED) {
      establishment.status = EstablishmentStatus.ACTIVE;
    }
    // The shared rule on the store as it now is: trading again only when
    // nothing else stops it (an INACTIVE or REJECTED store stays stopped).
    const settle = this.applyTradingState(establishment, tradingStateAfter(establishment));

    const updatedEstablishment = await establishment.save();
    await this.forgetCachedEstablishment(establishmentId);
    if (settle) {
      // Still stopped: its stop is settled (the system audit lists what it cancels). Never throws.
      await this.storeStop.settleSafely(establishmentId);
    }

    await this.auditService.logEstablishmentAction({
      adminId,
      adminEmail,
      action: AdminAction.ESTABLISHMENT_TRIAL_EXTENDED,
      establishmentId,
      previousValue: {
        trialEndsAt: previousTrialEndsAt,
        subscriptionStatus: previousSubscriptionStatus,
      },
      newValue: {
        trialEndsAt,
        subscriptionStatus: 'trial',
        adminNotes: extendDto.adminNotes,
      },
      reason: extendDto.adminNotes,
      ipAddress,
      userAgent,
    });

    this.logger.log(
      `Trial for establishment ${establishmentId} extended to ${trialEndsAt.toISOString()} by admin ${adminEmail}`,
    );

    try {
      await this.eventBus.emit(
        'establishment.trial.extended',
        new EstablishmentTrialExtendedEvent(
          establishment._id.toString(),
          adminId,
          adminEmail,
          establishment.name,
          establishment.ownerId.toString(),
          previousTrialEndsAt,
          trialEndsAt,
        ),
      );
    } catch (error) {
      this.logger.error(
        `Failed to emit establishment.trial.extended event for ${establishmentId}:`,
        error,
      );
    }

    return EstablishmentMapper.toInterface(
      updatedEstablishment as unknown as Parameters<typeof EstablishmentMapper.toInterface>[0],
    );
  }

  /**
   * Grants a paid subscription without going through Konnect — a merchant who
   * paid by transfer, or a partner on an agreed arrangement.
   *
   * It used to set `subscriptionStatus = 'paid'` and stop there. The daily scan
   * selects `{ subscriptionStatus: 'paid', subscriptionExpiresAt: { $lt: now } }`
   * and a missing field never satisfies `$lt`, so every merchant granted this way
   * was subscribed for life. Both paid establishments in production were in that
   * state, neither having ever paid through the gateway.
   *
   * It now grants a real period, computed by the same function the webhook uses.
   * Renewing before the current expiry extends it rather than resetting it, so an
   * admin recording an early payment does not shorten what the merchant has.
   */
  async markAsPaid(
    establishmentId: string,
    markAsPaidDto: MarkAsPaidDto,
    adminId: string,
    adminEmail: string,
    ipAddress: string,
    userAgent: string,
  ): Promise<IEstablishment> {
    const establishment = await this.establishmentModel.findById(establishmentId);
    if (!establishment) {
      throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
    }

    const previousSubscriptionStatus = establishment.subscriptionStatus;
    const previousTrialEndsAt = establishment.trialEndsAt;
    const previousExpiresAt = establishment.subscriptionExpiresAt;

    const cycle = toSubscriptionCycle(markAsPaidDto.cycle);
    const tier = markAsPaidDto.tier === 'pro' ? 'pro' : 'standard';

    // Same rule as the Konnect webhook: extend a live subscription, restart a
    // lapsed one. Anything not currently 'paid' has no period worth keeping.
    const currentExpiry =
      establishment.subscriptionStatus === 'paid' ? establishment.subscriptionExpiresAt : undefined;

    establishment.subscriptionStatus = 'paid';
    establishment.subscriptionTier = tier;
    establishment.subscriptionCycle = cycle;
    establishment.subscriptionExpiresAt = nextSubscriptionExpiry(cycle, currentExpiry);
    delete (establishment as { trialEndsAt?: Date }).trialEndsAt;
    delete (establishment as { trialExpiringNotifiedAt?: Date }).trialExpiringNotifiedAt;
    if (establishment.status === EstablishmentStatus.SUSPENDED) {
      establishment.status = EstablishmentStatus.ACTIVE;
    }
    // The same rule as a trial extension: trading again only when nothing else stops it.
    const settle = this.applyTradingState(establishment, tradingStateAfter(establishment));

    const updatedEstablishment = await establishment.save();
    await this.forgetCachedEstablishment(establishmentId);
    if (settle) {
      await this.storeStop.settleSafely(establishmentId);
    }

    await this.auditService.logEstablishmentAction({
      adminId,
      adminEmail,
      action: AdminAction.ESTABLISHMENT_MARKED_AS_PAID,
      establishmentId,
      previousValue: {
        subscriptionStatus: previousSubscriptionStatus,
        trialEndsAt: previousTrialEndsAt,
        subscriptionExpiresAt: previousExpiresAt,
      },
      newValue: {
        subscriptionStatus: 'paid',
        subscriptionTier: tier,
        subscriptionCycle: cycle,
        // The granted period is the point of the action — an audit that omits it
        // cannot answer "what did this admin actually give away".
        subscriptionExpiresAt: updatedEstablishment.subscriptionExpiresAt,
        adminNotes: markAsPaidDto.adminNotes,
      },
      reason: markAsPaidDto.adminNotes,
      ipAddress,
      userAgent,
    });

    this.logger.log(`Establishment ${establishmentId} marked as paid by admin ${adminEmail}`);

    try {
      await this.eventBus.emit(
        'establishment.marked_as_paid',
        new EstablishmentMarkedAsPaidEvent(
          establishment._id.toString(),
          adminId,
          adminEmail,
          establishment.name,
          establishment.ownerId.toString(),
        ),
      );
    } catch (error) {
      this.logger.error(
        `Failed to emit establishment.marked_as_paid event for ${establishmentId}:`,
        error,
      );
    }

    return EstablishmentMapper.toInterface(
      updatedEstablishment as unknown as Parameters<typeof EstablishmentMapper.toInterface>[0],
    );
  }

  /**
   * Lifts today's stop of the shop's publications
   * (`Establishment.publishingStop`, put by an administrator's cancel of one
   * of its offers): the shop may publish again at once. Only today's stop: one
   * from an earlier day already ended by itself. Recorded in the audit log;
   * `lifted` false, nothing changed and nothing recorded, when nothing
   * stopped the shop today.
   *
   * @throws NotFoundException ESTABLISHMENT_NOT_FOUND
   */
  async liftPublishingStop(
    establishmentId: string,
    adminId: string,
    adminEmail: string,
    ipAddress: string,
    userAgent: string,
  ): Promise<PublishingStopLiftDto> {
    const id = new Types.ObjectId(establishmentId);
    const before = await this.establishmentModel
      .findOneAndUpdate(
        { _id: id, 'publishingStop.date': publishingDayOf(new Date()) },
        { $unset: { publishingStop: '' } },
      )
      .select('publishingStop')
      .lean<Pick<Establishment, 'publishingStop'>>()
      .exec();
    if (before === null) {
      const exists = await this.establishmentModel.exists({ _id: id }).exec();
      if (exists === null) {
        throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
      }
      return { lifted: false };
    }

    const stop = before.publishingStop;
    await this.auditService.logEstablishmentAction({
      adminId,
      adminEmail,
      action: AdminAction.ESTABLISHMENT_PUBLISHING_STOP_LIFTED,
      establishmentId,
      previousValue: {
        date: stop?.date,
        stoppedAt: stop?.at,
        stoppedBy: stop?.by.toString(),
        cancelledOfferId: stop?.offerId.toString(),
      },
      newValue: { publishingStop: null },
      ipAddress,
      userAgent,
    });
    this.logger.log(`Publishing stop of establishment ${establishmentId} lifted by ${adminEmail}`);
    return { lifted: true };
  }
}
