/**
 * How an account signs in, read from the profile's `authProvider`.
 *
 * `GET /users/profile` reads with `.lean()`, so Mongoose's `default: 'local'`
 * is not applied: an account stored before the field existed comes back with
 * no `authProvider` at all. Those accounts all predate social sign-in and sign
 * in with a password, so a missing value is `local`, never "some provider".
 */
export type SocialProvider = 'google' | 'facebook' | 'apple';

const SOCIAL_PROVIDERS: readonly SocialProvider[] = ['google', 'facebook', 'apple'];

/** Brand names, shown as written in every locale. */
export const SOCIAL_PROVIDER_NAMES: Readonly<Record<SocialProvider, string>> = {
  google: 'Google',
  facebook: 'Facebook',
  apple: 'Apple',
};

/** The social provider the account signs in with, or `null` for a password account. */
export function socialProviderOf(authProvider: string | null | undefined): SocialProvider | null {
  return SOCIAL_PROVIDERS.find(provider => provider === authProvider) ?? null;
}
