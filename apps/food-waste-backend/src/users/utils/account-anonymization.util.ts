import { UserStatus } from '@foodwaste/shared';

import { USER_AUDIT_LOG_MAX } from '../../common/constants/document-limits.constant';

/**
 * The one way an account's personal data is removed. A user row is never
 * deleted: orders, payments, refunds, reviews, issue reports and payouts point
 * at it by id (owner decision 2026-10-22, `.claude/work/account-closure-anonymisation.md`).
 *
 * An aggregation-pipeline update, so it is one atomic write and needs nothing
 * read first:
 * - the email is derived from `_id` (`deleted-<id>@deleted.invalid`, RFC 2606
 *   reserved), so it is unique, never mailable, and the same on every rerun;
 * - `$unset` really removes a field, where `$set: { x: undefined }` is dropped
 *   by Mongoose and keeps it;
 * - the audit log keeps only each entry's action and time (proof of what
 *   happened); its details carried IPs, login locations, masked phone numbers
 *   and free-text reasons. On consent records an `$unset` path removes the IP
 *   and user agent from every element and keeps the consent itself.
 *
 * Idempotent: on a row already anonymised every field is written to the value
 * it already holds (the token version, the timestamps and the audit entry only
 * move the first time), so a rerun of the erasure, the daily task or the
 * migration changes nothing.
 *
 * Used by `UsersService` (erasure and the 30-day task) and by the migration
 * that anonymises rows the old code removed or half-anonymised. The listeners'
 * side of an erasure (`admin.user.deleted`) is tracked by `erasureNotifiedAt`.
 */

/**
 * How long a closed account keeps its personal data, so an admin can restore
 * it, before the daily task anonymises it. The 30 days the archive used to
 * wait before removing the row, and what the account-deletion page promises.
 */
export const ACCOUNT_RESTORE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** Stored as the name of an anonymised account ("Deleted User", as the legal page says). */
const ANONYMIZED_FIRST_NAME = 'Deleted';
const ANONYMIZED_LAST_NAME = 'User';
const ANONYMIZED_EMAIL_DOMAIN = 'deleted.invalid';

/** What identifies the person, removed outright. */
const ANONYMIZED_REMOVED_FIELDS = [
  'password',
  'googleId',
  'phoneNumber',
  'avatar',
  'profileImage',
  'address',
  'emailVerificationToken',
  'emailVerificationExpires',
  'phoneVerificationCode',
  'phoneVerificationExpires',
  'phoneVerificationAttempts',
  'passwordResetToken',
  'passwordResetExpires',
  'invitedBy',
  'deletionReason',
  'locationPreferences',
  'loginHistory',
  'mfaSettings',
  'trustedDevices',
  'securitySettings',
  'privacySettings.consentRecords.ipAddress',
  'privacySettings.consentRecords.userAgent',
] as const;

/** The pipeline update that anonymises every account it matches. */
export function anonymizedAccountUpdate(now: Date): Record<string, unknown>[] {
  // Every expression in one $set stage reads the row as it was before it.
  const wasAnonymized = { $eq: ['$isAnonymized', true] };
  const firstTime = (value: unknown, current: unknown) => ({
    $cond: [wasAnonymized, current, value],
  });

  return [
    {
      $set: {
        email: { $concat: ['deleted-', { $toString: '$_id' }, `@${ANONYMIZED_EMAIL_DOMAIN}`] },
        firstName: ANONYMIZED_FIRST_NAME,
        lastName: ANONYMIZED_LAST_NAME,
        status: UserStatus.ANONYMIZED,
        isAnonymized: true,
        anonymizedAt: { $ifNull: ['$anonymizedAt', now] },
        deletedAt: { $ifNull: ['$deletedAt', now] },
        isEmailVerified: false,
        isPhoneVerified: false,
        permissions: { $literal: [] },
        lastTokenInvalidation: firstTime(now, '$lastTokenInvalidation'),
        tokenRevocationVersion: firstTime(
          { $add: [{ $ifNull: ['$tokenRevocationVersion', 0] }, 1] },
          '$tokenRevocationVersion',
        ),
        updatedAt: firstTime(now, '$updatedAt'),
        auditLog: {
          $let: {
            vars: {
              kept: {
                $map: {
                  input: { $ifNull: ['$auditLog', []] },
                  in: { action: '$$this.action', timestamp: '$$this.timestamp' },
                },
              },
            },
            in: firstTime(
              {
                $slice: [
                  {
                    $concatArrays: [
                      '$$kept',
                      [{ action: { $literal: 'USER_ANONYMIZED' }, timestamp: now }],
                    ],
                  },
                  -USER_AUDIT_LOG_MAX,
                ],
              },
              '$$kept',
            ),
          },
        },
      },
    },
    { $unset: [...ANONYMIZED_REMOVED_FIELDS] },
  ];
}
