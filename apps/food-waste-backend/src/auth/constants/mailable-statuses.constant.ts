import { UserStatus } from '@foodwaste/shared';

/**
 * Account states allowed to receive authentication mail (password reset,
 * verification) and the account notices (password changed, too many wrong
 * passwords, two-step changed).
 *
 * PENDING is included deliberately: a user who registered but has not verified
 * yet is precisely who needs a verification — or reset — link. Every other
 * state (suspended, blocked, deleted, anonymized) describes a disabled account,
 * and a working link would hand back a way in. The closure and restore
 * notices are about those states and are the only mail sent outside them.
 *
 * @see .claude/rules/auth-scenarios.md — "Never send auth emails to inactive accounts"
 */
export const MAILABLE_STATUSES: ReadonlySet<UserStatus> = new Set([
  UserStatus.ACTIVE,
  UserStatus.PENDING,
]);
