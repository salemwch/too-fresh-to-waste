import { UserRole } from '@foodwaste/shared';
import { ForbiddenException } from '@nestjs/common';

import { appError } from '../../common/errors';

/**
 * Pausing and resuming, an offer or the whole shop, are the shop's own
 * decision: its owner's or its location manager's. An administrator suspends
 * instead, a different stop with a different meaning. The routes admit only
 * these roles (`@Roles`); this keeps the rule for any other caller of the
 * services. Whether the shop is the caller's is checked apart.
 *
 * @throws ForbiddenException FORBIDDEN for any other role
 */
export function assertShopStaff(actor: { role: UserRole | string }): void {
  if (actor.role !== UserRole.MERCHANT && actor.role !== UserRole.LOCATION_MANAGER) {
    throw new ForbiddenException(appError('FORBIDDEN'));
  }
}
