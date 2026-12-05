# Users module

The account record and everything that is about the person rather than the
login: profile, phone verification, location and preferences, password change,
privacy consent, data export, and the closing, restoring and anonymising of an
account. Login, tokens and password reset are in `auth/`; this module is what
`auth/` and most other modules read accounts through (`UsersService`,
`MongooseModule` with the `User` model are exported).

**A user row is never removed** (owner decision 2026-10-22,
[`.claude/work/account-closure-anonymisation.md`](../../../../.claude/work/account-closure-anonymisation.md)):
orders, payments, refunds, reviews and payouts point at it by id. Closing keeps
the data for 30 days, erasing anonymises it.

## Routes

`UsersController`, prefix `users`, `JwtAuthGuard` on the controller
(`user.controller.ts`). Handlers wrap failures with `toHttpException`.

| Route                                         | Guard / role | Service method                           | Notes                                                                                                                                                                                      |
| --------------------------------------------- | ------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST users`                                  | `@Public()`  | `create`                                 | multipart, optional profile image; role forced through `resolvePublicRegistrationRole`; 409 `EMAIL_ALREADY_REGISTERED`, `PHONE_ALREADY_REGISTERED`, 400 `PASSWORD_POLICY`, `INVALID_PHONE` |
| `GET users`                                   | `ADMIN`      | `findAll`                                | paged                                                                                                                                                                                      |
| `GET users/profile`                           | signed in    | `findOne`                                | the caller                                                                                                                                                                                 |
| `GET users/:id`                               | `ADMIN`      | `findOne`                                | 404 `USER_NOT_FOUND`                                                                                                                                                                       |
| `PATCH users/profile`                         | signed in    | `update`                                 |                                                                                                                                                                                            |
| `PATCH users/me/password`                     | signed in    | `updatePassword`                         | 400 `PASSWORD_OAUTH_ACCOUNT`, `CURRENT_PASSWORD_INCORRECT`; then bumps the token revocation version so refresh tokens die                                                                  |
| `PATCH users/profile/image`                   | signed in    | `update`                                 | uploads to Supabase storage first                                                                                                                                                          |
| `PATCH users/location`                        | signed in    | `updateUserLocation`                     |                                                                                                                                                                                            |
| `GET` / `PATCH users/me/location-preferences` | signed in    | `findOne` / `updateLocationPreferences`  |                                                                                                                                                                                            |
| `POST users/phone/verify-request`             | signed in    | `sendPhoneVerificationCode`              | 503 `PHONE_VERIFICATION_UNAVAILABLE`, 400 `VERIFICATION_SEND_FAILED`                                                                                                                       |
| `POST users/phone/verify`                     | signed in    | `verifyPhoneCode`                        | 400 `VERIFICATION_CODE_EXPIRED`, `VERIFICATION_CODE_MISSING`, `PHONE_MISMATCH`, `VERIFICATION_ATTEMPTS_EXCEEDED`                                                                           |
| `POST users/phone/resend-code`                | signed in    | `resendPhoneVerificationCode`            | wraps the send                                                                                                                                                                             |
| `PATCH users/:id`                             | `ADMIN`      | `update`                                 | takes no `status` (400): a status goes through `PATCH users/:id/status`                                                                                                                    |
| `PATCH users/:id/status`                      | `ADMIN`      | `UserManagementService.updateUserStatus` | admin module `UserStatusController`; same change as `PATCH admin/users/:userId/status` (audit, events ending sessions, 400 `USER_STATUS_USE_DELETE` / `USER_ACCOUNT_CLOSED`)               |
| `PATCH users/:id/restore`                     | `ADMIN`      | `restore`                                | 400 `USER_ANONYMIZED`, `USER_NOT_DELETED`, `USER_RESTORE_WINDOW_ENDED`; 409 `EMAIL_ALREADY_REGISTERED`                                                                                     |
| `DELETE users/:id`                            | `ADMIN`      | `softDelete`                             | `reason` query, default "Admin deletion"                                                                                                                                                   |

`PrivacyController`, prefix `privacy`, `JwtAuthGuard`
(`controllers/privacy.controller.ts`), service `PrivacyComplianceService`:

| Route                                   | Role                 | Service method                                           |
| --------------------------------------- | -------------------- | -------------------------------------------------------- |
| `POST privacy/consent/tunisia`          | signed in            | `recordTunisianConsent`                                  |
| `GET privacy/compliance/tunisia`        | signed in            | `validateTunisianCompliance`                             |
| `POST privacy/consent/international`    | signed in            | `recordInternationalConsent`                             |
| `PATCH privacy/settings`                | signed in            | `recordTunisianConsent` and `recordInternationalConsent` |
| `POST privacy/consent/withdraw`         | signed in            | `withdrawConsent`                                        |
| `POST privacy/data/export`              | signed in            | `exportUserData`                                         |
| `DELETE privacy/data/delete`            | signed in            | `processDataDeletion`                                    |
| `GET privacy/admin/compliance/overview` | `ADMIN`, `MODERATOR` | `getSystemComplianceOverview`                            |

## Data

`User` (`schemas/user.schema.ts`, timestamps). Indexes worth knowing:

- `email` unique, **partial on `deletedAt: null`**: a closed account's address
  can be registered again (restore then answers 409 if it was).
- `googleId` unique sparse; `phoneNumber` and `(phoneNumber, isPhoneVerified)`
  sparse; `organizationId` sparse.
- `(status, role)`, `(role, status, createdAt)`, `(isEmailVerified, createdAt)`
  for admin lists.
- Closure and erasure: `deletedAt`, `(status, deletedAt)`,
  `(isAnonymized, anonymizedAt)`, all sparse.
- Lockout: `accountLockedUntil`, `(failedLoginAttempts, status)`.

The data export also reads `Notification`. Issue reports come through
`OrderIssuesModule`.

## Jobs and events

| Job                              | Schedule                                                                                                   | Lock (`CronLockName`)          | Does                                                                                                                                                            |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ClosedAccountAnonymizationTask` | `0 30 5 * * *` (daily, no slot in `cron-schedule.constant.ts`: the slot rule is for hourly or faster jobs) | `CLOSED_ACCOUNT_ANONYMIZATION` | `UsersService.anonymizeClosedAccounts`: anonymise accounts closed over 30 days ago, then publish `admin.user.deleted` for any anonymised account never notified |

Emitted through `EventBusService` by `UsersService`: `admin.user.deleted` (on
close and on erasure, so listeners end sessions, cancel open orders, clear
device tokens and erase issue reports) and `admin.user.restored`. Consumed by
`listeners/`: `user.registered`, `user.email.verified`, `user.phone.verified`,
`user.status.changed`, `user.data_deletion.requested`,
`user.data_deletion.completed`, `user.account.restored`, `user.profile.updated`
(lifecycle); `user.privacy_consent.updated` (privacy); `user.password.changed`,
`user.account.locked`, `user.account.unlocked`, `user.mfa.enabled`,
`user.mfa.disabled` (security).

## Rules

- **Roles at sign-up** (`constants/public-registration-roles.constant.ts`): an
  allowlist, `consumer` and `merchant` only. Every other role is granted by a
  server-side workflow. A pending account with another role cannot self-activate
  (`isPublicRegistrationRole`).
- **Closing** (`UsersService.softDelete`): one atomic update (status `DELETED`,
  `deletedAt`, token version bumped, audit entry) then `admin.user.deleted`. An
  already closed account is left as is; an unknown id is 404 `USER_NOT_FOUND`.
- **Restore window** (`ACCOUNT_RESTORE_WINDOW_MS`, 30 days,
  `utils/account-anonymization.util.ts`): `restore` refuses once it has passed
  even if the daily task has not run.
- **Anonymisation** (`utils/account-anonymization.util.ts`): one atomic pipeline
  update, idempotent; the email becomes `deleted-<id>@deleted.invalid`,
  identifying fields are unset, the audit log keeps only action and time. The
  task's write re-checks the state, so an account restored between the read and
  the write is left alone.
- **Privacy deletion** (`PrivacyComplianceService.processDataDeletion`):
  `soft_delete` closes the account; `anonymization` and `complete_deletion`
  anonymise at once. The record itself is never removed.
- **Phone verification** (`UsersService`): the code is hashed and compared in
  constant time, at most 5 attempts (`MAX_VERIFICATION_ATTEMPTS`), audit entries
  on the outcomes.
- **Password change**: refused (400 `PASSWORD_OAUTH_ACCOUNT`) for an account
  with no stored password; strength comes from `PasswordPolicyService`
  (`auth/services/password-policy.service.ts`).

## Configuration

- `PRIVACY_ENCRYPTION_KEY` (`PrivacyComplianceService`, via `ConfigService`)

## Tests

- `__tests__/account-erasure.integration.spec.ts`,
  `__tests__/role-assignment.integration.spec.ts` (real MongoDB),
  `__tests__/no-plaintext-refresh-tokens.spec.ts`
- `test/user.spec.ts`, `test/user-create.spec.ts`,
  `test/user-update-password.spec.ts`, `test/password-suggestion.spec.ts`
- Related: `archive/__tests__/archive-keeps-users.integration.spec.ts`,
  `order-issues/__tests__/order-issues-privacy.integration.spec.ts`,
  `auth/__tests__/access-token-revocation.integration.spec.ts`
