/**
 * @jest-environment node
 *
 * Which photos the image optimiser may serve (checked against the real
 * next.config.js, which only loads under node) and the initial shown in place
 * of a photo: the Heroes Wall and the public store page both rely on them.
 */
import { initialOf, isOptimisablePhoto } from '../photo';
import { IMAGE_REMOTE_PATTERNS } from '../../../image-remote-patterns';

describe('isOptimisablePhoto and next.config.js', () => {
  it('reads the very patterns next.config.js hands the image optimiser', async () => {
    const loaded = (await import('../../../next.config.js')) as { default?: unknown };
    const config = (loaded.default ?? loaded) as
      | { images?: { remotePatterns?: unknown } }
      | ((phase: string, ctx: object) => Promise<{ images?: { remotePatterns?: unknown } }>);
    const resolved =
      typeof config === 'function' ? await config('phase-production-build', {}) : config;
    expect(resolved.images?.remotePatterns).toEqual(IMAGE_REMOTE_PATTERNS);
  });

  it.each(IMAGE_REMOTE_PATTERNS.map(p => [p.hostname, p]))(
    'accepts a photo under %s, and refuses it over http or one subdomain too deep',
    (_host, pattern) => {
      const host = pattern.hostname.replace(/^\*\./, 'abcd.');
      const path = (pattern.pathname ?? '/a').replace(/\/\*\*$/, '/photo.jpg');
      expect(isOptimisablePhoto(`https://${host}${path}`)).toBe(true);
      expect(isOptimisablePhoto(`http://${host}${path}`)).toBe(false);
      expect(isOptimisablePhoto(`https://x.${host}${path}`)).toBe(false);
    },
  );
});

describe('isOptimisablePhoto', () => {
  it.each([
    'https://abcd.supabase.co/storage/v1/object/public/avatars/u.jpg',
    'https://lh3.googleusercontent.com/a/ACg8ocK=s96-c',
  ])('accepts what next.config.js lets the optimiser fetch: %s', url => {
    expect(isOptimisablePhoto(url)).toBe(true);
  });

  it.each([
    ['no photo', null],
    ['an empty string', ''],
    ['not a URL', 'avatar.jpg'],
    ['plain http', 'http://abcd.supabase.co/storage/v1/object/public/avatars/u.jpg'],
    ['a private Supabase path', 'https://abcd.supabase.co/storage/v1/object/sign/avatars/u.jpg'],
    ['two subdomain labels', 'https://a.b.supabase.co/storage/v1/object/public/avatars/u.jpg'],
    ['a look-alike host', 'https://abcd.supabase.co.evil.example/storage/v1/object/public/u.jpg'],
    ['a host that only ends the same', 'https://evilsupabase.co/storage/v1/object/public/u.jpg'],
    ['any other host', 'https://platform-lookaside.fbsbx.com/platform/profilepic/'],
  ])('refuses %s, so the card shows the initial rather than a broken image', (_, url) => {
    expect(isOptimisablePhoto(url)).toBe(false);
  });
});

describe('initialOf', () => {
  it.each([
    ['Yassine B.', 'Y'],
    ['  salma K.', 'S'],
    ['مريم ع.', 'م'],
    ['😀 Sami', '😀'],
    ['', ''],
  ])('%j -> %j, a whole character even outside the BMP', (name, initial) => {
    expect(initialOf(name, 'en')).toBe(initial);
  });

  it('upper-cases by the page locale', () => {
    expect(initialOf('ilhem', 'tr')).toBe('İ');
    expect(initialOf('ilhem', 'fr')).toBe('I');
  });
});
