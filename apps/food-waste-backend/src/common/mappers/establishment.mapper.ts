import {
  DEFAULT_ESTABLISHMENT_LOCATION_SOURCE,
  type EstablishmentLocationSource,
} from '@foodwaste/shared';

import { EstablishmentType, EstablishmentStatus } from '../interfaces/establishment.interface';

import type {
  IEstablishment,
  IEstablishmentOverview,
  IEstablishmentOwner,
  IEstablishmentStats,
  IEstablishmentListResponse,
} from '../interfaces/establishment.interface';

/** The owner's account as the admin reads look it up (`getOwnerLookupStages`). */
interface OwnerAccountLike {
  _id: { toString(): string };
  firstName?: string;
  lastName?: string;
  email?: string;
}

/**
 * A stored establishment, read raw by an aggregate or as a document: the
 * schema's own field names (`phoneNumber`, a GeoJSON point), plus what the
 * admin reads add to it (the owner's account, activity dates).
 */
interface EstablishmentLike {
  _id?: { toString(): string };
  name?: string;
  description?: string;
  email?: string;
  phoneNumber?: string;
  type?: IEstablishment['type'];
  status?: IEstablishment['status'];
  locationSource?: EstablishmentLocationSource;
  address?: {
    street?: string;
    city?: string;
    postalCode?: string;
    country?: string;
    /** GeoJSON: `[longitude, latitude]`. */
    coordinates?: { coordinates?: number[] };
  };
  isVerified?: boolean;
  verifiedAt?: Date;
  averageRating?: number;
  totalReviews?: number;
  ownerId?: { toString(): string };
  ownerAccount?: OwnerAccountLike;
  createdAt?: Date;
  updatedAt?: Date;
  // Activity fields computed by admin aggregation pipeline
  lastOrderAt?: Date;
  lastOfferCreatedAt?: Date;
  ownerLastLoginAt?: Date;
  lastActivityAt?: Date;
  subscriptionStatus?: IEstablishment['subscriptionStatus'];
  trialEndsAt?: Date;
  subscriptionCycle?: IEstablishment['subscriptionCycle'];
  subscriptionTier?: IEstablishment['subscriptionTier'];
  subscriptionExpiresAt?: Date;
}

interface OverviewLike {
  total?: number;
  pending?: number;
  active?: number;
  suspended?: number;
  rejected?: number;
  activeLastThirtyDays?: number;
}

interface StatsLike {
  totalOrders?: number;
  completedOrders?: number;
  cancelledOrders?: number;
  completionRate?: number;
  totalRevenue?: number;
  averageOrderValue?: number;
  totalOffers?: number;
  activeOffers?: number;
  soldOutOffers?: number;
  expiredOffers?: number;
  periodStart?: Date;
  periodEnd?: Date;
}

interface ListResponseLike {
  establishments?: EstablishmentLike[];
  total?: number;
  page?: number;
  limit?: number;
  totalPages?: number;
}

/** The dates sent only when stored. */
const OPTIONAL_DATES = [
  'verifiedAt',
  'lastOrderAt',
  'lastOfferCreatedAt',
  'ownerLastLoginAt',
  'lastActivityAt',
  'trialEndsAt',
  'subscriptionExpiresAt',
] as const;

type OptionalDate = (typeof OPTIONAL_DATES)[number];

function ownerOf(account: OwnerAccountLike | undefined): IEstablishmentOwner | null {
  if (account === undefined) {
    return null;
  }
  return {
    id: account._id.toString(),
    firstName: account.firstName ?? '',
    lastName: account.lastName ?? '',
    email: account.email ?? '',
  };
}

/** The stored ones only: an absent date stays absent rather than becoming `undefined`. */
function storedDates(document: EstablishmentLike): Partial<Record<OptionalDate, Date>> {
  const dates: Partial<Record<OptionalDate, Date>> = {};
  for (const key of OPTIONAL_DATES) {
    const value = document[key];
    if (value !== undefined && value !== null) {
      dates[key] = value;
    }
  }
  return dates;
}

export class EstablishmentMapper {
  static toInterface(document: EstablishmentLike | null | undefined): IEstablishment {
    if (document === null || document === undefined) {
      throw new Error('Document cannot be null or undefined');
    }

    const [longitude = 0, latitude = 0] = document.address?.coordinates?.coordinates ?? [];
    return {
      id: document._id?.toString() ?? '',
      name: document.name ?? '',
      description: document.description ?? '',
      email: document.email ?? '',
      phone: document.phoneNumber ?? '',
      type: document.type ?? EstablishmentType.OTHER,
      status: document.status ?? EstablishmentStatus.PENDING,
      // An aggregate reads stored documents raw: one from before the field is a Places one.
      locationSource: document.locationSource ?? DEFAULT_ESTABLISHMENT_LOCATION_SOURCE,
      address: {
        street: document.address?.street ?? '',
        city: document.address?.city ?? '',
        postalCode: document.address?.postalCode ?? '',
        country: document.address?.country ?? '',
        coordinates: { latitude, longitude },
      },
      isVerified: document.isVerified ?? false,
      averageRating: document.averageRating ?? 0,
      totalReviews: document.totalReviews ?? 0,
      ownerId: document.ownerId?.toString() ?? '',
      owner: ownerOf(document.ownerAccount),
      createdAt: document.createdAt ?? new Date(),
      updatedAt: document.updatedAt ?? new Date(),
      subscriptionStatus: document.subscriptionStatus ?? 'trial',
      ...(document.subscriptionCycle ? { subscriptionCycle: document.subscriptionCycle } : {}),
      ...(document.subscriptionTier ? { subscriptionTier: document.subscriptionTier } : {}),
      ...storedDates(document),
    };
  }

  static toInterfaceArray(documents: EstablishmentLike[]): IEstablishment[] {
    return documents.map(doc => this.toInterface(doc));
  }

  static toOverviewInterface(data: OverviewLike): IEstablishmentOverview {
    return {
      total: data.total ?? 0,
      pending: data.pending ?? 0,
      active: data.active ?? 0,
      suspended: data.suspended ?? 0,
      rejected: data.rejected ?? 0,
      activeLastThirtyDays: data.activeLastThirtyDays ?? 0,
    };
  }

  static toStatsInterface(data: StatsLike): IEstablishmentStats {
    return {
      totalOrders: data.totalOrders ?? 0,
      completedOrders: data.completedOrders ?? 0,
      cancelledOrders: data.cancelledOrders ?? 0,
      completionRate: data.completionRate ?? 0,
      totalRevenue: data.totalRevenue ?? 0,
      averageOrderValue: data.averageOrderValue ?? 0,
      totalOffers: data.totalOffers ?? 0,
      activeOffers: data.activeOffers ?? 0,
      soldOutOffers: data.soldOutOffers ?? 0,
      expiredOffers: data.expiredOffers ?? 0,
      periodStart: data.periodStart ?? new Date(),
      periodEnd: data.periodEnd ?? new Date(),
    };
  }

  static toListResponse(data: ListResponseLike): IEstablishmentListResponse {
    return {
      establishments: this.toInterfaceArray(data.establishments ?? []),
      total: data.total ?? 0,
      page: data.page ?? 1,
      limit: data.limit ?? 20,
      totalPages: data.totalPages ?? 0,
    };
  }
}
