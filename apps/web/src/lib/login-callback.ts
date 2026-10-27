/**
 * Where to send a user after sign-in, from the login page's `callbackUrl`
 * query value: the path on this site, or null when the value is absent,
 * unparseable or points anywhere else.
 *
 * Resolved against the page's own origin instead of pattern-matched. The
 * browser turns `/\evil.com` and `/<tab>/evil.com` into `//evil.com`, which a
 * leading-slash check lets through; `new URL` applies the same rules the
 * navigation will, so what it calls same-origin is where the user lands.
 */
export function safeCallbackPath(raw: string | null, origin: string): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw, origin);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}
