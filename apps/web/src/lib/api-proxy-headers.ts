/**
 * Header names shared with the API's ClientIpMiddleware
 * (apps/food-waste-backend/src/common/middleware/client-ip.middleware.ts).
 */
export const CLIENT_IP_HEADER = 'x-tftw-client-ip';
export const PROXY_AUTH_HEADER = 'x-tftw-proxy-auth';

/**
 * The request headers for a call the Vercel rewrite forwards to the API.
 *
 * Through the rewrite, the API sees Vercel's address for every visitor, so
 * every IP-keyed rate limit would be shared by all of them. This passes on the
 * address Vercel observed, with the shared secret that lets the API trust it.
 * On Vercel, `x-real-ip` and `x-forwarded-for` are set by Vercel itself and
 * cannot be chosen by the client (vercel.com/docs/headers/request-headers).
 *
 * Whatever a client sent under these two names is always dropped first, so
 * nothing passes through unchanged. Without a secret (local development, or
 * not configured yet) nothing is added and the API keeps its own resolution.
 */
export function apiProxyRequestHeaders(incoming: Headers, secret: string | undefined): Headers {
  const headers = new Headers(incoming);
  headers.delete(CLIENT_IP_HEADER);
  headers.delete(PROXY_AUTH_HEADER);
  if (!secret) return headers;

  const address =
    incoming.get('x-real-ip')?.trim() || incoming.get('x-forwarded-for')?.split(',')[0]?.trim();
  if (!address) return headers;

  headers.set(CLIENT_IP_HEADER, address);
  headers.set(PROXY_AUTH_HEADER, secret);
  return headers;
}
