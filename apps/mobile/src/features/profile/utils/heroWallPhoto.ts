/**
 * Will the Heroes Wall actually show this person's photo?
 *
 * The answer decides which helper the photo switch carries, so it must agree
 * with what the website will render, not with what the app could display.
 * Two steps, each mirroring the code that runs there:
 *
 * 1. The backend picks the photo: the first of `profileImage`, then `avatar`,
 *    that is an https URL once trimmed (`photoUrlOf` in
 *    apps/food-waste-backend/src/loyalty/services/hero-wall.service.ts). A
 *    stale http `profileImage` does not hide a good `avatar` behind it.
 * 2. The web only renders a photo `next/image` may optimise: `images.
 *    remotePatterns` in apps/web/next.config.js, mirrored by
 *    `isOptimisablePhoto` in
 *    apps/web/src/app/[locale]/(marketing)/heroes/_components/hero-wall.ts.
 *    Any other URL shows the person's initial instead. Keep this in step with
 *    both of those files.
 *
 * Parsed with a regular expression rather than `new URL()`: React Native's
 * `URL` reads hosts and paths with its own loose patterns (it never throws and
 * never lower-cases the host), so it would not agree with the WHATWG parser the
 * web and the backend use. Anything this cannot read unambiguously - spaces,
 * backslashes, percent-escapes in the host, dot segments in the path - counts
 * as not shown, so the helper never promises a photo that will not appear.
 */

/** `https://[userinfo@]host[:port][/path][?query][#fragment]`, scheme case-insensitive. */
const HTTPS_URL = /^https:\/\/(?:[^/?#]*@)?([^/?#:@]+)(?::\d*)?(\/[^?#]*)?(?:[?#].*)?$/i;

/** `*` in a remote pattern is exactly one subdomain label, never several. */
const SUPABASE_HOST = /^[^.]+\.supabase\.co$/;
const SUPABASE_PUBLIC_PATH = '/storage/v1/object/public/';
const GOOGLE_PHOTO_HOST = /^[^.]+\.googleusercontent\.com$/;

/** A path segment the WHATWG parser would resolve away (`.`, `..`, or their escapes). */
const DOT_SEGMENT = /(^|\/)(?:\.|%2e){1,2}(?=\/|$)/i;

interface ParsedHttpsUrl {
  hostname: string;
  pathname: string;
}

const parseHttpsUrl = (value: string): ParsedHttpsUrl | null => {
  if (/[\s\\]/.test(value)) return null;
  const match = HTTPS_URL.exec(value);
  const host = match?.[1];
  if (host === undefined || host.includes('%')) return null;
  const pathname = match?.[2] ?? '/';
  if (DOT_SEGMENT.test(pathname)) return null;
  return { hostname: host.toLowerCase(), pathname };
};

/** Mirrors the web's `isOptimisablePhoto`: the hosts and path `next/image` accepts. */
export function isWallDisplayablePhoto(url: string): boolean {
  const parsed = parseHttpsUrl(url);
  if (parsed === null) return false;
  if (SUPABASE_HOST.test(parsed.hostname)) {
    return parsed.pathname.startsWith(SUPABASE_PUBLIC_PATH);
  }
  return GOOGLE_PHOTO_HOST.test(parsed.hostname);
}

/** An https scheme with something after it: what the backend's protocol check keeps. */
const HTTPS_SCHEME = /^https:\/\/[^/?#]/i;

/**
 * Mirrors the backend's `photoUrlOf`: the first candidate with an https scheme.
 * Selection is by scheme only, as there; whether the chosen URL is one the web
 * can render is `isWallDisplayablePhoto`'s question, so an odd first candidate
 * makes the answer "initial", never a fall-through to the second.
 */
const wallPhotoCandidate = (
  candidates: ReadonlyArray<string | null | undefined>,
): string | null => {
  for (const value of candidates) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (HTTPS_SCHEME.test(trimmed)) return trimmed;
  }
  return null;
};

/**
 * True when the wall would show this person's photo if the photo switch were
 * on; false means the wall shows their initial.
 */
export function canShowHeroWallPhoto(
  profileImage: string | null | undefined,
  avatar: string | null | undefined,
): boolean {
  const candidate = wallPhotoCandidate([profileImage, avatar]);
  return candidate !== null && isWallDisplayablePhoto(candidate);
}
