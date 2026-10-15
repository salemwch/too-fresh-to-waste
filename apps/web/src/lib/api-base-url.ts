/**
 * The API base URL, in one place for the axios client (`api-client.ts`) and
 * the public forms that post with plain `fetch` (no auth, no interceptors).
 *
 * Two modes:
 * - Direct:  NEXT_PUBLIC_API_URL=https://api.toofreshtowaste.com/api/v1
 *            The browser calls the backend directly (cross-origin, CORS required).
 * - Proxy:   NEXT_PUBLIC_API_URL=/api/v1
 *            Relative paths; Vercel edge rewrites /api/* → backend.
 *            Same-origin to the browser — no CORS needed, cookies sent naturally.
 *
 * Unset, it is the local backend, for development. A trailing slash is
 * dropped: the fetch callers append `/path`, and "/api/v1/" would give them
 * "/api/v1//path" (axios joins either form cleanly).
 */
export const API_BASE_URL = (
  process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3000/api/v1'
).replace(/\/+$/, '');
