import { BadRequestException } from '@nestjs/common';

import { appError } from '../../common/errors/app-error';
import { UserStatus } from '../schemas/user.schema';

/**
 * Statuses only closing and erasing set (`UsersService.softDelete` /
 * `eraseAccount`) and only restore leaves (`account-anonymization.util.ts`).
 * A bare status write would skip the token revocation, the 30-day clock and
 * the anonymisation, so every route that writes a status refuses them
 * (`USER_STATUS_USE_DELETE`) and refuses any status on an account already
 * closed (`USER_ACCOUNT_CLOSED`).
 */
export const CLOSING_STATUSES: ReadonlySet<UserStatus> = new Set([
  UserStatus.DELETED,
  UserStatus.ANONYMIZED,
]);

/** Refuses a status write that would close or erase the account (400 `USER_STATUS_USE_DELETE`). */
export function refuseClosingStatus(status: UserStatus | undefined): void {
  if (status !== undefined && CLOSING_STATUSES.has(status)) {
    throw new BadRequestException(appError('USER_STATUS_USE_DELETE'));
  }
}

/**
 * The extra filter a write naming a status carries: it matches only an
 * account that is not closed, in the same write, so an account closed while
 * the request runs is never reopened by it. No filter when no status is named.
 */
export function statusWriteGuard(status: UserStatus | undefined): Record<string, unknown> {
  return status === undefined ? {} : { status: { $nin: [...CLOSING_STATUSES] }, deletedAt: null };
}

/**
 * The update a status write applies. Any status but ACTIVE refuses the
 * account's tokens, and the same write ends its sessions: it bumps the
 * revocation version and stamps the invalidation time, so no token issued
 * before it works again, even once the account is set back to ACTIVE.
 * The admin-event listener still ends the sessions after the reply (refresh
 * families, a second bump); it is no longer the only thing that does.
 */
export function statusWriteUpdate(
  status: UserStatus,
  alsoSet: Record<string, unknown> = {},
  now: Date = new Date(),
): { $set: Record<string, unknown>; $inc?: Record<string, number> } {
  if (status === UserStatus.ACTIVE) {
    return { $set: { ...alsoSet, status } };
  }
  return {
    $set: { ...alsoSet, status, lastTokenInvalidation: now },
    $inc: { tokenRevocationVersion: 1 },
  };
}
