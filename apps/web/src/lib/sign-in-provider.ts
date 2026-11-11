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

/**
 * What the web can tell about the account's password, for a step that asks
 * who it is again (signing devices out, deleting the account, two-step).
 *
 * The API asks for the password whenever the account has one, whatever its
 * provider, and the web cannot see that. It reads `authProvider` the way the
 * server's `socialSignInProvider` does:
 * - `'password'`: `local`, a password account.
 * - `'reads-local'`: missing or empty, local by the server's rule (an account
 *   stored before the field). Almost always a password, but not certainly, so
 *   the field shows and an empty answer may still be sent.
 * - `'social'`: any other value (Google, Facebook, Apple). No field at first;
 *   a CURRENT_PASSWORD_INCORRECT reply (a linked password) opens it.
 * - `'unknown'`: the profile is not read (loading, or it failed).
 */
export type AccountPassword = 'password' | 'reads-local' | 'social' | 'unknown';

export function accountPasswordOf(
  profile: { readonly authProvider?: string | null } | undefined,
): AccountPassword {
  if (profile === undefined) return 'unknown';
  const provider = profile.authProvider;
  if (provider === 'local') return 'password';
  if (provider === undefined || provider === null || provider === '') return 'reads-local';
  return 'social';
}
