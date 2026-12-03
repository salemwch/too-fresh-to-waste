import { UserRole, UserStatus } from '@foodwaste/shared';
import type { FilterQuery, Types } from 'mongoose';

import type { UserDocument } from '../schemas/user.schema';

/**
 * The people a shop notice goes to: the shop's owner and its location
 * managers (`assignedEstablishmentId`), active accounts only, less the ones
 * in `handled` (already told, so a retry tells only who is left). A shop
 * whose owner is missing reaches its managers alone.
 */
export function activeShopStaffFilter(
  shop: { _id: Types.ObjectId; ownerId?: Types.ObjectId | null },
  handled: readonly Types.ObjectId[] = [],
): FilterQuery<UserDocument> {
  return {
    status: UserStatus.ACTIVE,
    _id: { $nin: handled },
    $or: [
      ...(shop.ownerId ? [{ _id: shop.ownerId }] : []),
      { role: UserRole.LOCATION_MANAGER, assignedEstablishmentId: shop._id },
    ],
  };
}
