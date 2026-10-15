/**
 * The external hosts `next/image` may optimise, in one place.
 *
 * `next.config.js` hands this list to `images.remotePatterns`, and the Heroes
 * Wall reads it to decide whether a person's photo can be shown at all
 * (`isOptimisablePhoto`). A URL outside it makes the optimiser answer 400, so
 * the page shows the person's initial instead of a broken image. Keeping the
 * list here means the two can never disagree.
 *
 * Pattern rules, as Next applies them: `*` in a hostname is exactly one label,
 * `**` any number; a pathname ending in `/**` matches everything under it.
 *
 * @type {ReadonlyArray<{ protocol: 'https'; hostname: string; pathname?: string }>}
 */
const IMAGE_REMOTE_PATTERNS = Object.freeze([
  // Supabase storage (user-uploaded avatars). The API serves no /uploads route.
  {
    protocol: 'https',
    hostname: '*.supabase.co',
    pathname: '/storage/v1/object/public/**',
  },
  // Google sign-in stores the account's Google photo as `profileImage`
  // (lh3.googleusercontent.com). Already allowed by the CSP img-src.
  {
    protocol: 'https',
    hostname: '*.googleusercontent.com',
  },
]);

module.exports = { IMAGE_REMOTE_PATTERNS };
