/**
 * The API base URL for code that runs on the server (route handlers, server
 * components), in one place.
 *
 * In proxy mode `NEXT_PUBLIC_API_URL` is the relative "/api/v1" the browser
 * calls through the Vercel rewrite, which means nothing to a server-side
 * `fetch`. So, in order:
 * - `BACKEND_INTERNAL_URL`, when it is an absolute http(s) URL (a private
 *   address for the API);
 * - `NEXT_PUBLIC_API_URL`, when it is absolute (direct mode, local dev);
 * - the http origin of `NEXT_PUBLIC_WS_URL` + "/api/v1": in proxy mode it is
 *   the API's real host, given as http(s) or ws(s) (converted as next.config.js
 *   `getBackendUrl` does for the CSP);
 * - the local backend.
 *
 * A variable set to an empty or blank value counts as unset. A trailing slash
 * is dropped, as in `API_BASE_URL`, so callers append "/path". Server-only:
 * the values are read from the server's environment at start-up, not the
 * copies next.config.js inlines into the build (the same on Vercel).
 */
const LOCAL_ORIGIN = 'http://localhost:3000';

type Env = Readonly<Record<string, string | undefined>>;

const valueOf = (env: Env, key: string): string | undefined => env[key]?.trim() || undefined;

const isAbsoluteHttp = (value: string | undefined): value is string =>
  value !== undefined && /^https?:\/\//i.test(value);

/** `wss://api.tn/socket` -> `https://api.tn`: the API is served from the same host. */
function httpOriginOf(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'wss:') return `https://${parsed.host}`;
    if (parsed.protocol === 'ws:') return `http://${parsed.host}`;
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.origin;
  } catch {
    // Not a URL: fall through to the local backend.
  }
  return LOCAL_ORIGIN;
}

export function serverApiBaseUrl(env: Env): string {
  const absolute = [valueOf(env, 'BACKEND_INTERNAL_URL'), valueOf(env, 'NEXT_PUBLIC_API_URL')].find(
    isAbsoluteHttp,
  );
  const url =
    absolute ?? `${httpOriginOf(valueOf(env, 'NEXT_PUBLIC_WS_URL') ?? LOCAL_ORIGIN)}/api/v1`;
  return url.replace(/\/+$/, '');
}

export const SERVER_API_BASE_URL = serverApiBaseUrl(process.env);
