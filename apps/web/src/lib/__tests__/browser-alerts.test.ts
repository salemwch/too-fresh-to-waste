/**
 * Browser alerts, the module under the "Allow alerts" card and the sign-out:
 * when the feature hides itself, which browsers can get alerts, registering
 * (worker, Firebase `register`, the FID posted once), every failure leaving
 * nothing saved, and the release on sign-out (Firebase unregister + DELETE,
 * best effort, time-boxed).
 *
 * Firebase is mocked at its module boundary with the behaviour this code relies
 * on, read from @firebase/messaging 13.4.0: `register` calls the `onRegistered`
 * handler with the FID before it resolves, and `unregister` calls the
 * `onUnregistered` handler after the FCM delete succeeded.
 */
import {
  alertsAvailability,
  alertsWorkerUrl,
  AlertsUnsupportedError,
  browserAlertsConfig,
  registerBrowserAlerts,
  releaseBrowserAlerts,
  RELEASE_TIMEOUT_MS,
  resetBrowserAlertsForTests,
  type BrowserAlertsConfig,
} from '../browser-alerts';

const mockFb = {
  fid: 'fid-1',
  onRegistered: null as ((fid: string) => void) | null,
  onUnregistered: null as ((fid: string) => void) | null,
  isSupported: jest.fn(),
  register: jest.fn(),
  unregister: jest.fn(),
  getMessaging: jest.fn((_app: unknown) => ({ messaging: true })),
  initializeApp: jest.fn((_config: unknown) => ({ app: true })),
  getApps: jest.fn((): unknown[] => []),
  getId: jest.fn(),
};

jest.mock('firebase/app', () => ({
  getApps: () => mockFb.getApps(),
  initializeApp: (config: unknown) => mockFb.initializeApp(config),
}));
jest.mock('firebase/messaging', () => ({
  isSupported: () => mockFb.isSupported(),
  getMessaging: (app: unknown) => mockFb.getMessaging(app),
  onRegistered: (_m: unknown, handler: (fid: string) => void) => {
    mockFb.onRegistered = handler;
    return () => undefined;
  },
  onUnregistered: (_m: unknown, handler: (fid: string) => void) => {
    mockFb.onUnregistered = handler;
    return () => undefined;
  },
  register: (...args: unknown[]) => mockFb.register(...args),
  unregister: (...args: unknown[]) => mockFb.unregister(...args),
}));
jest.mock('firebase/installations', () => ({
  getInstallations: () => ({ installations: true }),
  getId: () => mockFb.getId(),
}));

const mockAdd = jest.fn();
const mockRemove = jest.fn();
jest.mock('@/services/notifications.service', () => ({
  notificationsService: {
    addDeviceToken: (...args: unknown[]) => mockAdd(...args),
    removeDeviceToken: (...args: unknown[]) => mockRemove(...args),
  },
}));

const ENV = {
  NEXT_PUBLIC_FIREBASE_API_KEY: 'key',
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: 'proj.firebaseapp.com',
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'proj',
  NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID: '123',
  NEXT_PUBLIC_FIREBASE_APP_ID: '1:123:web:abc',
  NEXT_PUBLIC_FIREBASE_VAPID_KEY: 'vapid',
} as const;

const originalEnv = process.env;
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36';
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1';
const IPAD_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.0 Safari/605.1.15';

const swRegister = jest.fn();
const swGetRegistration = jest.fn();

function workerRegistration(
  scriptPath: string,
  state: 'active' | 'installing' = 'active',
): ServiceWorkerRegistration {
  const worker = {
    scriptURL: `https://example.test${scriptPath}`,
    state: state === 'active' ? 'activated' : 'installing',
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  };
  return {
    active: state === 'active' ? worker : null,
    installing: state === 'installing' ? worker : null,
    waiting: null,
  } as unknown as ServiceWorkerRegistration;
}

function setBrowser({
  ua = DESKTOP_UA,
  touchPoints = 0,
  standalone,
  displayStandalone = false,
  notification = true,
  serviceWorker = true,
  pushManager = true,
  permission = 'granted' as NotificationPermission,
}: {
  ua?: string;
  touchPoints?: number;
  standalone?: boolean;
  displayStandalone?: boolean;
  notification?: boolean;
  serviceWorker?: boolean;
  pushManager?: boolean;
  permission?: NotificationPermission;
} = {}) {
  Object.defineProperty(navigator, 'userAgent', { value: ua, configurable: true });
  Object.defineProperty(navigator, 'maxTouchPoints', { value: touchPoints, configurable: true });
  if (standalone === undefined) delete (navigator as { standalone?: boolean }).standalone;
  else Object.defineProperty(navigator, 'standalone', { value: standalone, configurable: true });
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: displayStandalone && query.includes('standalone') }),
  });
  const win = window as unknown as Record<string, unknown>;
  if (notification) win.Notification = { permission, requestPermission: jest.fn() };
  else delete win.Notification;
  if (pushManager) win.PushManager = function PushManager() {};
  else delete win.PushManager;
  if (serviceWorker) {
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { register: swRegister, getRegistration: swGetRegistration },
    });
  } else {
    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
  }
}

const config = (): BrowserAlertsConfig => {
  const value = browserAlertsConfig();
  if (value === null) throw new Error('test config missing');
  return value;
};

beforeEach(() => {
  process.env = { ...originalEnv, ...ENV };
  resetBrowserAlertsForTests();
  jest.clearAllMocks();
  mockFb.fid = 'fid-1';
  mockFb.onRegistered = null;
  mockFb.onUnregistered = null;
  mockFb.isSupported.mockResolvedValue(true);
  mockFb.register.mockImplementation(async () => {
    mockFb.onRegistered?.(mockFb.fid);
  });
  mockFb.unregister.mockImplementation(async () => {
    mockFb.onUnregistered?.(mockFb.fid);
  });
  mockFb.getApps.mockReturnValue([]);
  mockFb.getId.mockResolvedValue('fid-from-installations');
  mockAdd.mockResolvedValue({ data: { data: { success: true } } });
  mockRemove.mockResolvedValue({ data: { data: { success: true } } });
  swRegister.mockResolvedValue(workerRegistration('/firebase-messaging-sw.js'));
  swGetRegistration.mockResolvedValue(workerRegistration('/firebase-messaging-sw.js'));
  setBrowser();
});

afterEach(() => {
  process.env = originalEnv;
  jest.useRealTimers();
});

describe('the config', () => {
  it('is read from the six public Firebase values', () => {
    expect(browserAlertsConfig()).toEqual({
      firebase: {
        apiKey: 'key',
        authDomain: 'proj.firebaseapp.com',
        projectId: 'proj',
        messagingSenderId: '123',
        appId: '1:123:web:abc',
      },
      vapidKey: 'vapid',
    });
  });

  it.each(Object.keys(ENV))('hides the feature when %s is missing or blank', name => {
    process.env = { ...process.env, [name]: '  ' };
    expect(browserAlertsConfig()).toBeNull();
    expect(alertsAvailability()).toBe('unconfigured');
    delete process.env[name];
    expect(browserAlertsConfig()).toBeNull();
  });

  it('puts the Firebase config, and nothing else, in the worker URL', () => {
    const url = new URL(alertsWorkerUrl(config().firebase), 'https://example.test');
    expect(url.pathname).toBe('/firebase-messaging-sw.js');
    expect(Object.fromEntries(url.searchParams)).toEqual(config().firebase);
    expect(url.searchParams.has('vapidKey')).toBe(false);
  });
});

describe('which browsers can get alerts', () => {
  it('a desktop browser with notifications, a service worker and push can', () => {
    expect(alertsAvailability()).toBe('available');
  });

  it.each([
    ['notifications', { notification: false }],
    ['service workers', { serviceWorker: false }],
    ['push', { pushManager: false }],
  ])('a browser without %s cannot', (_label, missing) => {
    setBrowser(missing);
    expect(alertsAvailability()).toBe('unsupported');
  });

  it('an iPhone in a Safari tab gets the Home Screen hint', () => {
    setBrowser({ ua: IPHONE_UA, standalone: false, notification: false, pushManager: false });
    expect(alertsAvailability()).toBe('install-on-iphone');
  });

  it('an iPad, which says it is a Mac, gets the Home Screen hint too', () => {
    setBrowser({ ua: IPAD_UA, touchPoints: 5, standalone: false });
    expect(alertsAvailability()).toBe('install-on-iphone');
  });

  it('a real Mac (no touch screen) is a desktop browser', () => {
    setBrowser({ ua: IPAD_UA, touchPoints: 0 });
    expect(alertsAvailability()).toBe('available');
  });

  it('an iPhone opened from the Home Screen icon can', () => {
    setBrowser({ ua: IPHONE_UA, standalone: true });
    expect(alertsAvailability()).toBe('available');
  });

  it('an iPhone in display-mode standalone can', () => {
    setBrowser({ ua: IPHONE_UA, displayStandalone: true });
    expect(alertsAvailability()).toBe('available');
  });

  it('an iPhone from the Home Screen on an iOS without web push cannot', () => {
    setBrowser({ ua: IPHONE_UA, standalone: true, notification: false, pushManager: false });
    expect(alertsAvailability()).toBe('unsupported');
  });
});

describe('registering this browser', () => {
  it('registers the worker at the root, then Firebase with the VAPID key and that worker', async () => {
    await registerBrowserAlerts(config());

    expect(swRegister).toHaveBeenCalledWith(alertsWorkerUrl(config().firebase), { scope: '/' });
    const registration = (await swRegister.mock.results[0]?.value) as ServiceWorkerRegistration;
    expect(mockFb.initializeApp).toHaveBeenCalledWith(config().firebase);
    expect(mockFb.register).toHaveBeenCalledWith(
      { messaging: true },
      { vapidKey: 'vapid', serviceWorkerRegistration: registration },
    );
  });

  it('posts the FID as a web device with the permission granted', async () => {
    await registerBrowserAlerts(config());

    expect(mockAdd).toHaveBeenCalledTimes(1);
    expect(mockAdd).toHaveBeenCalledWith({
      deviceToken: 'fid-1',
      platform: 'web',
      osPermission: 'granted',
    });
  });

  it('posts the same FID once, however often it registers', async () => {
    await registerBrowserAlerts(config());
    await registerBrowserAlerts(config());
    await registerBrowserAlerts(config());

    expect(mockFb.register).toHaveBeenCalledTimes(3);
    expect(mockAdd).toHaveBeenCalledTimes(1);
  });

  it('posts again when Firebase hands a new FID', async () => {
    await registerBrowserAlerts(config());
    mockFb.fid = 'fid-2';
    await registerBrowserAlerts(config());

    expect(
      mockAdd.mock.calls.map(([body]) => (body as { deviceToken: string }).deviceToken),
    ).toEqual(['fid-1', 'fid-2']);
  });

  it('reuses a Firebase app already initialised', async () => {
    mockFb.getApps.mockReturnValue([{ existing: true }]);
    await registerBrowserAlerts(config());

    expect(mockFb.initializeApp).not.toHaveBeenCalled();
    expect(mockFb.getMessaging).toHaveBeenCalledWith({ existing: true });
  });

  it('says unsupported, and saves nothing, when Firebase cannot run here', async () => {
    mockFb.isSupported.mockResolvedValue(false);

    await expect(registerBrowserAlerts(config())).rejects.toBeInstanceOf(AlertsUnsupportedError);
    expect(mockFb.register).not.toHaveBeenCalled();
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it('fails, and saves nothing, when Firebase registration fails', async () => {
    mockFb.register.mockRejectedValue(new Error('fid-registration-failed'));

    await expect(registerBrowserAlerts(config())).rejects.toThrow('fid-registration-failed');
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it('fails when the worker cannot be registered', async () => {
    swRegister.mockRejectedValue(new Error('SecurityError'));

    await expect(registerBrowserAlerts(config())).rejects.toThrow('SecurityError');
    expect(mockFb.register).not.toHaveBeenCalled();
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it('fails when Firebase registers but hands no FID', async () => {
    mockFb.register.mockResolvedValue(undefined);

    await expect(registerBrowserAlerts(config())).rejects.toThrow('no installation id');
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it('fails when the server refuses the FID, and posts it again on the next try', async () => {
    mockAdd.mockRejectedValueOnce(new Error('500'));

    await expect(registerBrowserAlerts(config())).rejects.toThrow('500');
    await registerBrowserAlerts(config());

    expect(mockAdd).toHaveBeenCalledTimes(2);
  });

  it('waits for a new worker to activate before subscribing', async () => {
    const registration = workerRegistration('/firebase-messaging-sw.js', 'installing');
    swRegister.mockResolvedValue(registration);
    const worker = registration.installing as unknown as {
      state: string;
      addEventListener: jest.Mock;
    };

    const done = registerBrowserAlerts(config());
    await Promise.resolve();
    await Promise.resolve();
    expect(mockFb.register).not.toHaveBeenCalled();

    worker.state = 'activated';
    const onChange = worker.addEventListener.mock.calls[0]?.[1] as () => void;
    onChange();
    await done;

    expect(mockFb.register).toHaveBeenCalledTimes(1);
  });

  it('fails when the new worker turns redundant (its script failed)', async () => {
    const registration = workerRegistration('/firebase-messaging-sw.js', 'installing');
    swRegister.mockResolvedValue(registration);
    const worker = registration.installing as unknown as {
      state: string;
      addEventListener: jest.Mock;
    };

    const done = registerBrowserAlerts(config());
    await Promise.resolve();
    await Promise.resolve();
    worker.state = 'redundant';
    (worker.addEventListener.mock.calls[0]?.[1] as () => void)();

    await expect(done).rejects.toThrow('failed to install');
    expect(mockFb.register).not.toHaveBeenCalled();
  });

  it('fails when the new worker never activates', async () => {
    jest.useFakeTimers();
    swRegister.mockResolvedValue(workerRegistration('/firebase-messaging-sw.js', 'installing'));

    const done = registerBrowserAlerts(config());
    const assertion = expect(done).rejects.toThrow('did not activate');
    await jest.advanceTimersByTimeAsync(10_000);
    await assertion;
    expect(mockFb.register).not.toHaveBeenCalled();
  });

  it('fails when no worker is installing or active', async () => {
    swRegister.mockResolvedValue({ active: null, installing: null, waiting: null });

    await expect(registerBrowserAlerts(config())).rejects.toThrow('No service worker');
  });
});

describe('releasing this browser on sign-out', () => {
  it('unregisters from Firebase and deletes the FID on the server', async () => {
    await registerBrowserAlerts(config());
    await releaseBrowserAlerts();

    expect(mockFb.unregister).toHaveBeenCalledTimes(1);
    expect(mockRemove).toHaveBeenCalledTimes(1);
    expect(mockRemove).toHaveBeenCalledWith('fid-1');
  });

  it('works after a reload too: the worker, not memory, says alerts were on', async () => {
    await releaseBrowserAlerts();

    expect(swGetRegistration).toHaveBeenCalledWith('/');
    expect(mockFb.unregister).toHaveBeenCalledTimes(1);
    expect(mockRemove).toHaveBeenCalledWith('fid-1');
  });

  it('posts the FID again after signing back in on the same browser', async () => {
    await registerBrowserAlerts(config());
    await releaseBrowserAlerts();
    await registerBrowserAlerts(config());

    expect(mockAdd).toHaveBeenCalledTimes(2);
  });

  it('still deletes the FID on the server when Firebase cannot unregister', async () => {
    mockFb.unregister.mockRejectedValue(new Error('offline'));
    await releaseBrowserAlerts();

    expect(mockRemove).toHaveBeenCalledWith('fid-from-installations');
  });

  it.each([
    ['the feature is not configured', () => delete process.env.NEXT_PUBLIC_FIREBASE_APP_ID],
    ['the browser cannot get alerts', () => setBrowser({ pushManager: false })],
    ['alerts were never allowed', () => setBrowser({ permission: 'default' })],
    ['alerts are blocked', () => setBrowser({ permission: 'denied' })],
    ['no worker is registered', () => swGetRegistration.mockResolvedValue(undefined)],
    [
      'the root worker is not the alerts worker',
      () => swGetRegistration.mockResolvedValue(workerRegistration('/sw.js')),
    ],
  ])('does nothing, and loads no Firebase, when %s', async (_label, arrange) => {
    arrange();
    await releaseBrowserAlerts();

    expect(mockFb.isSupported).not.toHaveBeenCalled();
    expect(mockFb.unregister).not.toHaveBeenCalled();
    expect(mockRemove).not.toHaveBeenCalled();
  });

  it('never throws, even when the server refuses the delete', async () => {
    mockRemove.mockRejectedValue(new Error('401'));

    await expect(releaseBrowserAlerts()).resolves.toBeUndefined();
    expect(mockRemove).toHaveBeenCalledTimes(1);
  });

  it('gives up after the time box so a slow network never holds the sign-out', async () => {
    jest.useFakeTimers();
    mockRemove.mockReturnValue(new Promise(() => undefined));

    let settled = false;
    const done = releaseBrowserAlerts().then(() => {
      settled = true;
    });
    await jest.advanceTimersByTimeAsync(RELEASE_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    await done;
    expect(settled).toBe(true);
  });

  it('sends one delete per FID when Firebase reports it twice', async () => {
    mockFb.unregister.mockImplementation(async () => {
      mockFb.onUnregistered?.('fid-1');
      mockFb.onUnregistered?.('fid-1');
    });
    await releaseBrowserAlerts();

    expect(mockRemove).toHaveBeenCalledTimes(1);
  });
});
