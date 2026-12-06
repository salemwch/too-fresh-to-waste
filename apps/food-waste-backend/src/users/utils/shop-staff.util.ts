import { UserRole, UserStatus } from '@foodwaste/shared';
import type { FilterQuery, Types } from 'mongoose';

import { CLOSED_ACCOUNT_STATUSES } from '../constants/closed-account-statuses.constant';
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

/**
 * The people told of a new order (`MerchantOrderAlertService`): the shop's
 * owner unless their account is closed, and its location managers while
 * active. Wider than `activeShopStaffFilter` for the owner on purpose: a shop
 * takes no new order while its owner is not ACTIVE (`OrdersService.create`,
 * `ownerLetsShopTrade`), but an order placed just before the owner left
 * ACTIVE, and every later step of the orders it keeps, still reaches the
 * person whose shop it is. A manager speaks for the shop only while active.
 */
export function newOrderStaffFilter(shop: {
  _id: Types.ObjectId;
  ownerId?: Types.ObjectId | null;
}): FilterQuery<UserDocument> {
  return {
    $or: [
      ...(shop.ownerId
        ? [{ _id: shop.ownerId, status: { $nin: [...CLOSED_ACCOUNT_STATUSES] } }]
        : []),
      {
        role: UserRole.LOCATION_MANAGER,
        assignedEstablishmentId: shop._id,
        status: UserStatus.ACTIVE,
      },
    ],
  };
}
