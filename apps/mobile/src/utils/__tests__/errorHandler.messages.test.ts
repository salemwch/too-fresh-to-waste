/**
 * What ErrorHandler shows the user, in each language. Its titles and messages
 * used to be English literals, so a French or Arabic user offline read
 * "Please check your internet connection and try again." in the red banner
 * (seen on a device, 2026-10-23). This drives the real handle() path for every
 * ErrorType in en / fr / ar and asserts the copy that reaches the banner or
 * the toast, never the technical message.
 */
import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';

import { ErrorHandler, ErrorType } from '../errorHandler';
import { networkErrorBus } from '../networkErrorBus';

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

/** How each type reaches the user. AUTH and NOT_FOUND are left to their flows. */
const SURFACE: ReadonlyArray<[ErrorType, keyof ByType, 'banner' | 'toast' | 'none']> = [
  [ErrorType.NETWORK, 'network', 'banner'],
  [ErrorType.AUTHENTICATION, 'authentication', 'none'],
  [ErrorType.VALIDATION, 'validation', 'toast'],
  [ErrorType.PERMISSION, 'permission', 'toast'],
  [ErrorType.NOT_FOUND, 'notFound', 'none'],
  [ErrorType.SERVER_ERROR, 'serverError', 'toast'],
  [ErrorType.CLIENT_ERROR, 'clientError', 'toast'],
  [ErrorType.UNKNOWN, 'unknown', 'toast'],
];

let banners: string[] = [];
let unsubscribe: () => void = () => undefined;

beforeEach(() => {
  jest.clearAllMocks();
  banners = [];
  unsubscribe = networkErrorBus.subscribe(message => banners.push(message));
});

afterEach(async () => {
  unsubscribe();
  await i18n.changeLanguage('en');
});

it('covers every ErrorType, so a new one cannot ship without copy', () => {
  expect(SURFACE.map(([type]) => type).sort()).toEqual(Object.values(ErrorType).sort());
});

describe.each(Object.entries(LOCALES))('in %s', (locale, messages) => {
  beforeEach(async () => {
    await i18n.changeLanguage(locale);
  });

  it.each(SURFACE)('%s shows its translated copy', async (type, key, surface) => {
    const copy: Copy = messages.errors.byType[key];

    await ErrorHandler.handle(ErrorHandler.createError(type, TECHNICAL));

    if (surface === 'banner') {
      expect(banners).toEqual([copy.message]);
      expect(mockShowErrorToast).not.toHaveBeenCalled();
    } else if (surface === 'toast') {
      expect(mockShowErrorToast).toHaveBeenCalledWith(copy.title, copy.message);
      expect(banners).toEqual([]);
    } else {
      expect(mockShowErrorToast).not.toHaveBeenCalled();
      expect(banners).toEqual([]);
    }
  });

  it('turns a failed fetch into the banner in this language, not the raw error', async () => {
    // The device path: axios rejects with a plain Error and the handler
    // classifies it.
    await ErrorHandler.handle(new Error('Network request failed'));

    expect(banners).toEqual([messages.errors.byType.network.message]);
  });

  it('never shows the technical message', async () => {
    for (const [type] of SURFACE) {
      await ErrorHandler.handle(ErrorHandler.createError(type, TECHNICAL));
    }

    const shown = [...banners, ...mockShowErrorToast.mock.calls.flat()].join('\n');
    expect(shown).not.toContain(TECHNICAL);
  });
});

it('the three locales really differ, so the per-locale assertions are not vacuous', () => {
  for (const [, key] of SURFACE) {
    const messages = Object.values(LOCALES).map(m => m.errors.byType[key].message);
    expect(new Set(messages).size).toBe(3);
  }
});
