import { IMAGE_REMOTE_PATTERNS } from '../../image-remote-patterns';

/*
 * A person's or a store's photo, or the initial shown in its place: the
 * decisions shared by the Heroes Wall and the public store page
 * (`components/photo/PhotoOrInitial.tsx`).
 */

/** `*.` is exactly one label, `**.` any number, anything else an exact host. */
function hostMatches(pattern: string, host: string): boolean {
  if (pattern.startsWith('**.')) return host.endsWith(pattern.slice(2));
  if (pattern.startsWith('*.')) {
    const suffix = pattern.slice(1);
    return (
      host.endsWith(suffix) &&
      !host.slice(0, -suffix.length).includes('.') &&
      host.length > suffix.length
    );
  }
  return host === pattern;
}

/** No pathname means any path; a trailing `/**` means anything under it. */
function pathMatches(pattern: string | undefined, path: string): boolean {
  if (pattern === undefined) return true;
  if (pattern.endsWith('/**')) return path.startsWith(pattern.slice(0, -2));
  return path === pattern;
}

/**
 * Whether `next/image` may optimise this URL: the same `IMAGE_REMOTE_PATTERNS`
 * that `next.config.js` hands to `images.remotePatterns`, so the two cannot
 * disagree. A URL outside it would make the optimiser answer 400, so the
 * initial is shown instead of a broken image.
 */
export function isOptimisablePhoto(url: string | null): url is string {
  if (!url) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return IMAGE_REMOTE_PATTERNS.some(
    pattern =>
      parsed.protocol === `${pattern.protocol}:` &&
      hostMatches(pattern.hostname, parsed.hostname) &&
      pathMatches(pattern.pathname, parsed.pathname),
  );
}

/** The first letter of the name, whole even when it is not a single UTF-16 unit. */
export function initialOf(displayName: string, locale: string): string {
  const first = Array.from(displayName.trim())[0] ?? '';
  return first.toLocaleUpperCase(locale);
}
