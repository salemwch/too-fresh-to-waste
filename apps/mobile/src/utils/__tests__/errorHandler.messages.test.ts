/**
 * What ErrorHandler shows the user, in each language. Its titles and messages
 * used to be English literals, so a French or Arabic user offline read
 * "Please check your internet connection and try again." in the red banner
 * (seen on a device, 2026-10-23). This drives the real handle() path for every
 * ErrorType in en / fr / ar and asserts the copy that reaches the banner or
 * the toast, never the technical message.
 *
 * The API failures go through the real apiClient interceptors (an axios
 * adapter stands in for the network), so each case gets exactly what a screen
 * gets: categorizeError's plain object for no reply or a 5xx, the raw
 * AxiosError for a 4xx. Each is then handled twice - as apiClient rejected it,
 * and wrapped by toServiceError the way every feature service rejects - and
 * both must land on the same copy in every language. A service used to copy
 * the message into a bare Error; once that message was translated, a timeout
 * was the banner in English and an "Error" toast in French.
 */
import { AxiosError, CanceledError } from 'axios';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';
import { apiClient } from '@/services/apiClient';

import { ErrorHandler, ErrorType, NETWORK_BANNER_KEY } from '../errorHandler';
import { networkErrorBus } from '../networkErrorBus';
import { toServiceError } from '../serviceError';

import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';

const mockShowErrorToast = jest.fn();
jest.mock('../toast', () => ({
  showErrorToast: (...args: unknown[]) => mockShowErrorToast(...args),
}));
jest.mock('../logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  NetworkLogger: { logRequest: jest.fn(), logResponse: jest.fn(), logError: jest.fn() },
}));
jest.mock('@/services/SecureStorage', () => ({
  SecureStorage: {
    getAccessToken: jest.fn().mockResolvedValue('token'),
    clearAll: jest.fn().mockResolvedValue(undefined),
  },
}));
// A 401 asks for a refresh; one that did not reject the token keeps the
// session, and apiClient rejects the original 401.
jest.mock('@/services/authRefresh', () => ({
  getInFlightRefresh: () => null,
  refreshTokenSafe: jest
    .fn()
    .mockResolvedValue({ success: false, isTokenRejected: false, isNetworkError: false }),
}));
jest.mock('@/store/storeAccessor', () => ({ getAppDispatch: () => jest.fn() }));

const LOCALES = { en, fr, ar } as const;
type Messages = typeof en;
const TECHNICAL = 'Request failed with status code 503 at /api/v1/offers';

type Copy = { title: string; message: string };
type ByType = Messages['errors']['byType'];
type Surface = 'banner' | 'toast' | 'none';

/** How each type reaches the user. AUTH and NOT_FOUND are left to their flows. */
const SURFACE: ReadonlyArray<[ErrorType, keyof ByType, Surface]> = [
  [ErrorType.NETWORK, 'network', 'banner'],
  [ErrorType.AUTHENTICATION, 'authentication', 'none'],
  [ErrorType.VALIDATION, 'validation', 'toast'],
  [ErrorType.PERMISSION, 'permission', 'toast'],
  [ErrorType.NOT_FOUND, 'notFound', 'none'],
  [ErrorType.SERVER_ERROR, 'serverError', 'toast'],
  [ErrorType.CLIENT_ERROR, 'clientError', 'toast'],
  [ErrorType.UNKNOWN, 'unknown', 'toast'],
];

/** A request the server never answered, as axios reports it. */
const noReply =
  (code: string): AxiosAdapter =>
  (config: InternalAxiosRequestConfig) =>
    Promise.reject(new AxiosError(`${code} while calling ${config.url ?? ''}`, code, config));

/** A reply with a status, as axios's settle() turns a 4xx/5xx into an error. */
const reply =
  (status: number, data: unknown = {}): AxiosAdapter =>
  (config: InternalAxiosRequestConfig) => {
    const response: AxiosResponse = { data, status, statusText: '', headers: {}, config };
    if (status < 400) return Promise.resolve(response);
    const code = status >= 500 ? 'ERR_BAD_RESPONSE' : 'ERR_BAD_REQUEST';
    return Promise.reject(
      new AxiosError(`Request failed with status code ${status}`, code, config, null, response),
    );
  };

/** What apiClient rejects with for this failure: exactly what a screen receives. */
async function rejectedBy(adapter: AxiosAdapter): Promise<unknown> {
  try {
    await apiClient.get('/favorites/ids', { adapter });
  } catch (error) {
    return error;
  }
  throw new Error('the request resolved, but the case needs it to fail');
}

/** The backend's own message for a 4xx, in the request language. */
const ARABIC_BACKEND = { code: 'ORDER_NOT_CANCELLABLE', message: 'لا يمكن إلغاء هذا الطلب الآن.' };

type BannerCopy = (messages: Messages) => string;
const CHECK_CONNECTION: BannerCopy = m => m.errors.byType.network.message;

const API_FAILURES: ReadonlyArray<
  [string, AxiosAdapter, keyof ByType, Surface, BannerCopy | null, string | null]
> = [
  // A slow or a down server is not the user's connection.
  [
    'no connection (ERR_NETWORK)',
    noReply('ERR_NETWORK'),
    'network',
    'banner',
    CHECK_CONNECTION,
    NETWORK_BANNER_KEY,
  ],
  [
    'DNS failure (ENOTFOUND)',
    noReply('ENOTFOUND'),
    'network',
    'banner',
    CHECK_CONNECTION,
    NETWORK_BANNER_KEY,
  ],
  [
    'timeout (ECONNABORTED)',
    noReply('ECONNABORTED'),
    'network',
    'banner',
    m => m.errors.categorized.timeout,
    'errors.categorized.timeout',
  ],
  [
    'server down (ECONNREFUSED)',
    noReply('ECONNREFUSED'),
    'network',
    'banner',
    m => m.errors.categorized.unreachable,
    'errors.categorized.unreachable',
  ],
  ['500', reply(500), 'serverError', 'toast', null, null],
  ['503', reply(503), 'serverError', 'toast', null, null],
  ['401', reply(401), 'authentication', 'none', null, null],
  ['403 in Arabic', reply(403, ARABIC_BACKEND), 'permission', 'toast', null, null],
  ['422 in Arabic', reply(422, ARABIC_BACKEND), 'validation', 'toast', null, null],
  ['400 in Arabic', reply(400, ARABIC_BACKEND), 'clientError', 'toast', null, null],
  ['409', reply(409, { code: 'ALREADY_CLAIMED' }), 'clientError', 'toast', null, null],
  ['429', reply(429), 'clientError', 'toast', null, null],
  ['404 off the auth routes', reply(404), 'notFound', 'none', null, null],
];

let banners: string[] = [];
let unsubscribe: () => void = () => undefined;

beforeEach(() => {
  jest.clearAllMocks();
  banners = [];
  unsubscribe = networkErrorBus.subscribe(key => banners.push(key));
});

afterEach(async () => {
  unsubscribe();
  await i18n.changeLanguage('en');
});

/** What the person sees: the banner is translated where RootNavigator renders it. */
const shownBanners = (): string[] => banners.map(key => i18n.t(key));

function expectShown(surface: Surface, copy: Copy, bannerKey: string, bannerText: string): void {
  if (surface === 'banner') {
    expect(banners).toEqual([bannerKey]);
    expect(shownBanners()).toEqual([bannerText]);
    expect(mockShowErrorToast).not.toHaveBeenCalled();
  } else if (surface === 'toast') {
    expect(mockShowErrorToast).toHaveBeenCalledWith(copy.title, copy.message);
    expect(banners).toEqual([]);
  } else {
    expect(mockShowErrorToast).not.toHaveBeenCalled();
    expect(banners).toEqual([]);
  }
}

it('covers every ErrorType, so a new one cannot ship without copy', () => {
  expect(SURFACE.map(([type]) => type).sort()).toEqual(Object.values(ErrorType).sort());
});

it('apiClient rejects categorizeError object for no reply and a 5xx, the AxiosError otherwise', async () => {
  // The premise of the two handlings below; if apiClient changes what it
  // rejects with, this says so first.
  const timeout = await rejectedBy(noReply('ECONNABORTED'));
  const unavailable = await rejectedBy(reply(503));
  const refused = await rejectedBy(reply(422, ARABIC_BACKEND));

  expect(timeout).not.toBeInstanceOf(Error);
  expect(timeout).toMatchObject({ category: 'NETWORK_ERROR', shouldShowOfflineBanner: true });
  expect(unavailable).not.toBeInstanceOf(Error);
  expect(refused).toBeInstanceOf(AxiosError);
});

describe.each(Object.entries(LOCALES))('in %s', (locale, messages) => {
  beforeEach(async () => {
    await i18n.changeLanguage(locale);
  });

  it.each(SURFACE)('%s shows its translated copy', async (type, key, surface) => {
    await ErrorHandler.handle(ErrorHandler.createError(type, TECHNICAL));

    expectShown(
      surface,
      messages.errors.byType[key],
      NETWORK_BANNER_KEY,
      CHECK_CONNECTION(messages),
    );
  });

  it('turns a failed fetch into the banner in this language, not the raw error', async () => {
    // A plain Error with no status: the handler falls back to its words.
    await ErrorHandler.handle(new Error('Network request failed'));

    expect(shownBanners()).toEqual([messages.errors.byType.network.message]);
  });

  it.each(API_FAILURES)(
    'an API %s is classified by status or category, as apiClient rejects it',
    async (_case, adapter, key, surface, bannerCopy, bannerKey) => {
      const rejected = await rejectedBy(adapter);

      await ErrorHandler.handle(rejected as Error);

      expectShown(
        surface,
        messages.errors.byType[key],
        bannerKey ?? '',
        bannerCopy?.(messages) ?? '',
      );
    },
  );

  it.each(API_FAILURES)(
    'an API %s is classified the same once a service wraps it',
    async (_case, adapter, key, surface, bannerCopy, bannerKey) => {
      const thrown = toServiceError(await rejectedBy(adapter));

      await ErrorHandler.handle(thrown);

      expectShown(
        surface,
        messages.errors.byType[key],
        bannerKey ?? '',
        bannerCopy?.(messages) ?? '',
      );
    },
  );

  it('a service never rejects with English it wrote itself, nor axios own text', async () => {
    for (const [, adapter] of API_FAILURES) {
      const { message } = toServiceError(await rejectedBy(adapter));

      expect(message).not.toMatch(
        /Request failed with status code|unexpected error|Network error/u,
      );
      expect(message).not.toBe('');
    }
  });

  it('never shows the technical message', async () => {
    for (const [type] of SURFACE) {
      await ErrorHandler.handle(ErrorHandler.createError(type, TECHNICAL));
    }

    const shown = [...shownBanners(), ...mockShowErrorToast.mock.calls.flat()].join('\n');
    expect(shown).not.toContain(TECHNICAL);
  });
});

describe('what a service rejects with', () => {
  it('keeps the backend message, its code and the status of a 4xx', async () => {
    const thrown = toServiceError(await rejectedBy(reply(422, ARABIC_BACKEND)));

    expect(thrown.message).toBe(ARABIC_BACKEND.message);
    expect(thrown.code).toBe(ARABIC_BACKEND.code);
    expect(thrown.httpStatus).toBe(422);
    expect(thrown.isNetworkFailure).toBeUndefined();
  });

  it('uses the translated copy for its type when the reply has no message', async () => {
    await i18n.changeLanguage('ar');

    const thrown = toServiceError(await rejectedBy(reply(409)));

    expect(thrown.message).toBe(ar.errors.byType.clientError.message);
  });

  it('marks a request the server never answered, with the translated reason', async () => {
    await i18n.changeLanguage('fr');

    const thrown = toServiceError(await rejectedBy(noReply('ECONNABORTED')));

    expect(thrown.isNetworkFailure).toBe(true);
    expect(thrown.httpStatus).toBeUndefined();
    expect(thrown.message).toBe(fr.errors.categorized.timeout);
  });

  it('keeps the status of a 5xx, which is not a network failure', async () => {
    const thrown = toServiceError(await rejectedBy(reply(503)));

    expect(thrown.httpStatus).toBe(503);
    expect(thrown.isNetworkFailure).toBeUndefined();
  });

  it('keeps what apiClient rejected as its cause', async () => {
    const rejected = await rejectedBy(reply(404));

    expect(toServiceError(rejected).cause).toBe(rejected);
  });

  it.each([
    ['an aborted signal', (): AxiosAdapter => () => Promise.reject(new CanceledError())],
    ['an ERR_CANCELED error', (): AxiosAdapter => noReply('ERR_CANCELED')],
  ])('rethrows a cancelled request (%s) as is, for TanStack Query', async (_case, adapter) => {
    const cancelled = await rejectedBy(adapter());

    let thrown: unknown;
    try {
      toServiceError(cancelled);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBe(cancelled);
  });

  it('returns an Error thrown in the app unchanged', () => {
    const own = new Error('mapped by the app');

    expect(toServiceError(own)).toBe(own);
  });
});

it('the three locales really differ, so the per-locale assertions are not vacuous', () => {
  for (const [, key] of SURFACE) {
    for (const field of ['title', 'message'] as const) {
      const copies = Object.values(LOCALES).map(m => m.errors.byType[key][field]);
      expect(new Set(copies).size).toBe(3);
    }
  }
  for (const key of ['timeout', 'unreachable'] as const) {
    expect(new Set(Object.values(LOCALES).map(m => m.errors.categorized[key])).size).toBe(3);
  }
});
