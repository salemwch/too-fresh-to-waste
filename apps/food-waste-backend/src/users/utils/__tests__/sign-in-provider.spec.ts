import { socialSignInProvider } from '../sign-in-provider';

describe('socialSignInProvider', () => {
  it.each<[string, { authProvider?: string | null }, string | null]>([
    ['a local account', { authProvider: 'local' }, null],
    ['a Google account', { authProvider: 'google' }, 'google'],
    ['a Facebook account', { authProvider: 'facebook' }, 'facebook'],
    ['an Apple account', { authProvider: 'apple' }, 'apple'],
    // The schema default: what a hydrated document already reads (forgot-password).
    ['an account stored before authProvider', {}, null],
    ['a null authProvider', { authProvider: null }, null],
    ['an empty authProvider', { authProvider: '' }, null],
  ])('%s', (_label, user, expected) => {
    expect(socialSignInProvider(user)).toBe(expected);
  });
});
