import { currentPageLocale } from './page-locale';

/**
 * A public form that calls the API with plain `fetch` (no session, so not
 * through `apiClient`): the careers application and the enterprise inquiry.
 * Axios hands a refusal over as `error.response = { status, data }`; a plain
 * fetch hands over a `Response`. This turns the one into the other, so
 * `useFailureCopy` / `useServerFailure` and `responseStatus` read a refusal
 * from either transport the same way: the server's reason, its reference,
 * its status.
 */

/** The API refused the request: shaped like an Axios error's `response`. */
export class ApiRefusal extends Error {
  readonly response: { readonly status: number; readonly data: unknown };

  constructor(status: number, data: unknown) {
    super(`API refused the request (${status})`);
    this.name = 'ApiRefusal';
    this.response = { status, data };
  }
}

/** The body of a refusal, or undefined when it is not JSON (a proxy's error page). */
export async function readRefusalBody(res: Response): Promise<unknown> {
  try {
    const body: unknown = await res.json();
    return body;
  } catch {
    return undefined;
  }
}

/**
 * The headers of a plain JSON request to the API. `Accept-Language` is the
 * page's language, as `apiClient` sends it, so the reason comes back in the
 * language the reader chose rather than the browser's.
 */
export function plainJsonHeaders(): Record<string, string> {
  return { 'Content-Type': 'application/json', 'Accept-Language': currentPageLocale() };
}
