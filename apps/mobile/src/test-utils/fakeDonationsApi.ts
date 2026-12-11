/**
 * A fake of the customer's donation routes behind `apiClient`, for tests that
 * run the real `donationsApi` (and the hooks and components above it) down to
 * the HTTP call.
 *
 * Answers what the backend answers (donations.controller): `GET
 * /donations/me/pending` -> `{ count, amount, currency, earliestDeadline,
 * autoGoalCategory }`, `POST /donations/me/choice` `{ category }` -> `{ count,
 * amount, currency, category }` and nothing waits any more, or 409
 * `DONATION_NOTHING_PENDING` when nothing waited. Each answer is in the
 * `{ data: { data } }` envelope the real `unwrapBackendResponse` reads. Any
 * other GET goes to `otherGet` (a test's own routes).
 *
 * Use from a `jest.mock` factory:
 *
 *   jest.mock('@/services/apiClient', () => ({
 *     ...jest.requireActual('@/services/apiClient'),
 *     apiClient: jest.requireActual('@/test-utils/fakeDonationsApi').fakeApiClient,
 *   }));
 */

import { AxiosError, type AxiosResponse } from 'axios';

import type { PendingDonations } from '@/features/donations/services/donationsApi';

interface FakeDonationsServer {
  /** What `GET /donations/me/pending` answers; null = the request never answers. */
  pending: PendingDonations | null;
  /** Every category the choice route received, in order. */
  readonly choices: string[];
  /** How many pending reads the server answered. */
  pendingReads: number;
  /** The next pending read fails with this status. */
  pendingFailure: number | undefined;
  /** The next choice fails: an HTTP refusal, or no reply at all. */
  choiceFailure: { status: number; code: string | undefined } | 'network' | undefined;
  /** Holds the next choice until released. */
  hold: Promise<void> | undefined;
  otherGet: ((url: string) => Promise<unknown>) | undefined;
}

const NONE_PENDING: PendingDonations = {
  count: 0,
  amount: 0,
  currency: 'TND',
  earliestDeadline: null,
  autoGoalCategory: 'TSHIRTS',
};

export const fakeDonationsServer: FakeDonationsServer = {
  pending: NONE_PENDING,
  choices: [],
  pendingReads: 0,
  pendingFailure: undefined,
  choiceFailure: undefined,
  hold: undefined,
  otherGet: undefined,
};

const envelope = (data: unknown) => ({ data: { status: 200, message: 'ok', data } });

/** Forget every request and failure; `pending` is what waits. Call in `beforeEach`. */
export function resetDonationsServer(pending: PendingDonations = NONE_PENDING): void {
  fakeDonationsServer.pending = pending;
  fakeDonationsServer.choices.length = 0;
  fakeDonationsServer.pendingReads = 0;
  fakeDonationsServer.pendingFailure = undefined;
  fakeDonationsServer.choiceFailure = undefined;
  fakeDonationsServer.hold = undefined;
  fakeDonationsServer.otherGet = undefined;
}

/** Holds the next choice (and its answer) until the returned function runs. */
export function holdNextChoice(): () => void {
  let release!: () => void;
  fakeDonationsServer.hold = new Promise<void>(resolve => {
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
  if (url.endsWith('/donations/me/pending')) {
    const failure = fakeDonationsServer.pendingFailure;
    if (failure !== undefined) {
      fakeDonationsServer.pendingFailure = undefined;
      throw refusal(failure, undefined);
    }
    if (fakeDonationsServer.pending === null) return new Promise(() => undefined);
    fakeDonationsServer.pendingReads += 1;
    return envelope(fakeDonationsServer.pending);
  }
  if (fakeDonationsServer.otherGet !== undefined) return fakeDonationsServer.otherGet(url);
  throw new Error(`fakeDonationsApi: no GET route for ${url}`);
}

async function post(url: string, body: unknown): Promise<unknown> {
  if (!url.endsWith('/donations/me/choice')) {
    throw new Error(`fakeDonationsApi: no POST route for ${url}`);
  }
  const { category } = body as { category: string };
  fakeDonationsServer.choices.push(category);

  const { hold } = fakeDonationsServer;
  if (hold !== undefined) {
    fakeDonationsServer.hold = undefined;
    await hold;
  }
  const failure = fakeDonationsServer.choiceFailure;
  if (failure !== undefined) {
    fakeDonationsServer.choiceFailure = undefined;
    if (failure === 'network') throw new AxiosError('Network Error', 'ERR_NETWORK');
    throw refusal(failure.status, failure.code);
  }

  const waiting = fakeDonationsServer.pending ?? NONE_PENDING;
  if (waiting.count === 0) throw refusal(409, 'DONATION_NOTHING_PENDING');
  fakeDonationsServer.pending = { ...waiting, count: 0, amount: 0, earliestDeadline: null };
  return envelope({
    count: waiting.count,
    amount: waiting.amount,
    currency: waiting.currency,
    category,
  });
}

/**
 * The `apiClient` with only the donation routes behind it.
 *
 * @public read through `jest.requireActual`, which knip cannot follow.
 */
export const fakeApiClient = { get, post, put: jest.fn(), delete: jest.fn() };
