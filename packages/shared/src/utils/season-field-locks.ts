import { CycleStatus } from '../enums/voting.enum';

/** Season fields an admin can edit that a season's status can lock. */
export type SeasonLockableField =
  | 'prizes'
  | 'minimumBags'
  | 'seasonBagTarget'
  | 'cycleStartDate'
  | 'cycleEndDate'
  | 'recipientCount';

/**
 * Players work toward the goal, the threshold and the prizes from the day a
 * season starts, so those are fixed from ACTIVE; once voting opens, the end
 * date and the number of winners are fixed too. The name is never locked, and
 * the discount percent is locked by a claim, not by status.
 *
 * The server refuses a locked field (`FIELD_LOCKED_AFTER_ACTIVATION`) and the
 * admin form disables it, both from this one table, so they cannot disagree.
 */
const LOCKED_WHILE_ACTIVE: readonly SeasonLockableField[] = Object.freeze([
  'prizes',
  'minimumBags',
  'seasonBagTarget',
  'cycleStartDate',
] as const);
const LOCKED_AFTER_ACTIVE: readonly SeasonLockableField[] = Object.freeze([
  ...LOCKED_WHILE_ACTIVE,
  'cycleEndDate',
  'recipientCount',
]);
const NOTHING_LOCKED: readonly SeasonLockableField[] = Object.freeze([]);

/**
 * The fields a season in this status refuses to change. A DRAFT (or a season
 * not created yet) locks nothing; any other status, including one added
 * later, locks the most.
 */
export function seasonFieldsLockedIn(
  status: string | null | undefined,
): readonly SeasonLockableField[] {
  if (status === undefined || status === null || status === CycleStatus.DRAFT) {
    return NOTHING_LOCKED;
  }
  return status === CycleStatus.ACTIVE ? LOCKED_WHILE_ACTIVE : LOCKED_AFTER_ACTIVE;
}
