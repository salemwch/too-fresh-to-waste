/**
 * How an account signs in, as the settings pages read it to decide between the
 * password form and the "you sign in with Google" notice.
 */
import { SOCIAL_PROVIDER_NAMES, accountPasswordOf, socialProviderOf } from '../sign-in-provider';

it.each([
  ['google', 'google'],
  ['facebook', 'facebook'],
  ['apple', 'apple'],
])('%s is a social account', (authProvider, expected) => {
  expect(socialProviderOf(authProvider)).toBe(expected);
});

it.each([
  ['local', 'local'],
  // Read with .lean(): an account stored before the field existed has none.
  ['missing', undefined],
  ['null', null],
  ['empty', ''],
  // Never guessed from a near miss: an unknown value keeps the password form.
  ['upper case', 'Google'],
  ['unknown', 'github'],
])('%s is a password account', (_label, authProvider) => {
  expect(socialProviderOf(authProvider)).toBeNull();
});

it('names every provider by its brand, the same in every locale', () => {
  expect(SOCIAL_PROVIDER_NAMES).toEqual({ google: 'Google', facebook: 'Facebook', apple: 'Apple' });
});

describe('accountPasswordOf: the password step, read as the server reads the provider', () => {
  it.each([
    ['local', { authProvider: 'local' }, 'password'],
    // socialSignInProvider: missing or empty is local, but the password is not certain.
    ['missing', {}, 'reads-local'],
    ['null', { authProvider: null }, 'reads-local'],
    ['empty', { authProvider: '' }, 'reads-local'],
    ['google', { authProvider: 'google' }, 'social'],
    ['facebook', { authProvider: 'facebook' }, 'social'],
    ['apple', { authProvider: 'apple' }, 'social'],
    // Any other stored value is a provider to the server too.
    ['unknown', { authProvider: 'github' }, 'social'],
    ['a profile not read', undefined, 'unknown'],
  ] as const)('%s', (_label, profile, expected) => {
    expect(accountPasswordOf(profile)).toBe(expected);
  });
});
