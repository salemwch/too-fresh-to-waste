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
 * The role a public sign-up receives. The DTOs already reject anything outside
 * {@link PUBLIC_REGISTRATION_ROLES}; this is the server-side assignment that
 * does not depend on them, so a validation gap can never widen it.
 */
export function resolvePublicRegistrationRole(requested: unknown): PublicRegistrationRole {
  return requested === UserRole.MERCHANT ? UserRole.MERCHANT : UserRole.CONSUMER;
}
