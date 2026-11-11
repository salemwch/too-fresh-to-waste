/**
 * The social provider an account signs in with (`google`, `facebook`,
 * `apple`), or null for a local account. This is the one rule for "a social
 * account": forgot-password sends it "sign in with <provider>" instead of a
 * reset link, even when a password was linked later, and the two-step change
 * email therefore tells it to secure that provider, never to reset a
 * password. Both read it here so they cannot drift.
 *
 * A missing or empty `authProvider` (written before the field, or past the
 * schema) is local: the schema's default, which a hydrated document already
 * reads and a lean one does not. Read the same either way.
 */
export function socialSignInProvider(user: {
  readonly authProvider?: string | null;
}): string | null {
  const provider = user.authProvider;
  if (provider === undefined || provider === null || provider === '' || provider === 'local') {
    return null;
  }
  return provider;
}
