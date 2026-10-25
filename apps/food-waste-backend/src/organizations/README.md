# Organizations module

A merchant groups their establishments in one organization and invites location
managers to run one establishment each. An admin approves or changes the
organization's status. One organization per owner.

## Routes

Controller `organizations` (`organizations.controller.ts`), `JwtAuthGuard` on
the whole controller. Routes that must precede `:id` are declared first.

| Route                                        | Guard / role                   | Service                                             | Notes                                                                                                               |
| -------------------------------------------- | ------------------------------ | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `GET invitations/verify/:token`              | `@Public()`                    | `OrganizationsInvitationService.getByToken`         | 404 `INVITATION_NOT_FOUND`                                                                                          |
| `POST invitations/accept`                    | `@Public()`                    | `OrganizationsInvitationService.accept`             | creates the location manager account; 404 `INVITATION_NOT_FOUND`, 400 `INVITATION_NOT_VALID`, `INVITATION_EXPIRED`  |
| `GET organizations`                          | `ADMIN`                        | `OrganizationsService.findAll`                      | `page` (1), `limit` (10), `status`; envelope `meta`                                                                 |
| `GET my-organization`                        | `MERCHANT`, `LOCATION_MANAGER` | `OrganizationsService.findByOwnerId`                | looks up by the caller's user id; `data: null` when none                                                            |
| `POST organizations`                         | `MERCHANT`                     | `OrganizationsService.create`                       | `establishmentId` query required (400 `ESTABLISHMENT_REQUIRED`); 409 `ORGANIZATION_LIMIT_REACHED`; starts `PENDING` |
| `GET :id`                                    | `MERCHANT`, `ADMIN`            | `OrganizationsService.findById`                     | a merchant who is not the owner: 403 `ORGANIZATION_NOT_YOURS`; 404 `ORGANIZATION_NOT_FOUND`                         |
| `PATCH :id`                                  | `MERCHANT`                     | `OrganizationsService.update`                       | owner only (403 `ORGANIZATION_OWNER_ONLY`)                                                                          |
| `PATCH :id/status`                           | `ADMIN`                        | `OrganizationsService.updateStatus`                 | 400 `INVALID_STATUS` outside `OrganizationStatus`                                                                   |
| `POST :id/establishments/:establishmentId`   | `MERCHANT`                     | `OrganizationsService.addEstablishment`             | owner only; 409 `ORGANIZATION_ESTABLISHMENT_EXISTS`                                                                 |
| `DELETE :id/establishments/:establishmentId` | `MERCHANT`                     | `OrganizationsService.removeEstablishment`          | owner only; 404 `ORGANIZATION_ESTABLISHMENT_NOT_FOUND`, 400 `ORGANIZATION_LAST_ESTABLISHMENT`                       |
| `POST :id/invitations`                       | `MERCHANT`                     | `OrganizationsInvitationService.invite`             | owner only; see Rules for the refusals                                                                              |
| `GET :id/invitations`                        | `MERCHANT`                     | `OrganizationsInvitationService.findByOrganization` | owner only                                                                                                          |
| `DELETE invitations/:invitationId`           | `MERCHANT`                     | `OrganizationsInvitationService.revoke`             | owner only; 404 `INVITATION_NOT_FOUND`, 400 `INVITATION_NOT_PENDING`                                                |

## Data

| Collection (schema)      | Key fields and indexes                                                                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Organization`           | `name` (2-100), `ownerId` (unique index), `status` (default `PENDING`), `establishmentIds` (indexed), `isDeleted`                                                        |
| `OrganizationInvitation` | `token` (unique), `email`, `role`, `assignedEstablishmentId`, `status`, `invitedBy`, `expiresAt`, `acceptedAt`; indexes `(organizationId, status)` and `(email, status)` |

The invitation TTL index on `expiresAt` is **partial**: it removes only
`PENDING` and `EXPIRED` rows. `ACCEPTED` and `REVOKED` stay, as the record of
who was granted access (`schemas/organization-invitation.schema.ts`).

## Jobs and events

No cron, queue or event. The invitation email is sent fire-and-forget after the
invitation is saved; a failure is logged and the invitation stays.

## Rules

- **One organization per owner** (`OrganizationsService.create`): checked on
  read, and the unique `ownerId` index backs it.
- **Removing an establishment** (`removeEstablishment`): the last one cannot be
  removed. Location managers assigned to it are set to `suspended` in the same
  call; if that update fails it is logged and the removal still succeeds.
- **Inviting** (`OrganizationsInvitationService.invite`): the assigned
  establishment must belong to the organization (400
  `ORGANIZATION_ESTABLISHMENT_MISMATCH`, checked on the establishment's own
  `organizationId`); a pending invitation for the same email and organization
  gives 409 `INVITATION_ALREADY_PENDING`; an email that already has an account
  gives 409 `EMAIL_ALREADY_REGISTERED`. Older `ACCEPTED` / `EXPIRED` invitations
  for that email in the organization are deleted first. The role is always
  `LOCATION_MANAGER`; the token is 32 random bytes in hex; it lasts 7 days.
- **Accepting** (`accept`): a lapsed pending invitation is flipped to `EXPIRED`
  and refused. The password goes through `PasswordValidationService`
  (`validatePasswordStrength`) like register and reset, then is hashed with
  argon2. The account is created `ACTIVE` with `isEmailVerified: true`: the link
  from the inbox proves the address.

## Configuration

- `FRONTEND_URL`, then `WEB_FRONTEND_URL`, default `http://localhost:3001`: base
  of the link in the invitation email (`organizations-invitation.service.ts`,
  read from `process.env`).

## Tests

- `__tests__/invitation-accept-password.spec.ts`
- Related: `auth/DTO/__tests__/password-policy-dtos.spec.ts`
