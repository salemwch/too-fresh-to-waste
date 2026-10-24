import { UserRole } from '@foodwaste/shared';

import { refIdOf } from '../../common/utils/mongo.utils';
import { EstablishmentStatus } from '../schemas/establishment.schema';

/** The fields of `req.user` that decide what a caller may see of an establishment. */
export interface EstablishmentViewer {
  userId: string;
  role: UserRole | string;
  assignedEstablishmentId?: string | null | undefined;
}

/**
 * How much of one establishment a caller may see.
 *
 * - `full`: the stored document and the owner's contact (owner, admin, moderator).
 * - `manager`: the stored document, the owner's name without their contact
 *   (the location manager assigned to it).
 * - `public`: the shop card a consumer sees (anyone else, once approved).
 * - `none`: answered as an unknown id (anyone else, never approved).
 */
export type EstablishmentAccess = 'full' | 'manager' | 'public' | 'none';

/**
 * Statuses an establishment has before an administrator ever approved it.
 * SUSPENDED and INACTIVE come after approval: those shops were public, and
 * past orders and favourites still point at them.
 */
const NEVER_APPROVED: ReadonlySet<string> = new Set([
  EstablishmentStatus.PENDING,
  EstablishmentStatus.REJECTED,
]);

/**
 * What the public card carries: the fields a shop page shows. Everything
 * else (owner, organisation, legal documents, commission, subscription,
 * payment references, admin metadata, rejection reason) stays out.
 */
const PUBLIC_FIELDS = [
  '_id',
  'name',
  'description',
  'type',
  'status',
  'address',
  'coordinates',
  'phoneNumber',
  'email',
  'website',
  'images',
  'cuisineTypes',
  'businessHours',
  'averageRating',
  'totalReviews',
  'totalOffers',
  'completedOrders',
  'isActive',
  'isVerified',
  'acceptsReservations',
  'createdAt',
  'updatedAt',
  // Computed by `$geoNear` on the list routes, not stored.
  'distance',
] as const;

/** The owner fields a location manager may see: who they work for, not how to reach them. */
const MANAGER_OWNER_FIELDS = ['_id', 'firstName', 'lastName'] as const;

function pick(source: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const key of keys) {
    if (source[key] !== undefined) {
      picked[key] = source[key];
    }
  }
  return picked;
}

/** Administrators and moderators see every establishment whole, in any status. */
export function isEstablishmentStaff(viewer: EstablishmentViewer): boolean {
  return viewer.role === UserRole.ADMIN || viewer.role === UserRole.MODERATOR;
}

/**
 * Each row of a list as the caller may see it (see `establishmentViewFor`).
 * Rows the caller may not see at all are dropped.
 */
export function establishmentListViewFor(
  establishments: readonly object[],
  viewer: EstablishmentViewer,
): Array<Record<string, unknown>> {
  const views: Array<Record<string, unknown>> = [];
  for (const establishment of establishments) {
    const view = establishmentViewFor(establishment as Record<string, unknown>, viewer);
    if (view !== null) {
      views.push(view);
    }
  }
  return views;
}

/**
 * Decides the caller's access from the establishment as looked up (owner
 * populated or not, fresh or from the JSON cache, where ids are strings).
 */
export function establishmentAccessFor(
  establishment: { _id?: unknown; ownerId?: unknown; status?: unknown },
  viewer: EstablishmentViewer,
): EstablishmentAccess {
  if (viewer.role === UserRole.ADMIN || viewer.role === UserRole.MODERATOR) {
    return 'full';
  }
  if (refIdOf(establishment.ownerId) === viewer.userId) {
    return 'full';
  }
  if (
    viewer.role === UserRole.LOCATION_MANAGER &&
    viewer.assignedEstablishmentId !== null &&
    viewer.assignedEstablishmentId !== undefined &&
    refIdOf(establishment._id) === viewer.assignedEstablishmentId
  ) {
    return 'manager';
  }
  return NEVER_APPROVED.has(String(establishment.status)) ? 'none' : 'public';
}

/**
 * The caller's view of an establishment. Always a new object: the input may
 * be the cached copy every caller shares, and must not be changed.
 *
 * Returns `null` for `none`; the caller answers it as an unknown id.
 */
export function establishmentViewFor(
  establishment: Record<string, unknown>,
  viewer: EstablishmentViewer,
): Record<string, unknown> | null {
  const access = establishmentAccessFor(establishment, viewer);
  switch (access) {
    case 'full':
      return { ...establishment };
    case 'manager': {
      const owner = establishment['ownerId'];
      return {
        ...establishment,
        ownerId:
          owner !== null && typeof owner === 'object'
            ? pick(owner as Record<string, unknown>, MANAGER_OWNER_FIELDS)
            : owner,
      };
    }
    case 'public':
      return pick(establishment, PUBLIC_FIELDS);
    case 'none':
      return null;
  }
}
