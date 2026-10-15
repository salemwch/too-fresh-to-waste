/**
 * The photo helper must predict what the website shows, not what the app can
 * display. The cases on the web side are the ones `isOptimisablePhoto` in
 * apps/web/src/app/[locale]/(marketing)/heroes/_components/hero-wall.ts
 * accepts and rejects; the candidate cases are `photoUrlOf` in the backend's
 * hero-wall.service.ts.
 */

import { canShowHeroWallPhoto, isWallDisplayablePhoto } from '../heroWallPhoto';

const SUPABASE = 'https://abcd1234.supabase.co/storage/v1/object/public/avatars/u1.jpg';
const GOOGLE = 'https://lh3.googleusercontent.com/a/ACg8ocK=s96-c';

describe('isWallDisplayablePhoto', () => {
  it.each([
    ['a public Supabase storage object', SUPABASE],
    ['a Google account photo', GOOGLE],
    ['a Google photo on another single-label subdomain', 'https://lh5.googleusercontent.com/x'],
    [
      'an upper-case scheme and host (the parser lower-cases both)',
      'HTTPS://ABCD.SUPABASE.CO/storage/v1/object/public/a.jpg',
    ],
    ['a query string after the path', `${SUPABASE}?width=200`],
    [
      'an explicit port, which the web pattern does not restrict',
      'https://abcd.supabase.co:443/storage/v1/object/public/a.jpg',
    ],
  ])('shows %s', (_case, url) => {
    expect(isWallDisplayablePhoto(url)).toBe(true);
  });

  it.each([
    ['http, not https', 'http://abcd.supabase.co/storage/v1/object/public/a.jpg'],
    [
      'a Supabase object that is not public',
      'https://abcd.supabase.co/storage/v1/object/sign/a.jpg',
    ],
    ['a Supabase host with no path', 'https://abcd.supabase.co'],
    ['two subdomain labels on Supabase', 'https://a.b.supabase.co/storage/v1/object/public/a.jpg'],
    ['the bare Supabase domain', 'https://supabase.co/storage/v1/object/public/a.jpg'],
    ['a look-alike host', 'https://abcd.supabase.co.evil.com/storage/v1/object/public/a.jpg'],
    ['two subdomain labels on Google', 'https://a.lh3.googleusercontent.com/x'],
    ['some other CDN', 'https://cdn.example.com/u1.jpg'],
    ['our own API, which serves no uploads', 'https://api.toofreshtowaste.com/uploads/u1.jpg'],
    [
      'a dot segment that escapes the public prefix',
      'https://abcd.supabase.co/storage/v1/object/public/../sign/a.jpg',
    ],
    [
      'an encoded dot segment',
      'https://abcd.supabase.co/storage/v1/object/public/%2e%2e/sign/a.jpg',
    ],
    [
      'a backslash, which the web parser reads as a slash',
      'https://abcd.supabase.co\\storage/v1/object/public/a.jpg',
    ],
    ['whitespace inside', 'https://abcd.supabase.co/storage/v1/object/public/a b.jpg'],
    ['an escaped dot in the host', 'https://abcd%2esupabase.co/storage/v1/object/public/a.jpg'],
    [
      'userinfo hiding the real host',
      `https://abcd.supabase.co@cdn.example.com/storage/v1/object/public/a.jpg`,
    ],
    ['a data URI', 'data:image/png;base64,AAAA'],
    ['an empty string', ''],
  ])('does not show %s', (_case, url) => {
    expect(isWallDisplayablePhoto(url)).toBe(false);
  });
});

describe('canShowHeroWallPhoto', () => {
  it.each([
    ['no photo at all', null, null, false],
    ['undefined fields (an account from before the fields existed)', undefined, undefined, false],
    ['blank strings', '   ', '', false],
    ['a displayable profile image', SUPABASE, null, true],
    ['a profile image with surrounding spaces (the backend trims)', `  ${SUPABASE}  `, null, true],
    ['only a displayable legacy avatar', null, GOOGLE, true],
    // A stale http profileImage does not hide a good avatar: the backend skips it.
    [
      'an http profile image in front of a displayable avatar',
      'http://old.example/p.jpg',
      SUPABASE,
      true,
    ],
    // The backend picks the first https URL whether or not the web can render it,
    // so a good avatar behind it never reaches the wall.
    [
      'an https profile image on another host in front of a displayable avatar',
      'https://cdn.example.com/p.jpg',
      SUPABASE,
      false,
    ],
    ['a non-displayable photo and nothing else', 'https://cdn.example.com/p.jpg', null, false],
  ])('%s -> %s', (_case, profileImage, avatar, expected) => {
    expect(canShowHeroWallPhoto(profileImage, avatar)).toBe(expected);
  });
});
