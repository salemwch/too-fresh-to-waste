import { UserRole } from '../schemas/user.schema';

/**
 * The only roles a caller may choose for their own account when signing up
 * (`POST /auth/register`, `POST /users`): consumers, and merchants from the
 * web merchant signup.
 *
 * Every other role is granted by an authorised server-side workflow and never
 * taken from a request body: the admin bootstrap (`seeds/seed-admin.ts`),
 * admin user management, team invitations (admin, moderator), driver
 * onboarding (`POST /admin/drivers`) and organisation invitations (location
 * manager).
 *
 * This is an allowlist on purpose. The previous rule refused only `admin`, so
 * `moderator`, `driver` and `location_manager` could be self-assigned.
 */
export const PUBLIC_REGISTRATION_ROLES = [UserRole.CONSUMER, UserRole.MERCHANT] as const;

export type PublicRegistrationRole = (typeof PUBLIC_REGISTRATION_ROLES)[number];

/**
 * Whether self-service activation may complete for an account holding `role`.
 *
 * Email verification, asking for a new verification email and Google recovery
 * of an unverified account all turn a PENDING account ACTIVE at its holder's
 * request. Every authorised workflow that grants another role creates the
 * account already ACTIVE and verified (team invitations, driver onboarding,
 * organisation invitations, the admin bootstrap), so a pending account with a
 * privileged role can only have come from public sign-up before the allowlist
 * above existed. Its holder must not be able to activate it.
 */
export function isPublicRegistrationRole(role: unknown): role is PublicRegistrationRole {
  return (PUBLIC_REGISTRATION_ROLES as readonly unknown[]).includes(role);
}

/**
 * The role a public sign-up receives. The DTOs already reject anything outside
 * {@link PUBLIC_REGISTRATION_ROLES}; this is the server-side assignment that
 * does not depend on them, so a validation gap can never widen it.
 */
export function resolvePublicRegistrationRole(requested: unknown): PublicRegistrationRole {
  return requested === UserRole.MERCHANT ? UserRole.MERCHANT : UserRole.CONSUMER;
}
