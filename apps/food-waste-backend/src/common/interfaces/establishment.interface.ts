import {
  EstablishmentType,
  EstablishmentStatus,
  type EstablishmentLocationSource,
} from '@foodwaste/shared';

export { EstablishmentType, EstablishmentStatus };

/**
 * An establishment as the admin routes send it (`AdminEstablishmentResponseDto`),
 * read from the stored document by `EstablishmentMapper.toInterface`.
 */
export interface IEstablishment {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly email: string;
  readonly phone: string;
  readonly type: EstablishmentType;
  readonly status: EstablishmentStatus;
  /** `manual`: entered by hand at sign-up, no Google place (the review shows "Added by hand"). */
  readonly locationSource: EstablishmentLocationSource;
  readonly address: IEstablishmentAddress;
  readonly isVerified: boolean;
  readonly verifiedAt?: Date;
  readonly averageRating: number;
  readonly totalReviews: number;
  readonly ownerId: string;
  /**
   * The owner's account, as the reads that look it up send it (search,
   * pending approvals, detail). Null on an action's answer, which does not
   * look it up, and when the account is gone.
   */
  readonly owner: IEstablishmentOwner | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  // Activity tracking (computed from orders/offers/owner)
  readonly lastOrderAt?: Date;
  readonly lastOfferCreatedAt?: Date;
  readonly ownerLastLoginAt?: Date;
  readonly lastActivityAt?: Date;
  // Trial / subscription lifecycle
  readonly subscriptionStatus: 'trial' | 'paid' | 'suspended';
  readonly trialEndsAt?: Date;
  readonly subscriptionCycle?: 'monthly' | 'yearly';
  readonly subscriptionTier?: 'standard' | 'pro';
  readonly subscriptionExpiresAt?: Date;
}

export interface IEstablishmentOwner {
  readonly id: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
}

/**
 * Today's stop of a shop's publications (`Establishment.publishingStop`), as
 * the admin establishment detail shows it: an administrator cancelled one of
 * its offers today, so it puts nothing more on sale until tomorrow, unless an
 * administrator lifts it (`DELETE /admin/establishments/:id/publishing-stop`).
 */
export interface ITodayPublishingStop {
  readonly at: Date;
  readonly cancelledOfferId: string;
  /** Null when the offer is gone. */
  readonly cancelledOfferTitle: string | null;
  /** Null when the administrator's account is gone. */
  readonly stoppedByEmail: string | null;
}

/** `GET /admin/establishments/:id`: the establishment, and today's stop of its publications. */
export interface IAdminEstablishmentDetail extends IEstablishment {
  /** Null when nothing stops the shop today (a stop from an earlier day has ended). */
  readonly publishingStop: ITodayPublishingStop | null;
}

export interface IEstablishmentAddress {
  readonly street: string;
  readonly city: string;
  readonly postalCode: string;
  readonly country: string;
  readonly coordinates: {
    readonly latitude: number;
    readonly longitude: number;
  };
}

/** `GET /admin/establishments/:id/stats`: orders and offers created in the period. */
export interface IEstablishmentStats {
  readonly totalOrders: number;
  readonly completedOrders: number;
  readonly cancelledOrders: number;
  /** Completed orders out of all, in percent (0 to 100, two decimals). */
  readonly completionRate: number;
  readonly totalRevenue: number;
  readonly averageOrderValue: number;
  readonly totalOffers: number;
  readonly activeOffers: number;
  readonly soldOutOffers: number;
  readonly expiredOffers: number;
  readonly periodStart: Date;
  readonly periodEnd: Date;
}

export interface IEstablishmentOverview {
  readonly total: number;
  readonly pending: number;
  readonly active: number;
  readonly suspended: number;
  readonly rejected: number;
  /** Active establishments updated in the last 30 days. */
  readonly activeLastThirtyDays: number;
}

export interface IEstablishmentListResponse {
  readonly establishments: IEstablishment[];
  readonly total: number;
  readonly page: number;
  readonly limit: number;
  readonly totalPages: number;
}
