/**
 * Jest Setup — Native Module Mocks
 *
 * React Native modules that rely on native code must be mocked
 * in the test environment. Add mocks here as needed.
 */

/*
 * requestIdleCallback / cancelIdleCallback.
 *
 * At runtime React Native installs both as globals (Libraries/Core/setUpTimers.js,
 * backed by the NativeIdleCallbacksCxx TurboModule). @react-native/jest-preset
 * does not, so any component using src/utils/runWhenIdle would throw a
 * ReferenceError in Jest. Mirror the contract on a macrotask: the callback runs
 * after the current synchronous work with an IdleDeadline, and is cancellable.
 * Built on setTimeout so suites using fake timers control it like any timer.
 */
if (typeof global.requestIdleCallback !== 'function') {
  global.requestIdleCallback = callback =>
    setTimeout(() => callback({ didTimeout: false, timeRemaining: () => 0 }), 0);
  global.cancelIdleCallback = handle => clearTimeout(handle);
}

/*
 * requestAnimationFrame that never touches `jest` from a timer.
 *
 * @react-native/jest-preset defines it as setTimeout(() => callback(jest.now()), 0).
 * A test that asserts synchronously while an Animated spring is still running
 * (PasswordStrengthIndicator starts one on mount) leaves one frame queued; when
 * it fires after the file's environment is torn down, `jest.now()` throws
 * "You are trying to access a property or method of the Jest environment after
 * it has been torn down", and Jest exits 1 although every test passed. Only a
 * single-worker run sees it: a worker's late error dies with the worker.
 *
 * Date.now() is the same timestamp under real timers, and under fake timers
 * Jest replaces requestAnimationFrame itself, so this polyfill is not used.
 * The preset's cancelAnimationFrame (clearTimeout) still pairs with it.
 */
global.requestAnimationFrame = callback => setTimeout(() => callback(Date.now()), 0);

/*
 * TanStack Query cache timers must not keep Jest alive.
 *
 * A query or mutation schedules a garbage-collection timer when its last
 * observer unsubscribes: 5 minutes by default, up to an hour in some hooks,
 * and a hook's own gcTime overrides any test client default. With one worker,
 * which is what Jest picks on a 2-core CI runner, tests run inside Jest's own
 * process, and 33 of these timers were still pending after the last test:
 * Jest printed "did not exit" and the job hung. Local runs hid it because
 * worker processes are killed at the end of a run.
 *
 * Same callbacks, same delays, and the global timer is looked up per call so
 * suites using fake timers still control it; the timer is only unref'd, so a
 * pending cache cleanup can no longer hold the process open.
 * https://tanstack.com/query/latest/docs/reference/timeoutManager
 */
const { timeoutManager } = require('@tanstack/react-query');
const unref = timer => {
  if (timer && typeof timer.unref === 'function') timer.unref();
  return timer;
};
timeoutManager.setTimeoutProvider({
  setTimeout: (callback, delay) => unref(setTimeout(callback, delay)),
  clearTimeout: timeoutId => clearTimeout(timeoutId),
  setInterval: (callback, delay) => unref(setInterval(callback, delay)),
  clearInterval: intervalId => clearInterval(intervalId),
});

// AsyncStorage mock
jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

/*
 * react-native-permissions reads its TurboModule at import time, so any suite
 * whose tree imports it statically (checkout's delivery point, the location
 * slice) fails to load without a mock. The library's own jest mock grants
 * every check and request; a suite that needs another answer mocks it itself.
 */
jest.mock('react-native-permissions', () => jest.requireActual('react-native-permissions/mock'));

// Haptic feedback mock
/*
 * The default export alone is not enough: src/utils/haptics.ts reads
 * HapticFeedbackTypes at module scope to build its presets, so any suite whose
 * tree reaches it (OrderSuccessModal, and therefore CheckoutScreen) failed to
 * load entirely with "Cannot read properties of undefined (reading
 * 'impactLight')" - an import-time crash, not a test failure, so it read as a
 * broken suite rather than a missing mock.
 *
 * Values mirror the real enum's string members; nothing asserts on them, they
 * only have to exist.
 */
jest.mock('react-native-haptic-feedback', () => ({
  trigger: jest.fn(),
  HapticFeedbackTypes: {
    selection: 'selection',
    impactLight: 'impactLight',
    impactMedium: 'impactMedium',
    impactHeavy: 'impactHeavy',
    notificationSuccess: 'notificationSuccess',
    notificationWarning: 'notificationWarning',
    notificationError: 'notificationError',
    effectClick: 'effectClick',
    effectDoubleClick: 'effectDoubleClick',
    effectHeavyClick: 'effectHeavyClick',
    effectTick: 'effectTick',
  },
}));

// Linear gradient mock
jest.mock('react-native-linear-gradient', () => {
  const { View } = jest.requireActual('react-native');
  return View;
});

// FastImage mock
jest.mock('react-native-fast-image', () => {
  const React = jest.requireActual('react');
  const { Image } = jest.requireActual('react-native');

  const MockFastImage = React.forwardRef((props, ref) =>
    React.createElement(Image, {
      ...props,
      ref,
    }),
  );

  MockFastImage.displayName = 'FastImage';
  MockFastImage.resizeMode = {
    contain: 'contain',
    cover: 'cover',
    stretch: 'stretch',
    center: 'center',
  };
  MockFastImage.priority = {
    low: 'low',
    normal: 'normal',
    high: 'high',
  };
  MockFastImage.cacheControl = {
    immutable: 'immutable',
    web: 'web',
    cacheOnly: 'cacheOnly',
  };
  MockFastImage.preload = jest.fn();
  MockFastImage.clearMemoryCache = jest.fn();
  MockFastImage.clearDiskCache = jest.fn();

  return MockFastImage;
});

// MMKV mock.
//
// The app is on MMKV v4, which exposes `createMMKV()` rather than the v3 `MMKV`
// class, and uses `remove()` rather than `delete()` (a reserved word in C++).
// This mock previously only provided the v3 class, so anything importing
// src/storage/mmkv — which creates its stores at module scope — died with
// "createMMKV is not a function" before a single test ran.
//
// Backed by a real Map per store id rather than bare jest.fn()s: several call
// sites write a value and read it back (the offline write queue, the query
// persister), and stubs returning undefined make those silently no-op.
jest.mock('react-native-mmkv', () => {
  const stores = new Map();

  const createMMKV = (config = {}) => {
    const id = config.id ?? 'default';
    if (!stores.has(id)) stores.set(id, new Map());
    const store = stores.get(id);

    return {
      set: (key, value) => store.set(key, value),
      getString: key => store.get(key),
      getNumber: key => store.get(key),
      getBoolean: key => store.get(key),
      remove: key => store.delete(key),
      contains: key => store.has(key),
      clearAll: () => store.clear(),
      getAllKeys: () => Array.from(store.keys()),
    };
  };

  return {
    createMMKV,
    // Kept for any straggler still constructing the v3 class.
    MMKV: jest.fn().mockImplementation(config => createMMKV(config)),
  };
});

// No reanimated mock: the package was removed in favour of React Native's own
// Animated API, which the RN Jest preset already handles.

// Storage is opened by index.js before the app's modules load, and a read
// before that throws. Tests never run index.js, so every module registry
// (including after jest.resetModules) starts with healthy in-memory stores.
// storage/__tests__ drives the real bootstrap against its own fakes.
jest.mock('@/storage/storageRuntime', () => {
  const runtime = jest.requireActual('@/storage/storageRuntime');
  const { createMemoryStore } = jest.requireActual('@/storage/keyValueStore');
  runtime.installStorage({
    health: { status: 'ready' },
    stores: { app: createMemoryStore(), cache: createMemoryStore(), redux: createMemoryStore() },
    diagnostics: { migrated: false, legacyPending: false },
  });
  return runtime;
});

// The polyfill installs crypto.getRandomValues from a native module. Node
// already provides crypto.getRandomValues, and the package's top-level
// `let module` cannot load inside Jest's CommonJS wrapper (Metro's babel preset
// turns it into a `var`).
jest.mock('react-native-get-random-values', () => ({}));

// @sentry/react-native — stubbed for every suite.
// Importing the real SDK builds an AsyncExpiringMap at module scope
// (tracing/timeToDisplayFallback, v8.25.0) whose constructor starts a 5 s
// setInterval that is not unref'd. It clears itself on its first tick when the
// map is empty, but a worker that finished its last suite inside those 5 s,
// which is most of them through utils/logger, outlived Jest's exit grace and
// was force-exited: "A worker process has failed to exit gracefully". Its
// native calls are no-ops in Jest anyway. A suite that asserts on Sentry mocks
// it itself, and that jest.mock replaces this one. `sentryStub.test.ts` fails
// when the stub stops being used, or src/ uses a name the stub lacks.
jest.mock('@sentry/react-native', () => ({
  init: jest.fn(),
  wrap: jest.fn(component => component),
  captureException: jest.fn(),
  captureMessage: jest.fn(),
  addBreadcrumb: jest.fn(),
  setUser: jest.fn(),
  setContext: jest.fn(),
  startInactiveSpan: jest.fn(() => ({ end: jest.fn() })),
  getClient: jest.fn(() => undefined),
  mobileReplayIntegration: jest.fn(() => ({ name: 'MobileReplay' })),
}));

// react-native-config — stub with empty config for tests
jest.mock('react-native-config', () => ({ Config: {} }));

// react-native-localize — reads the device locale through a TurboModule, which
// is not registered in the Jest runtime, so importing it throws
// "RNLocalize could not be found" and takes the whole suite down with it.
//
// This is not niche: src/i18n imports it, and i18n is reachable from apiClient,
// so any component that ends up touching the API client transitively needs this
// mock. Returning a fixed en-US locale keeps translation output deterministic.
jest.mock('react-native-localize', () => ({
  getLocales: () => [{ countryCode: 'US', languageTag: 'en-US', languageCode: 'en', isRTL: false }],
  findBestLanguageTag: () => ({ languageTag: 'en-US', isRTL: false }),
  getNumberFormatSettings: () => ({ decimalSeparator: '.', groupingSeparator: ',' }),
  getCalendar: () => 'gregorian',
  getCountry: () => 'US',
  getCurrencies: () => ['TND'],
  getTemperatureUnit: () => 'celsius',
  getTimeZone: () => 'Africa/Tunis',
  uses24HourClock: () => true,
  usesMetricSystem: () => true,
  usesAutoDateAndTime: () => true,
  usesAutoTimeZone: () => true,
  addEventListener: () => ({ remove: () => {} }),
  removeEventListener: () => {},
}));

// Vector icons — handled by moduleNameMapper in jest config
// (maps @react-native-vector-icons/* to jest.vectorIconsStub.js)

// ---------------------------------------------------------------------------
// i18next — real instance, English resources.
//
// Components call useTranslation(); without an initialised instance react-i18next
// warns NO_I18NEXT_INSTANCE and t() returns the raw key, which breaks any test
// asserting on visible text. Initialising here (rather than mocking t) means
// tests exercise the real translation path and catch missing/renamed keys.
// ---------------------------------------------------------------------------
const i18next = require('i18next');
const { initReactI18next } = require('react-i18next');
const enTranslations = require('./src/i18n/locales/en.json');

i18next.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  resources: { en: { translation: enTranslations } },
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});
