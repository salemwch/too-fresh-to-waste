import Geolocation from '@react-native-community/geolocation';

import {
  NATIVE_GRACE_MS,
  getCurrentPositionOnce,
  resetInFlightPositionRequestForTests,
  type PositionFixError,
} from '../getCurrentPositionOnce';

/**
 * These tests protect a native invariant, not a UX nicety.
 *
 * Unpatched, PlayServicesLocationManager keeps the single-shot LocationCallback
 * in ONE shared instance field and unregisters via that field. Two overlapping
 * single-shot requests crash the process (`Listener must not be null`), which
 * shipped in release 70. The library patch makes each request remove itself
 * and honour `timeout`; that Java is not reachable from Jest, so what is pinned
 * here is the JS half: one native call at a time, `timeout` handed to native,
 * and a slot that can never strand the app with no location at all.
 */

jest.mock('@react-native-community/geolocation', () => ({
  __esModule: true,
  default: {
    setRNConfiguration: jest.fn(),
    getCurrentPosition: jest.fn(),
    requestAuthorization: jest.fn(),
  },
}));

jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const mockGetCurrentPosition = Geolocation.getCurrentPosition as jest.MockedFunction<
  typeof Geolocation.getCurrentPosition
>;

type SuccessFn = Parameters<typeof Geolocation.getCurrentPosition>[0];
type ErrorFn = NonNullable<Parameters<typeof Geolocation.getCurrentPosition>[1]>;
type OptionsArg = NonNullable<Parameters<typeof Geolocation.getCurrentPosition>[2]>;

const position = (latitude: number, longitude: number, accuracy = 12) =>
  ({ coords: { latitude, longitude, accuracy } }) as unknown as Parameters<SuccessFn>[0];

const nativeError = (code: number, message: string) =>
  ({ code, message }) as Parameters<ErrorFn>[0];

/** Callbacks and options handed to the Nth native call (0-indexed). */
const callArgs = (n: number) => ({
  success: mockGetCurrentPosition.mock.calls[n]?.[0] as SuccessFn,
  error: mockGetCurrentPosition.mock.calls[n]?.[1] as ErrorFn,
  options: mockGetCurrentPosition.mock.calls[n]?.[2] as OptionsArg,
});

describe('getCurrentPositionOnce', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetInFlightPositionRequestForTests();
    // Never calls back unless a test drives the captured callback, so requests
    // stay in flight and overlap on purpose.
    mockGetCurrentPosition.mockImplementation(() => undefined);
  });

  it('issues one native request for two concurrent callers', async () => {
    const first = getCurrentPositionOnce();
    const second = getCurrentPositionOnce();

    // This is the crash condition. Two native calls here means the process dies
    // as soon as Play Services delivers a fix.
    expect(mockGetCurrentPosition).toHaveBeenCalledTimes(1);

    callArgs(0).success(position(36.8065, 10.1815));
    await expect(first).resolves.toBeDefined();
    await expect(second).resolves.toBeDefined();
  });

  it('gives every joined caller the same fix', async () => {
    const first = getCurrentPositionOnce();
    const second = getCurrentPositionOnce();
    const third = getCurrentPositionOnce();

    callArgs(0).success(position(36.8065, 10.1815, 8));

    const expected = { latitude: 36.8065, longitude: 10.1815, accuracy: 8 };
    await expect(first).resolves.toEqual(expected);
    await expect(second).resolves.toEqual(expected);
    await expect(third).resolves.toEqual(expected);
  });

  it('gives every joined caller the same failure', async () => {
    const first = getCurrentPositionOnce();
    const second = getCurrentPositionOnce();

    callArgs(0).error(nativeError(2, 'position unavailable'));

    // A joined caller must not be left hanging when the request it joined
    // fails, and must see a reason it can branch on.
    await expect(first).rejects.toMatchObject({ code: 2 });
    await expect(second).rejects.toMatchObject({ code: 2 });
  });

  it("ignores the joining caller's options, using the first caller's", async () => {
    const first = getCurrentPositionOnce({ enableHighAccuracy: true, timeoutMs: 30_000 });
    const second = getCurrentPositionOnce({ enableHighAccuracy: false, timeoutMs: 1_000 });

    // Documented trade-off: a joined caller gets a fix acquired under someone
    // else's settings. Asserted so the behaviour is a decision, not a surprise.
    expect(callArgs(0).options.enableHighAccuracy).toBe(true);
    expect(mockGetCurrentPosition).toHaveBeenCalledTimes(1);

    callArgs(0).success(position(1, 2));
    await first;
    await second;
  });

  it('allows a new native request once the previous one has resolved', async () => {
    const first = getCurrentPositionOnce();
    callArgs(0).success(position(36.8, 10.1));
    await first;

    const second = getCurrentPositionOnce();
    await Promise.resolve();

    // The guard is scoped to in-flight requests only. A permanent lock would
    // mean the app never gets a position again after the first one.
    expect(mockGetCurrentPosition).toHaveBeenCalledTimes(2);

    // Complete the second request too. Left pending, its 30 s timeout outlives
    // the test and fails a single-worker Jest run after teardown.
    callArgs(1).success(position(36.8, 10.1));
    await second;
  });

  it('allows a new native request after the previous one failed', async () => {
    const first = getCurrentPositionOnce();
    callArgs(0).error(nativeError(3, 'timeout'));
    await expect(first).rejects.toMatchObject({ code: 3 });

    const second = getCurrentPositionOnce();
    await Promise.resolve();

    // Leaking the in-flight slot on the failure path would dead-end every
    // future location request in the app — the driver heartbeat included.
    expect(mockGetCurrentPosition).toHaveBeenCalledTimes(2);

    // Complete the second request too, for the same reason as the test above.
    callArgs(1).success(position(36.8, 10.1));
    await second;
  });

  it('frees the slot when the location is unavailable (location services off)', async () => {
    const first = getCurrentPositionOnce();
    callArgs(0).error(nativeError(2, 'Location not available (FusedLocationProvider/settings).'));
    await expect(first).rejects.toMatchObject({ code: 2 });

    const second = getCurrentPositionOnce();
    await Promise.resolve();
    expect(mockGetCurrentPosition).toHaveBeenCalledTimes(2);

    callArgs(1).success(position(36.8, 10.1));
    await expect(second).resolves.toMatchObject({ latitude: 36.8 });
  });

  it('starts one native request per call when calls come one after another', async () => {
    for (let n = 0; n < 3; n += 1) {
      const pending = getCurrentPositionOnce();
      callArgs(n).success(position(36.8 + n, 10.1));
      await expect(pending).resolves.toMatchObject({ latitude: 36.8 + n });
    }
    expect(mockGetCurrentPosition).toHaveBeenCalledTimes(3);
  });

  it('is inert when the native layer delivers twice', async () => {
    const first = getCurrentPositionOnce();

    callArgs(0).success(position(36.8065, 10.1815));
    await expect(first).resolves.toMatchObject({ latitude: 36.8065 });

    // Double delivery is the exact native behaviour behind the release-70
    // crash. A second delivery, or a late error, must not re-settle a promise
    // that already resolved.
    expect(() => {
      callArgs(0).success(position(0, 0));
      callArgs(0).error(nativeError(1, 'late'));
    }).not.toThrow();

    await expect(first).resolves.toMatchObject({ latitude: 36.8065 });
  });

  it('rejects with a native-shaped error, never a raw Error', async () => {
    const pending = getCurrentPositionOnce();
    callArgs(0).error(nativeError(1, 'permission denied'));

    // Callers branch on `code`; an Error instance would force instanceof
    // checks and lose the code entirely.
    const failure: unknown = await pending.catch((e: unknown) => e);
    expect(failure).not.toBeInstanceOf(Error);
    expect(failure as PositionFixError).toEqual({ code: 1, message: 'permission denied' });
  });
});

describe('getCurrentPositionOnce timeout', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetInFlightPositionRequestForTests();
    mockGetCurrentPosition.mockImplementation(() => undefined);
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('rejects with code 3 when no fix ever arrives', async () => {
    const pending = getCurrentPositionOnce({ timeoutMs: 15_000 });

    jest.advanceTimersByTime(15_000);

    // The Play Services path ignores its own `timeout` option, so without this
    // the caller waits forever — indoors that is the normal case.
    await expect(pending).rejects.toMatchObject({ code: 3 });
  });

  it('keeps the native request after a timeout, so a retry joins it instead of adding one', async () => {
    const pending = getCurrentPositionOnce({ timeoutMs: 15_000 });
    jest.advanceTimersByTime(15_000);
    await expect(pending).rejects.toMatchObject({ code: 3 });

    // "Try again": Play Services still holds the first callback (it has no
    // cancel), so a second registration here is the crash.
    const retry = getCurrentPositionOnce({ timeoutMs: 15_000 });
    await Promise.resolve();
    expect(mockGetCurrentPosition).toHaveBeenCalledTimes(1);

    // The first request's fix, whenever it comes, answers the retry.
    callArgs(0).success(position(36.81, 10.18));
    await expect(retry).resolves.toMatchObject({ latitude: 36.81 });
  });

  it('times out each caller on its own clock while they share one native request', async () => {
    const patient = getCurrentPositionOnce({ timeoutMs: 30_000 });
    const hurried = getCurrentPositionOnce({ timeoutMs: 5_000 });

    jest.advanceTimersByTime(5_000);
    await expect(hurried).rejects.toMatchObject({ code: 3 });

    callArgs(0).success(position(36.8, 10.1));
    await expect(patient).resolves.toMatchObject({ latitude: 36.8 });
    expect(mockGetCurrentPosition).toHaveBeenCalledTimes(1);
  });

  it('frees the slot once the timed-out request finally answers', async () => {
    const pending = getCurrentPositionOnce({ timeoutMs: 15_000 });
    jest.advanceTimersByTime(15_000);
    await expect(pending).rejects.toMatchObject({ code: 3 });

    callArgs(0).success(position(36.8, 10.1));
    await Promise.resolve();
    await Promise.resolve();

    void getCurrentPositionOnce({ timeoutMs: 15_000 }).catch(() => undefined);
    await Promise.resolve();
    expect(mockGetCurrentPosition).toHaveBeenCalledTimes(2);
  });

  it('hands its timeout to native, which stops the request there', () => {
    void getCurrentPositionOnce({ timeoutMs: 15_000 }).catch(() => undefined);

    // Unpatched Play Services never read this. The patch stops the request at
    // it, which is what lets the slot free itself after a timeout.
    expect(callArgs(0).options.timeout).toBe(15_000);
  });

  it('answers a retry with the native timeout of the request it joined', async () => {
    const pending = getCurrentPositionOnce({ timeoutMs: 15_000 });
    jest.advanceTimersByTime(15_000);
    await expect(pending).rejects.toMatchObject({ code: 3 });
    const retry = getCurrentPositionOnce({ timeoutMs: 15_000 });

    // Native gives up a moment after the JS timer: the retry hears that, not a
    // second registration, and the next call starts afresh.
    callArgs(0).error(nativeError(3, 'Location request timed out (FusedLocationProvider).'));
    await expect(retry).rejects.toMatchObject({ code: 3 });
    expect(mockGetCurrentPosition).toHaveBeenCalledTimes(1);

    void getCurrentPositionOnce({ timeoutMs: 15_000 }).catch(() => undefined);
    await Promise.resolve();
    expect(mockGetCurrentPosition).toHaveBeenCalledTimes(2);
  });

  it('releases the slot when native never answers, instead of holding it forever', async () => {
    const pending = getCurrentPositionOnce({ timeoutMs: 15_000 });
    jest.advanceTimersByTime(15_000);
    await expect(pending).rejects.toMatchObject({ code: 3 });

    // Inside the grace a retry still joins the request native may answer.
    jest.advanceTimersByTime(NATIVE_GRACE_MS - 1);
    void getCurrentPositionOnce({ timeoutMs: 15_000 }).catch(() => undefined);
    expect(mockGetCurrentPosition).toHaveBeenCalledTimes(1);

    // Past it, the request is presumed lost (an unpatched binary, a dropped
    // callback) and the next caller gets a request of its own.
    jest.advanceTimersByTime(1);
    void getCurrentPositionOnce({ timeoutMs: 15_000 }).catch(() => undefined);
    expect(mockGetCurrentPosition).toHaveBeenCalledTimes(2);
  });

  it('lets a late answer from a released request neither settle nor free the newer one', async () => {
    void getCurrentPositionOnce({ timeoutMs: 15_000 }).catch(() => undefined);
    jest.advanceTimersByTime(15_000 + NATIVE_GRACE_MS);

    const newer = getCurrentPositionOnce({ timeoutMs: 15_000 });
    expect(mockGetCurrentPosition).toHaveBeenCalledTimes(2);

    // The old request finally answers, with a stale place.
    callArgs(0).success(position(1, 1));
    await Promise.resolve();
    await Promise.resolve();

    // A caller now still joins the newer request; nothing new starts.
    const joined = getCurrentPositionOnce({ timeoutMs: 15_000 });
    expect(mockGetCurrentPosition).toHaveBeenCalledTimes(2);

    callArgs(1).success(position(36.8, 10.1));
    await expect(newer).resolves.toMatchObject({ latitude: 36.8 });
    await expect(joined).resolves.toMatchObject({ latitude: 36.8 });
  });

  it('does not fire the timeout after a fix has arrived', async () => {
    const pending = getCurrentPositionOnce({ timeoutMs: 15_000 });

    callArgs(0).success(position(36.8, 10.1));
    await expect(pending).resolves.toMatchObject({ latitude: 36.8 });

    // An uncleared timer would reject an already-resolved promise — harmless
    // here, but it would also keep the JS timer alive and, in a heartbeat that
    // runs every 30s, accumulate one stray timer per tick.
    expect(() => jest.advanceTimersByTime(60_000)).not.toThrow();
    await expect(pending).resolves.toMatchObject({ latitude: 36.8 });
  });
});
