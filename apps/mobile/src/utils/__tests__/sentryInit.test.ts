import type { ErrorEvent, ReactNativeOptions } from '@sentry/react-native';

const mockInit = jest.fn();
const mockLoggerError = jest.fn();
const mockReplay = jest.fn((options: Record<string, boolean>) => ({
  name: 'MobileReplay',
  options,
}));

jest.mock('@sentry/react-native', () => ({
  init: (options: ReactNativeOptions) => mockInit(options),
  mobileReplayIntegration: (options: Record<string, boolean>) => mockReplay(options),
}));
jest.mock('react-native-config', () => ({
  Config: { SENTRY_DSN: 'https://key@o1.ingest.sentry.io/1' },
}));
jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), error: (...args: unknown[]) => mockLoggerError(...args) },
}));

/**
 * What actually reaches Sentry.init. The configuration used to live inline in
 * App.tsx, where nothing could see it (review of audit F-18): these assert on
 * the object init receives, so dropping the privacy options, letting a later
 * option override them, or unmasking replays fails here.
 */
describe('initSentryIfNeeded', () => {
  const load = (): typeof import('../sentryInit') => {
    let mod: typeof import('../sentryInit') | undefined;
    jest.isolateModules(() => {
      mod = jest.requireActual<typeof import('../sentryInit')>('../sentryInit');
    });
    if (!mod) throw new Error('sentryInit did not load');
    return mod;
  };

  const passedToInit = (): ReactNativeOptions => {
    const call = mockInit.mock.calls[0] as [ReactNativeOptions] | undefined;
    if (!call) throw new Error('Sentry.init was not called');
    return call[0];
  };

  beforeEach(() => {
    mockInit.mockReset();
    mockReplay.mockClear();
  });

  it('initialises Sentry once, with the configured DSN', () => {
    const { initSentryIfNeeded } = load();

    initSentryIfNeeded();
    initSentryIfNeeded();

    expect(mockInit).toHaveBeenCalledTimes(1);
    expect(passedToInit().dsn).toBe('https://key@o1.ingest.sentry.io/1');
  });

  it('sends no default PII and scrubs errors, transactions and breadcrumbs', () => {
    load().initSentryIfNeeded();
    const options = passedToInit();

    expect(options.sendDefaultPii).toBe(false);
    const sent = options.beforeSend?.(
      { type: undefined, user: { id: 'u-1', email: 'a@b.tn' } } as ErrorEvent,
      {},
    ) as ErrorEvent;
    expect(sent.user).toEqual({ id: 'u-1' });
    expect(options.beforeSendTransaction).toBeInstanceOf(Function);
    expect(options.beforeBreadcrumb?.({ message: '?token=abc' }, {})).toEqual({
      message: '?token=[redacted]',
    });
  });

  it('records replays only on error, with text, images and vectors masked', () => {
    load().initSentryIfNeeded();
    const options = passedToInit();

    expect(options.replaysSessionSampleRate).toBe(0);
    expect(options.replaysOnErrorSampleRate).toBe(1);
    expect(mockReplay).toHaveBeenCalledWith({
      maskAllText: true,
      maskAllImages: true,
      maskAllVectors: true,
    });
    expect(options.integrations).toEqual([expect.objectContaining({ name: 'MobileReplay' })]);
  });

  it('keeps the app running when Sentry.init throws', () => {
    mockInit.mockImplementation(() => {
      throw new Error('native module missing');
    });
    const { initSentryIfNeeded } = load();

    expect(() => initSentryIfNeeded()).not.toThrow();
    // The reason it is safe: the failure is logged, not rethrown.
    expect(mockLoggerError).toHaveBeenCalledWith(
      '[App] Sentry initialization failed',
      {},
      expect.any(Error),
    );
  });
});
