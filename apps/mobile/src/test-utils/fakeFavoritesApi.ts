/**
 * A fake of the favourites routes behind `apiClient`, for tests that run the
 * real `favoritesService` (and the hooks above it) down to the HTTP call.
 *
 * Answers what the backend answers (favorites.controller): `GET
 * /favorites/check/:type/:itemId` -> `{ isFavorite }`, `POST /favorites/toggle`
 * `{ type, itemId, ... }` -> `{ isFavorite, message }`, each in the
 * `{ data: { data } }` envelope `unwrapBackendResponse` reads. Any other GET is
 * handed to `otherGet` (a test's own routes, the consent read for one).
 *
 * Use from a `jest.mock` factory:
 *
 *   jest.mock('@/services/apiClient', () =>
 *     jest.requireActual('@/test-utils/fakeFavoritesApi').apiClientModule);
 */

import { AxiosError, type AxiosResponse } from 'axios';

interface ToggleBody {
  readonly type: string;
  readonly itemId: string;
}

/** A toggle the server received: the favourite type and item id it was sent. */
interface ToggleSent {
  readonly type: string;
  readonly itemId: string;
}

interface FakeFavoritesServer {
  /** `type:itemId` of every favourite the server holds. */
  readonly held: Set<string>;
  /** Every toggle received, in order. */
  readonly toggles: ToggleSent[];
  /** Every check read, as `type:itemId`. */
  readonly checks: string[];
  /** A test's own GET routes (anything not a favourites check). */
  otherGet: ((url: string) => Promise<unknown>) | undefined;
  failure: { status: number; code: string | undefined } | undefined;
  hold: Promise<void> | undefined;
}

export const fakeFavoritesServer: FakeFavoritesServer = {
  held: new Set(),
  toggles: [],
  checks: [],
  otherGet: undefined,
  failure: undefined,
  hold: undefined,
};

const envelope = (data: unknown) => ({ data: { status: 200, message: 'ok', data } });

/** Forget every favourite, request and pending failure. Call in `beforeEach`. */
export function resetFavoritesServer(held: readonly string[] = []): void {
  fakeFavoritesServer.held.clear();
  for (const key of held) fakeFavoritesServer.held.add(key);
  fakeFavoritesServer.toggles.length = 0;
  fakeFavoritesServer.checks.length = 0;
  fakeFavoritesServer.otherGet = undefined;
  fakeFavoritesServer.failure = undefined;
  fakeFavoritesServer.hold = undefined;
}

/** The next toggle answers this status, with the backend's error code when given. */
export function failNextToggle(status: number, code?: string): void {
  fakeFavoritesServer.failure = { status, code };
}

/** Holds the next toggle (and its answer) until the returned function runs. */
export function holdNextToggle(): () => void {
  let release!: () => void;
  fakeFavoritesServer.hold = new Promise<void>(resolve => {
    release = resolve;
  });
  return () => release();
}

function refusal(status: number, code: string | undefined): AxiosError {
  const data = code === undefined ? {} : { status, code, message: 'Refused', errorId: 'e-1' };
  const response = { data, status, statusText: '', headers: {}, config: {} } as AxiosResponse;
  return new AxiosError(
    `Request failed with status code ${status}`,
    status >= 500 ? 'ERR_BAD_RESPONSE' : 'ERR_BAD_REQUEST',
    undefined,
    null,
    response,
  );
}

async function get(url: string): Promise<unknown> {
  const check = /\/favorites\/check\/([^/]+)\/([^/]+)$/u.exec(url);
  if (check?.[1] !== undefined && check[2] !== undefined) {
    const key = `${check[1]}:${check[2]}`;
    fakeFavoritesServer.checks.push(key);
    return envelope({ isFavorite: fakeFavoritesServer.held.has(key) });
  }
  if (fakeFavoritesServer.otherGet !== undefined) return fakeFavoritesServer.otherGet(url);
  throw new Error(`fakeFavoritesApi: no GET route for ${url}`);
}

async function post(url: string, body: unknown): Promise<unknown> {
  if (!url.endsWith('/favorites/toggle')) {
    throw new Error(`fakeFavoritesApi: no POST route for ${url}`);
  }
  const { type, itemId } = body as ToggleBody;
  fakeFavoritesServer.toggles.push({ type, itemId });

  const { hold } = fakeFavoritesServer;
  if (hold !== undefined) {
    fakeFavoritesServer.hold = undefined;
    await hold;
  }
  const { failure } = fakeFavoritesServer;
  if (failure !== undefined) {
    fakeFavoritesServer.failure = undefined;
    throw refusal(failure.status, failure.code);
  }

  const key = `${type}:${itemId}`;
  const isFavorite = !fakeFavoritesServer.held.has(key);
  if (isFavorite) fakeFavoritesServer.held.add(key);
  else fakeFavoritesServer.held.delete(key);
  return envelope({ isFavorite, message: 'ok' });
}

/**
 * The `@/services/apiClient` module, with only the favourites routes behind it.
 *
 * @public read through `jest.requireActual`, which knip cannot follow.
 */
export const apiClientModule = {
  apiClient: { get, post, put: jest.fn(), delete: jest.fn() },
  unwrapBackendResponse: (response: { data: { data: unknown } }) => response.data.data,
};
