import { configureStore } from '@reduxjs/toolkit';
import Geolocation from '@react-native-community/geolocation';
import { Platform } from 'react-native';
import { check, checkMultiple, request, requestMultiple } from 'react-native-permissions';

import { getLastKnownLocation, isLocationEnabled } from '@/native/LastKnownLocation';
import { resetInFlightPositionRequestForTests } from '@/services/location/getCurrentPositionOnce';

import locationReducer, { checkPermissionAsync, requestLocationAsync } from '../locationSlice';

/**
 * `requestLocationAsync` must issue exactly ONE getCurrentPosition call.
 *
 * PlayServicesLocationManager stores the single-shot LocationCallback in one
 * shared instance field and, inside the callback, unregisters via that field
 * instead of via `this`. Two overlapping calls register two callbacks against
 * that one slot: the first delivery nulls the field, the second calls
 * removeLocationUpdates(null), and Play Services throws
 * `NullPointerException: Listener must not be null` on the main thread. The
 * process dies, the task disappears, and Android surfaces whatever was behind
 * it — for a Play Store install, the Play Store itself.
 *
 * That crash shipped in release 70. It was reachable only on a fresh install:
 * both calls first await getLastLocation(), so once Play Services holds a fix
 * newer than `maximumAge` both return early without registering anything. Tap
 * the button the instant the prompt appears on a first run and there is no such
 * fix, both register, and the first GPS report kills the app.
 *
 * The first assertion below is the whole point of this file. If someone
 * reintroduces a "fast tier plus accurate tier" pair — in parallel or in
 * sequence, which is equally unsafe because this path ignores `timeout` and
 * cannot cancel a pending request — it fails.
 */

jest.mock('react-native-permissions', () => ({
  request: jest.fn(),
  check: jest.fn(),
  checkLocationAccuracy: jest.fn(async () => 'full'),
  checkMultiple: jest.fn(),
  requestMultiple: jest.fn(),
  PERMISSIONS: {
    ANDROID: {
      ACCESS_FINE_LOCATION: 'android.permission.ACCESS_FINE_LOCATION',
      ACCESS_COARSE_LOCATION: 'android.permission.ACCESS_COARSE_LOCATION',
    },
    IOS: { LOCATION_WHEN_IN_USE: 'ios.permission.LOCATION_WHEN_IN_USE' },
  },
  RESULTS: {
    GRANTED: 'granted',
    DENIED: 'denied',
    BLOCKED: 'blocked',
    UNAVAILABLE: 'unavailable',
    LIMITED: 'limited',
  },
}));

jest.mock('@react-native-community/geolocation', () => ({
  __esModule: true,
  default: {
    setRNConfiguration: jest.fn(),
    getCurrentPosition: jest.fn(),
    requestAuthorization: jest.fn(),
  },
}));

jest.mock('@/native/LastKnownLocation', () => ({
  getLastKnownLocation: jest.fn(),
  // Android answers; iOS (no such method) and a native failure answer null.
  isLocationEnabled: jest.fn(async () => true),
}));

jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const mockRequest = request as jest.MockedFunction<typeof request>;
const mockGetCurrentPosition = Geolocation.getCurrentPosition as jest.MockedFunction<
  typeof Geolocation.getCurrentPosition
>;
const mockGetLastKnownLocation = getLastKnownLocation as jest.MockedFunction<
  typeof getLastKnownLocation
>;

type SuccessFn = Parameters<typeof Geolocation.getCurrentPosition>[0];
type ErrorFn = NonNullable<Parameters<typeof Geolocation.getCurrentPosition>[1]>;

/**
 * Lets the thunk run up to the native call: permission, accuracy, cache. A
 * count of hops tied to today's awaits broke when the permission read gained one.
 */
const settle = async (): Promise<void> => {
  for (let hop = 0; hop < 20; hop += 1) await Promise.resolve();
};

const makeStore = () => configureStore({ reducer: { location: locationReducer } });

const position = (latitude: number, longitude: number, accuracy = 12) =>
  ({ coords: { latitude, longitude, accuracy } }) as unknown as Parameters<SuccessFn>[0];

/** Grants permission and reports no usable native cache — the fresh-install state. */
const arrangeFreshInstall = (): void => {
  jest.mocked(check).mockResolvedValue('denied' as Awaited<ReturnType<typeof check>>);
  mockRequest.mockResolvedValue('granted' as Awaited<ReturnType<typeof request>>);
  mockGetLastKnownLocation.mockResolvedValue(null);
};

/** Captures the callbacks handed to the single getCurrentPosition call. */
const captureCallbacks = (): { success: () => SuccessFn; error: () => ErrorFn } => ({
  success: () => mockGetCurrentPosition.mock.calls[0]?.[0] as SuccessFn,
  error: () => mockGetCurrentPosition.mock.calls[0]?.[1] as ErrorFn,
});

describe('requestLocationAsync issues a single position request', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // getCurrentPositionOnce keeps its in-flight request in module scope, because
    // the native constraint it guards is process-wide. Tests that leave a
    // request pending would otherwise have the next test JOIN it instead of
    // issuing its own call.
    resetInFlightPositionRequestForTests();
    // clearAllMocks keeps implementations: a test that changes these must not
    // hand its answer to the next one.
    jest.mocked(check).mockReset();
    jest.mocked(isLocationEnabled).mockReset().mockResolvedValue(true);
  });

  it('calls getCurrentPosition exactly once', async () => {
    arrangeFreshInstall();
    // Never calls back: the thunk stays pending, which is exactly the window in
    // which the old code had two callbacks registered at the same time.
    mockGetCurrentPosition.mockImplementation(() => undefined);
    const store = makeStore();

    const pending = store.dispatch(requestLocationAsync());
    await settle();

    expect(mockGetCurrentPosition).toHaveBeenCalledTimes(1);

    // Settle the request before the test ends. Left pending, its 30 s timeout
    // outlives the test and fails a single-worker Jest run after teardown.
    captureCallbacks().success()(position(36.8008, 10.1817));
    await pending;
    expect(mockGetCurrentPosition).toHaveBeenCalledTimes(1);
  });

  it('does not request a position at all when the native cache is fresh', async () => {
    mockRequest.mockResolvedValue('granted' as Awaited<ReturnType<typeof request>>);
    mockGetLastKnownLocation.mockResolvedValue({
      latitude: 35.7667,
      longitude: 10.6004,
      accuracy: 20,
      timestamp: Date.now(),
    });
    const store = makeStore();

    const action = await store.dispatch(requestLocationAsync());

    expect(mockGetCurrentPosition).not.toHaveBeenCalled();
    expect(requestLocationAsync.fulfilled.match(action)).toBe(true);
  });

  it('says location is off for the whole phone, and asks Play Services for nothing', async () => {
    arrangeFreshInstall();
    jest.mocked(isLocationEnabled).mockResolvedValueOnce(false);
    const store = makeStore();

    const action = await store.dispatch(requestLocationAsync());

    // A request now would only wait out its timeout for a fix that cannot come.
    expect(mockGetCurrentPosition).not.toHaveBeenCalled();
    expect(requestLocationAsync.rejected.match(action)).toBe(true);
    expect(store.getState().location.error).toBe('locationServicesOff');
    // The permission is granted: services off is not a refusal.
    expect(store.getState().location.permissionStatus).toBe('granted');
  });

  it('says location is off when it is turned off during the search', async () => {
    arrangeFreshInstall();
    // On at the start; the native request then ends at once (code 2).
    jest.mocked(isLocationEnabled).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const cb = captureCallbacks();
    mockGetCurrentPosition.mockImplementation(() => undefined);
    const store = makeStore();

    const pending = store.dispatch(requestLocationAsync());
    await settle();
    cb.error()({ code: 2, message: 'Location is turned off' } as never);
    await pending;

    expect(mockGetCurrentPosition).toHaveBeenCalledTimes(1);
    expect(store.getState().location.error).toBe('locationServicesOff');
  });

  it('still uses a fresh native cache while location is off', async () => {
    arrangeFreshInstall();
    jest.mocked(isLocationEnabled).mockResolvedValueOnce(false);
    mockGetLastKnownLocation.mockResolvedValue({
      latitude: 35.7667,
      longitude: 10.6004,
      accuracy: 20,
      timestamp: Date.now(),
    });
    const store = makeStore();

    const action = await store.dispatch(requestLocationAsync());

    expect(requestLocationAsync.fulfilled.match(action)).toBe(true);
    expect(mockGetCurrentPosition).not.toHaveBeenCalled();
  });

  it('tries for a fix when it cannot tell whether location is on (iOS, a native failure)', async () => {
    arrangeFreshInstall();
    jest.mocked(isLocationEnabled).mockResolvedValueOnce(null);
    mockGetCurrentPosition.mockImplementation(() => undefined);
    const cb = captureCallbacks();
    const store = makeStore();

    const pending = store.dispatch(requestLocationAsync());
    await settle();
    cb.success()(position(36.8065, 10.1815));
    await pending;

    expect(mockGetCurrentPosition).toHaveBeenCalledTimes(1);
  });

  it('tells a restricted location (iOS parental controls) apart from a refusal, without prompting', async () => {
    jest.mocked(check).mockResolvedValue('unavailable' as Awaited<ReturnType<typeof check>>);
    const store = makeStore();

    await store.dispatch(requestLocationAsync());

    expect(mockRequest).not.toHaveBeenCalled();
    expect(mockGetCurrentPosition).not.toHaveBeenCalled();
    expect(store.getState().location.permissionStatus).toBe('restricted');
    expect(store.getState().location.error).toBe('permissionRestricted');
  });

  it('reads a refusal as blocked when it needs the settings', async () => {
    jest.mocked(check).mockResolvedValue('blocked' as Awaited<ReturnType<typeof check>>);
    const store = makeStore();

    await store.dispatch(requestLocationAsync());

    expect(mockRequest).not.toHaveBeenCalled();
    expect(store.getState().location.permissionStatus).toBe('blocked');
    expect(store.getState().location.error).toBe('permissionNotGranted');
  });

  it('does not request a position when permission is refused', async () => {
    mockRequest.mockResolvedValue('denied' as Awaited<ReturnType<typeof request>>);
    const store = makeStore();

    await store.dispatch(requestLocationAsync());

    // Asking the fused provider without permission throws SecurityException in
    // the native module, so the guard has to come first.
    expect(mockGetCurrentPosition).not.toHaveBeenCalled();
    expect(store.getState().location.permissionStatus).toBe('denied');
  });

  it('resolves with the reported coordinates', async () => {
    arrangeFreshInstall();
    const cb = captureCallbacks();
    mockGetCurrentPosition.mockImplementation(() => undefined);
    const store = makeStore();

    const pending = store.dispatch(requestLocationAsync());
    await settle();
    cb.success()(position(36.8065, 10.1815));
    await pending;

    expect(store.getState().location.coordinates).toEqual({
      latitude: 36.8065,
      longitude: 10.1815,
    });
    expect(store.getState().location.source).toBe('gps');
  });

  it('browses with the Android approximate grant: nearby offers need no door', async () => {
    arrangeFreshInstall();
    jest
      .spyOn(Platform, 'select')
      .mockImplementation(
        (spec: Record<string, unknown>) =>
          ('android' in spec ? spec['android'] : spec['default']) as never,
      );
    // Not asked yet, then the user picks Approximate. FINE asked alone is what
    // the old code did.
    jest.mocked(checkMultiple).mockResolvedValue({
      'android.permission.ACCESS_FINE_LOCATION': 'denied',
      'android.permission.ACCESS_COARSE_LOCATION': 'denied',
    } as never);
    mockRequest.mockResolvedValue('denied' as Awaited<ReturnType<typeof request>>);
    jest.mocked(requestMultiple).mockResolvedValue({
      'android.permission.ACCESS_FINE_LOCATION': 'denied',
      'android.permission.ACCESS_COARSE_LOCATION': 'granted',
    } as never);
    const cb = captureCallbacks();
    mockGetCurrentPosition.mockImplementation(() => undefined);
    const store = makeStore();

    const pending = store.dispatch(requestLocationAsync());
    await settle();
    cb.success()(position(36.8065, 10.1815));
    await pending;

    expect(store.getState().location.coordinates).toEqual({
      latitude: 36.8065,
      longitude: 10.1815,
    });
    jest.restoreAllMocks();
  });

  it('does not ask again over an approximate grant: checkout asks to upgrade, on a tap', async () => {
    arrangeFreshInstall();
    jest
      .spyOn(Platform, 'select')
      .mockImplementation(
        (spec: Record<string, unknown>) =>
          ('android' in spec ? spec['android'] : spec['default']) as never,
      );
    jest.mocked(checkMultiple).mockResolvedValue({
      'android.permission.ACCESS_FINE_LOCATION': 'denied',
      'android.permission.ACCESS_COARSE_LOCATION': 'granted',
    } as never);
    const cb = captureCallbacks();
    mockGetCurrentPosition.mockImplementation(() => undefined);
    const store = makeStore();

    const pending = store.dispatch(requestLocationAsync());
    await settle();
    cb.success()(position(36.8065, 10.1815));
    await pending;

    expect(requestMultiple).not.toHaveBeenCalled();
    expect(mockRequest).not.toHaveBeenCalled();
    expect(store.getState().location.permissionStatus).toBe('granted');
    jest.restoreAllMocks();
  });

  it('does not ask on iOS once granted', async () => {
    arrangeFreshInstall();
    jest.mocked(check).mockResolvedValue('granted' as Awaited<ReturnType<typeof check>>);
    mockGetLastKnownLocation.mockResolvedValue({
      latitude: 35.7667,
      longitude: 10.6004,
      accuracy: 20,
      timestamp: Date.now(),
    });
    const store = makeStore();

    await store.dispatch(requestLocationAsync());

    expect(mockRequest).not.toHaveBeenCalled();
    expect(store.getState().location.permissionStatus).toBe('granted');
  });

  it('surfaces a translatable error code when the provider fails', async () => {
    arrangeFreshInstall();
    const cb = captureCallbacks();
    mockGetCurrentPosition.mockImplementation(() => undefined);
    const store = makeStore();

    const pending = store.dispatch(requestLocationAsync());
    await settle();
    cb.error()({ code: 3, message: 'GPS_UNAVAILABLE' } as Parameters<ErrorFn>[0]);
    await pending;

    // The native message must never reach the UI: state carries a code, and
    // the screen renders t('location.errors.timeout') in the current language.
    const { error } = store.getState().location;
    expect(error).toBe('timeout');
    expect(error).not.toContain('GPS_UNAVAILABLE');
  });

  it.each([
    [1, 'permissionDenied'],
    [2, 'positionUnavailable'],
    [3, 'timeout'],
    [99, 'unknown'],
  ] as const)('maps geolocation error code %i to the %s error code', async (code, expected) => {
    arrangeFreshInstall();
    const cb = captureCallbacks();
    mockGetCurrentPosition.mockImplementation(() => undefined);
    const store = makeStore();

    const pending = store.dispatch(requestLocationAsync());
    await settle();
    cb.error()({ code, message: 'native text' } as Parameters<ErrorFn>[0]);
    await pending;

    expect(store.getState().location.error).toBe(expected);
  });

  it('marks location refused when the fix is refused after the permission read granted', async () => {
    // Revoked between the permission read and the fix: the app must not keep
    // believing it has location, or it never asks again.
    arrangeFreshInstall();
    const cb = captureCallbacks();
    mockGetCurrentPosition.mockImplementation(() => undefined);
    const store = makeStore();

    const pending = store.dispatch(requestLocationAsync());
    await settle();
    cb.error()({ code: 1, message: 'revoked' } as Parameters<ErrorFn>[0]);
    await pending;

    expect(store.getState().location.error).toBe('permissionDenied');
    expect(store.getState().location.permissionStatus).toBe('denied');
  });

  it('reports a refused permission prompt as permissionNotGranted', async () => {
    arrangeFreshInstall();
    mockRequest.mockResolvedValue('denied' as Awaited<ReturnType<typeof request>>);
    const store = makeStore();

    await store.dispatch(requestLocationAsync());

    expect(store.getState().location.error).toBe('permissionNotGranted');
    expect(store.getState().location.permissionStatus).toBe('denied');
  });

  it('ignores a second delivery for the same request', async () => {
    arrangeFreshInstall();
    const cb = captureCallbacks();
    mockGetCurrentPosition.mockImplementation(() => undefined);
    const store = makeStore();

    const pending = store.dispatch(requestLocationAsync());
    await settle();
    cb.success()(position(36.8065, 10.1815));
    await pending;

    // Play Services delivered twice is what caused the crash in the first
    // place. A late second delivery, or a late error, must be inert rather
    // than re-settling the thunk or wiping the coordinates we already stored.
    cb.success()(position(0, 0));
    cb.error()({ code: 1, message: 'late failure' } as Parameters<ErrorFn>[0]);

    expect(store.getState().location.coordinates).toEqual({
      latitude: 36.8065,
      longitude: 10.1815,
    });
    expect(store.getState().location.error).toBeNull();
  });
});

describe('requestLocationAsync timeout', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // getCurrentPositionOnce keeps its in-flight request in module scope, because
    // the native constraint it guards is process-wide. Tests that leave a
    // request pending would otherwise have the next test JOIN it instead of
    // issuing its own call.
    resetInFlightPositionRequestForTests();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('gives up rather than hanging forever when no fix ever arrives', async () => {
    arrangeFreshInstall();
    mockGetCurrentPosition.mockImplementation(() => undefined);
    const store = makeStore();

    const pending = store.dispatch(requestLocationAsync());
    // Let the permission + native-cache awaits drain before the timer matters.
    await settle();

    jest.advanceTimersByTime(30_000);
    const action = await pending;

    // The Play Services path ignores the `timeout` option entirely, so without
    // a JS-side timer the user sits on a spinner indefinitely — indoors, that
    // is the normal case, not an edge case.
    expect(requestLocationAsync.rejected.match(action)).toBe(true);
    expect(store.getState().location.isLoading).toBe(false);
    expect(store.getState().location.error).toBe('timeout');
  });
});

describe('checkPermissionAsync', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest
      .spyOn(Platform, 'select')
      .mockImplementation(
        (spec: Record<string, unknown>) =>
          ('android' in spec ? spec['android'] : spec['default']) as never,
      );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    ['precise', 'granted', 'granted', 'granted'],
    ['approximate (Android 12+ "Approximate")', 'denied', 'granted', 'granted'],
    ['not asked yet', 'denied', 'denied', 'denied'],
    ['blocked', 'blocked', 'blocked', 'blocked'],
    ['restricted (a managed device)', 'unavailable', 'unavailable', 'restricted'],
  ] as const)('reads %s on Android as %s', async (_label, fine, coarse, expected) => {
    jest.mocked(checkMultiple).mockResolvedValue({
      'android.permission.ACCESS_FINE_LOCATION': fine,
      'android.permission.ACCESS_COARSE_LOCATION': coarse,
    } as never);
    const store = makeStore();

    await store.dispatch(checkPermissionAsync());

    expect(store.getState().location.permissionStatus).toBe(expected);
    // Reading never prompts.
    expect(requestMultiple).not.toHaveBeenCalled();
  });
});
