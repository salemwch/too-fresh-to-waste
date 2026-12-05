import { UserStatus } from '@foodwaste/shared';

/**
 * A closed account: closed by its owner or an administrator (DELETED, kept
 * 30 days so it can be restored) or erased (ANONYMIZED). Only
 * `UsersService.softDelete` / `eraseAccount` set these; nobody is behind such
 * an account, so it is never mailed, notified, told of a shop's orders or
 * paid, and no status write reopens it. The one list every reader imports;
 * data migrations keep their own literal (an applied migration must keep
 * meaning what it meant when it ran).
 */
export const CLOSED_ACCOUNT_STATUSES: readonly UserStatus[] = Object.freeze([
  UserStatus.DELETED,
  UserStatus.ANONYMIZED,
]);

/** Whether an account in this status is closed. A missing or unknown status is not. */
export function isClosedAccountStatus(status: string | null | undefined): boolean {
  return CLOSED_ACCOUNT_STATUSES.some(closed => closed === status);
}
