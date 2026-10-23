/**
 * What ErrorHandler shows the user, in each language. Its titles and messages
 * used to be English literals, so a French or Arabic user offline read
 * "Please check your internet connection and try again." in the red banner
 * (seen on a device, 2026-10-23). This drives the real handle() path for every
 * ErrorType in en / fr / ar and asserts the copy that reaches the banner or
 * the toast, never the technical message.
 *
 * It also drives what services/apiClient really rejects with: categorizeError's
 * plain object, whose message is the user's language. Classifying that by its
 * English words sent every Arabic API error, and every network error on a
 * screen that did not wrap it (favourites), to the generic toast.
 */
import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';

import { categorizeError } from '../errorCategorization';
import { ErrorHandler, ErrorType, NETWORK_BANNER_KEY } from '../errorHandler';
import { networkErrorBus } from '../networkErrorBus';

import type { AxiosError } from 'axios';

const mockShowErrorToast = jest.fn();
jest.mock('../toast', () => ({
  showErrorToast: (...args: unknown[]) => mockShowErrorToast(...args),
}));
jest.mock('../logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const LOCALES = { en, fr, ar } as const;
const TECHNICAL = 'Request failed with status code 503 at /api/v1/offers';

type Copy = { title: string; message: string };
type ByType = (typeof en)['errors']['byType'];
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

/** An Axios failure as axios builds it: a code, or a response with a status. */
const axiosFailure = (shape: { code?: string; status?: number; data?: unknown }): AxiosError =>
  Object.assign(new Error(TECHNICAL), {
    isAxiosError: true,
    ...(shape.code !== undefined ? { code: shape.code } : {}),
    ...(shape.status !== undefined
      ? { response: { status: shape.status, data: shape.data ?? {} } }
      : {}),
    config: { url: '/api/v1/favorites/ids' },
  }) as unknown as AxiosError;

/** The backend's own message for a 4xx, in the request language. */
const ARABIC_BACKEND = { code: 'ORDER_NOT_CANCELLABLE', message: 'لا يمكن إلغاء هذا الطلب الآن.' };

const API_FAILURES: ReadonlyArray<[string, AxiosError, keyof ByType, Surface]> = [
  ['no connection (ERR_NETWORK)', axiosFailure({ code: 'ERR_NETWORK' }), 'network', 'banner'],
  ['DNS failure (ENOTFOUND)', axiosFailure({ code: 'ENOTFOUND' }), 'network', 'banner'],
  ['timeout (ECONNABORTED)', axiosFailure({ code: 'ECONNABORTED' }), 'network', 'banner'],
  ['server down (ECONNREFUSED)', axiosFailure({ code: 'ECONNREFUSED' }), 'network', 'banner'],
  ['500', axiosFailure({ status: 500 }), 'serverError', 'toast'],
  ['503', axiosFailure({ status: 503 }), 'serverError', 'toast'],
  ['401', axiosFailure({ status: 401 }), 'authentication', 'none'],
  ['403 in Arabic', axiosFailure({ status: 403, data: ARABIC_BACKEND }), 'permission', 'toast'],
  ['422 in Arabic', axiosFailure({ status: 422, data: ARABIC_BACKEND }), 'validation', 'toast'],
  ['400 in Arabic', axiosFailure({ status: 400, data: ARABIC_BACKEND }), 'clientError', 'toast'],
  ['404 off the auth routes', axiosFailure({ status: 404 }), 'notFound', 'none'],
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

function expectShown(surface: Surface, copy: Copy): void {
  if (surface === 'banner') {
    expect(banners).toEqual([NETWORK_BANNER_KEY]);
    expect(shownBanners()).toEqual([copy.message]);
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

describe.each(Object.entries(LOCALES))('in %s', (locale, messages) => {
  beforeEach(async () => {
    await i18n.changeLanguage(locale);
  });

  it.each(SURFACE)('%s shows its translated copy', async (type, key, surface) => {
    await ErrorHandler.handle(ErrorHandler.createError(type, TECHNICAL));

    expectShown(surface, messages.errors.byType[key]);
  });

  it('turns a failed fetch into the banner in this language, not the raw error', async () => {
    // A plain Error with no status: the handler falls back to its words.
    await ErrorHandler.handle(new Error('Network request failed'));

    expect(shownBanners()).toEqual([messages.errors.byType.network.message]);
  });

  it.each(API_FAILURES)(
    'an API %s is classified by status or category, not by its words',
    async (_case, failure, key, surface) => {
      // What services/apiClient rejects with; queryClient hands it on as is.
      const rejected = categorizeError(failure) as unknown as Error;

      await ErrorHandler.handle(rejected);

      expectShown(surface, messages.errors.byType[key]);
    },
  );

  it('never shows the technical message', async () => {
    for (const [type] of SURFACE) {
      await ErrorHandler.handle(ErrorHandler.createError(type, TECHNICAL));
    }

    const shown = [...shownBanners(), ...mockShowErrorToast.mock.calls.flat()].join('\n');
    expect(shown).not.toContain(TECHNICAL);
  });
});

it('the three locales really differ, so the per-locale assertions are not vacuous', () => {
  for (const [, key] of SURFACE) {
    for (const field of ['title', 'message'] as const) {
      const copies = Object.values(LOCALES).map(m => m.errors.byType[key][field]);
      expect(new Set(copies).size).toBe(3);
    }
  }
});
