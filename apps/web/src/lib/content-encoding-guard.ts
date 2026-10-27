/**
 * Whether a request says its body is Brotli-compressed (`Content-Encoding: br`,
 * alone or in a list such as `gzip, br`, in any letter case).
 *
 * CVE-2026-111497 (Node2Shell / HTTP2Shell): the Brotli decoder Node.js bundles
 * writes out of bounds on a crafted stream, and the fixed runtimes are 22.23.4,
 * 24.22.1 and 26.12.1. Vercel picks the patch of our `24.x` runtime, so this
 * refuses such bodies at the edge, before any Node function could decode one.
 * No browser sends a Brotli request body, and nothing here accepts one.
 * https://nodejs.org/en/blog/vulnerability/october-2026-security-releases
 */
export function sendsBrotliBody(headers: Headers): boolean {
  const encoding = headers.get('content-encoding');
  if (encoding === null) return false;
  return encoding.split(',').some(token => token.trim().toLowerCase() === 'br');
}
