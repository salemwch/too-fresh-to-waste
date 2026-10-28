/**
 * The delivery point never waits on GPS: the map has a centre at once, the
 * user can always set the point, and every way GPS can fail ends in a state
 * the screen can word and act on - never in "locating" forever.
 */

import { act, renderHook, waitFor } from '@testing-library/react-native';
import { AppState, Linking, Platform } from 'react-native';
import { openSettings } from 'react-native-permissions';

import { isLocationEnabled } from '@/native/LastKnownLocation';
import { getCurrentPositionOnce } from '@/services/location/getCurrentPositionOnce';
import {
  checkLocationAccess,
  requestLocationAccess,
  requestPreciseAccess,
  type LocationAccess,
} from '@/services/location/locationPermission';

import type { PositionFix } from '@/services/location/getCurrentPositionOnce';

import { useDeliveryPoint } from '../useDeliveryPoint';

import type { LatLng } from '../useDeliveryPoint';
import type { AppStateStatus } from 'react-native';

jest.mock('react-native-permissions', () => ({
  ...jest.requireActual('react-native-permissions/mock'),
  openSettings: jest.fn(async () => undefined),
}));

// The platform mapping is locationPermission.test.ts; here only its answers
// matter. `recheckedNext` stays real: it is the rule under test on return.
jest.mock('@/services/location/locationPermission', () => ({
  ...jest.requireActual('@/services/location/locationPermission'),
  checkLocationAccess: jest.fn(),
  requestLocationAccess: jest.fn(),
  requestPreciseAccess: jest.fn(),
}));

jest.mock('@/native/LastKnownLocation', () => ({
  isLocationEnabled: jest.fn(),
}));

jest.mock('@/services/location/getCurrentPositionOnce', () => ({
  getCurrentPositionOnce: jest.fn(),
}));

const checkMock = checkLocationAccess as jest.MockedFunction<typeof checkLocationAccess>;
const requestMock = requestLocationAccess as jest.MockedFunction<typeof requestLocationAccess>;
const preciseMock = requestPreciseAccess as jest.MockedFunction<typeof requestPreciseAccess>;
const enabledMock = isLocationEnabled as jest.MockedFunction<typeof isLocationEnabled>;

/** Platform.select answers as Android (the mapping's own platform switch). */
const onAndroid = () =>
  jest
    .spyOn(Platform, 'select')
    .mockImplementation(
      (spec: Record<string, unknown>) =>
        ('android' in spec ? spec['android'] : spec['default']) as never,
    );

const PRECISE: LocationAccess = { grant: 'precise', next: 'none' };
const ASKABLE: LocationAccess = { grant: 'none', next: 'ask' };
const BLOCKED: LocationAccess = { grant: 'none', next: 'settings' };
const RESTRICTED: LocationAccess = { grant: 'none', next: 'none' };
const APPROXIMATE: LocationAccess = { grant: 'approximate', next: 'ask' };
const APPROXIMATE_IN_SETTINGS: LocationAccess = { grant: 'approximate', next: 'settings' };
const fixMock = getCurrentPositionOnce as jest.MockedFunction<typeof getCurrentPositionOnce>;

const START: LatLng = { lat: 36.8065, lng: 10.1815 };
const HOME: PositionFix = { latitude: 36.8278, longitude: 10.1817, accuracy: 12 };
const DOOR: LatLng = { lat: 36.81, lng: 10.19 };

const never = <T>() => new Promise<T>(() => undefined);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => {
    resolve = r;
  });
  return { promise, resolve };
}

const renderActive = (active = true) =>
  renderHook(({ on }: { on: boolean }) => useDeliveryPoint(on, START), {
    initialProps: { on: active },
  });

/**
 * Every test owns AppState: the hook listens while location is refused.
 * 'change' is a return to the app; 'focus' (Android) also fires when the
 * notification shade closes, with no pause. A removed listener stops firing.
 */
let appStateListeners: Array<(state: AppStateStatus) => void> = [];
let focusListeners: Array<(state: AppStateStatus) => void> = [];
const comeBack = async () => {
  await act(async () => {
    appStateListeners.forEach(listener => listener('active'));
  });
};

beforeEach(() => {
  appStateListeners = [];
  focusListeners = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((type, listener) => {
    const list = type === 'focus' ? focusListeners : appStateListeners;
    list.push(listener as (state: AppStateStatus) => void);
    return {
      remove: jest.fn(() => {
        const at = list.indexOf(listener as (state: AppStateStatus) => void);
        if (at >= 0) list.splice(at, 1);
      }),
    } as never;
  });
  checkMock.mockReset().mockResolvedValue(PRECISE);
  requestMock.mockReset().mockResolvedValue(PRECISE);
  preciseMock.mockReset().mockResolvedValue(PRECISE);
  enabledMock.mockReset().mockResolvedValue(true);
  fixMock.mockReset().mockResolvedValue(HOME);
  (openSettings as jest.Mock).mockClear();
});

// Puts back Platform.OS and AppState for the next test.
afterEach(() => {
  jest.restoreAllMocks();
});

describe('useDeliveryPoint', () => {
  it('does nothing and asks nothing while pickup is chosen', () => {
    const { result } = renderActive(false);

    expect(result.current.center).toBeNull();
    expect(result.current.point).toBeNull();
    expect(result.current.status).toBe('idle');
    expect(checkMock).not.toHaveBeenCalled();
  });

  it('shows the map at the start at once, with no point confirmed yet', () => {
    fixMock.mockImplementation(never);
    const { result } = renderActive();

    expect(result.current.center).toEqual(START);
    expect(result.current.point).toBeNull();
    expect(result.current.status).toBe('locating');
  });

  it('moves to the GPS fix and confirms it', async () => {
    const { result } = renderActive();

    await waitFor(() => expect(result.current.status).toBe('found'));
    expect(result.current.point).toEqual({ lat: HOME.latitude, lng: HOME.longitude });
    expect(result.current.source).toBe('gps');
  });

  it("confirms the user's own point while GPS is still looking", () => {
    fixMock.mockImplementation(never);
    const { result } = renderActive();

    act(() => result.current.onMapMoved(DOOR, true));

    expect(result.current.point).toEqual(DOOR);
    expect(result.current.source).toBe('user');
  });

  it("keeps the user's point when the fix arrives after they moved the map", async () => {
    const late = deferred<PositionFix>();
    fixMock.mockImplementation(() => late.promise);
    const { result } = renderActive();
    await waitFor(() => expect(fixMock).toHaveBeenCalled());

    act(() => result.current.onMapMoved(DOOR, true));
    await act(async () => late.resolve(HOME));

    expect(result.current.point).toEqual(DOOR);
    expect(result.current.source).toBe('user');
  });

  it('ignores the map settling where it was put', () => {
    fixMock.mockImplementation(never);
    const { result } = renderActive();

    act(() => result.current.onMapMoved({ lat: START.lat + 1e-7, lng: START.lng }, false));

    expect(result.current.point).toBeNull();
    expect(result.current.center).toEqual(START);
  });

  it("takes a move away from the start as the user's, with no gesture flag (iOS, a zoom)", () => {
    fixMock.mockImplementation(never);
    const { result } = renderActive();

    act(() => result.current.onMapMoved(DOOR, false));

    expect(result.current.point).toEqual(DOOR);
    expect(result.current.source).toBe('user');
  });

  it('moves a confirmed point with the map, wherever it comes to rest', async () => {
    const { result } = renderActive();
    await waitFor(() => expect(result.current.status).toBe('found'));

    act(() => result.current.onMapMoved(DOOR, false));

    expect(result.current.point).toEqual(DOOR);
  });

  it('gives the map a fix to move to, and none for the start or a user point', async () => {
    const late = deferred<PositionFix>();
    fixMock.mockImplementation(() => late.promise);
    const { result } = renderActive();
    expect(result.current.target).toBeNull();

    await act(async () => late.resolve(HOME));

    expect(result.current.target).toEqual({ lat: HOME.latitude, lng: HOME.longitude });
  });

  it('ignores a map event that lands after pickup was chosen', () => {
    fixMock.mockImplementation(never);
    const { result, rerender } = renderActive();

    rerender({ on: false });
    act(() => result.current.onMapMoved(DOOR, true));
    rerender({ on: true });

    expect(result.current.point).toBeNull();
    expect(result.current.source).toBeNull();
  });

  it('asks for permission when it has not been given, then finds the point', async () => {
    checkMock.mockResolvedValue(ASKABLE);
    const { result } = renderActive();

    await waitFor(() => expect(result.current.status).toBe('found'));
    expect(requestMock).toHaveBeenCalledTimes(1);
  });

  it('says location is off when the user refuses, and leaves the map to them', async () => {
    checkMock.mockResolvedValue(ASKABLE);
    requestMock.mockResolvedValue(ASKABLE);
    const { result } = renderActive();

    await waitFor(() => expect(result.current.status).toBe('denied'));
    expect(fixMock).not.toHaveBeenCalled();
    expect(result.current.center).toEqual(START);

    act(() => result.current.onMapMoved(DOOR, true));
    expect(result.current.point).toEqual(DOOR);
  });

  it('says blocked when only the settings can allow it, and opens them', async () => {
    checkMock.mockResolvedValue(BLOCKED);
    const { result } = renderActive();

    await waitFor(() => expect(result.current.status).toBe('blocked'));
    expect(requestMock).not.toHaveBeenCalled();

    act(() => result.current.openSettings());
    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it('finds the point when the user comes back from the settings having allowed it', async () => {
    checkMock.mockResolvedValue(BLOCKED);
    const { result } = renderActive();
    await waitFor(() => expect(result.current.status).toBe('blocked'));

    checkMock.mockResolvedValue(PRECISE);
    await comeBack();

    await waitFor(() => expect(result.current.status).toBe('found'));
    expect(result.current.source).toBe('gps');
  });

  describe('coming back to the app', () => {
    it('stays blocked, and looks for no fix, while location is still blocked', async () => {
      checkMock.mockResolvedValue(BLOCKED);
      const { result } = renderActive();
      await waitFor(() => expect(result.current.status).toBe('blocked'));

      await comeBack();

      expect(result.current.status).toBe('blocked');
      expect(fixMock).not.toHaveBeenCalled();
    });

    it('offers to ask again when the settings made location askable again', async () => {
      checkMock.mockResolvedValue(BLOCKED);
      const { result } = renderActive();
      await waitFor(() => expect(result.current.status).toBe('blocked'));

      checkMock.mockResolvedValue(ASKABLE);
      await comeBack();

      expect(result.current.status).toBe('denied');
      expect(requestMock).not.toHaveBeenCalled();
    });

    it('stays blocked on Android, where reading cannot tell blocked from not asked', async () => {
      onAndroid();
      // Android reads a blocked permission as askable; only the request knows.
      checkMock.mockResolvedValue(ASKABLE);
      requestMock.mockResolvedValue(BLOCKED);
      const { result } = renderActive();
      await waitFor(() => expect(result.current.status).toBe('blocked'));

      await comeBack();

      expect(result.current.status).toBe('blocked');
      expect(result.current.action).toBe('settings');
    });

    it('looks again after no fix, once location may have been turned on outside the app', async () => {
      fixMock.mockRejectedValueOnce({ code: 2, message: 'unavailable' });
      const { result } = renderActive();
      await waitFor(() => expect(result.current.status).toBe('failed'));

      await comeBack();

      await waitFor(() => expect(result.current.status).toBe('found'));
      expect(fixMock).toHaveBeenCalledTimes(2);
    });

    it('finds the point when location was allowed while refused in the app', async () => {
      checkMock.mockResolvedValue(ASKABLE);
      requestMock.mockResolvedValue(ASKABLE);
      const { result } = renderActive();
      await waitFor(() => expect(result.current.status).toBe('denied'));

      checkMock.mockResolvedValue(PRECISE);
      await comeBack();

      await waitFor(() => expect(result.current.status).toBe('found'));
    });

    it('does nothing with an answer that arrives after pickup was chosen', async () => {
      checkMock.mockResolvedValue(BLOCKED);
      const { result, rerender } = renderActive();
      await waitFor(() => expect(result.current.status).toBe('blocked'));

      const answer = deferred<LocationAccess>();
      checkMock.mockImplementation(() => answer.promise);
      await comeBack();
      rerender({ on: false });
      await act(async () => answer.resolve(PRECISE));

      expect(fixMock).not.toHaveBeenCalled();
      expect(result.current.status).toBe('idle');
    });
  });

  it('asks for no fix when the permissions module fails after pickup was chosen', async () => {
    let fail: (reason: Error) => void = () => undefined;
    checkMock.mockImplementation(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    const { rerender } = renderActive();
    await waitFor(() => expect(checkMock).toHaveBeenCalled());

    rerender({ on: false });
    await act(async () => fail(new Error('no module')));

    expect(fixMock).not.toHaveBeenCalled();
  });

  it('says GPS failed on a timeout, and tries again on request', async () => {
    fixMock.mockRejectedValueOnce({ code: 3, message: 'timeout' });
    const { result } = renderActive();

    await waitFor(() => expect(result.current.status).toBe('failed'));
    expect(result.current.point).toBeNull();

    act(() => result.current.locate());
    await waitFor(() => expect(result.current.status).toBe('found'));
    expect(fixMock).toHaveBeenCalledTimes(2);
  });

  it('says location is off when the fix itself is refused', async () => {
    fixMock.mockRejectedValueOnce({ code: 1, message: 'denied' });
    const { result } = renderActive();

    await waitFor(() => expect(result.current.status).toBe('denied'));
  });

  it('tries for a fix when the permissions module cannot answer, but never takes it as the door', async () => {
    checkMock.mockRejectedValue(new Error('no module'));
    const { result } = renderActive();

    // An unread grant proves nothing: the map moves near, the point stays the
    // user's, and a tap reads the permission again.
    await waitFor(() => expect(result.current.status).toBe('approximate'));
    expect(fixMock).toHaveBeenCalledTimes(1);
    expect(result.current.point).toBeNull();
    expect(result.current.source).toBeNull();
    expect(result.current.target).toEqual({ lat: HOME.latitude, lng: HOME.longitude });
    // No "Use precise location": nothing read says a prompt could raise it.
    expect(result.current.action).toBeNull();

    // Read again on return: once it answers, the point is found.
    checkMock.mockResolvedValue(PRECISE);
    await comeBack();
    await waitFor(() => expect(result.current.status).toBe('found'));
    expect(result.current.source).toBe('gps');
  });

  it('never takes a loose fix as the door, even with precise location', async () => {
    fixMock.mockResolvedValue({ ...HOME, accuracy: 900 });
    const { result } = renderActive();

    await waitFor(() => expect(result.current.status).toBe('approximate'));
    expect(result.current.point).toBeNull();
    expect(result.current.target).toEqual({ lat: HOME.latitude, lng: HOME.longitude });
    expect(result.current.action).toBeNull();
  });

  it('takes a fix whose accuracy is unknown as near, not at the door', async () => {
    fixMock.mockResolvedValue({ ...HOME, accuracy: Number.NaN });
    const { result } = renderActive();

    await waitFor(() => expect(result.current.status).toBe('approximate'));
    expect(result.current.point).toBeNull();
  });

  it('asks for a fix at most a minute old: the door is where the user is now', async () => {
    const { result } = renderActive();
    await waitFor(() => expect(result.current.status).toBe('found'));

    expect(fixMock).toHaveBeenCalledWith(expect.objectContaining({ maximumAgeMs: 60_000 }));
  });

  it('takes no fix as the door when the permission prompt itself throws', async () => {
    checkMock.mockResolvedValue(ASKABLE);
    requestMock.mockRejectedValue(new Error('activity gone'));
    const { result } = renderActive();

    await waitFor(() => expect(result.current.status).not.toBe('locating'));
    expect(result.current.point).toBeNull();
    expect(result.current.status).toBe('approximate');
  });

  it('keeps its state when the read on return throws', async () => {
    checkMock.mockResolvedValue(BLOCKED);
    const { result } = renderActive();
    await waitFor(() => expect(result.current.status).toBe('blocked'));

    checkMock.mockRejectedValue(new Error('no module'));
    await comeBack();

    expect(result.current.status).toBe('blocked');
    expect(fixMock).not.toHaveBeenCalled();
  });

  describe('location off for the whole phone (Android)', () => {
    it('says so at once, with the location settings, and looks for no fix', async () => {
      enabledMock.mockResolvedValue(false);
      const { result } = renderActive();

      await waitFor(() => expect(result.current.status).toBe('servicesOff'));
      expect(fixMock).not.toHaveBeenCalled();
      expect(result.current.action).toBe('settings');
      expect(result.current.point).toBeNull();
    });

    it("opens the phone's location page, not the app's", async () => {
      jest.replaceProperty(Platform, 'OS', 'android');
      const sendIntent = jest.spyOn(Linking, 'sendIntent').mockResolvedValue(undefined);
      enabledMock.mockResolvedValue(false);
      const { result } = renderActive();
      await waitFor(() => expect(result.current.status).toBe('servicesOff'));

      act(() => result.current.openSettings());

      expect(sendIntent).toHaveBeenCalledWith('android.settings.LOCATION_SOURCE_SETTINGS');
      expect(openSettings).not.toHaveBeenCalled();
    });

    it('finds the point once location is turned on and the app comes back', async () => {
      enabledMock.mockResolvedValue(false);
      const { result } = renderActive();
      await waitFor(() => expect(result.current.status).toBe('servicesOff'));

      enabledMock.mockResolvedValue(true);
      await comeBack();

      await waitFor(() => expect(result.current.status).toBe('found'));
      expect(fixMock).toHaveBeenCalledTimes(1);
    });

    it('says so when it is turned off during the search, not that the search failed', async () => {
      // On at the start; the native request then ends at once (code 2).
      enabledMock.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      fixMock.mockRejectedValueOnce({ code: 2, message: 'Location is turned off' });
      const { result } = renderActive();

      await waitFor(() => expect(result.current.status).toBe('servicesOff'));
      expect(result.current.action).toBe('settings');
    });

    it('calls it a failure when location is on', async () => {
      fixMock.mockRejectedValueOnce({ code: 2, message: 'unavailable' });
      const { result } = renderActive();

      await waitFor(() => expect(result.current.status).toBe('failed'));
    });

    it('says so on return when it was turned off over an approximate point', async () => {
      checkMock.mockResolvedValue(APPROXIMATE);
      const { result } = renderActive();
      await waitFor(() => expect(result.current.status).toBe('approximate'));

      enabledMock.mockResolvedValue(false);
      await comeBack();

      await waitFor(() => expect(result.current.status).toBe('servicesOff'));
      expect(result.current.action).toBe('settings');
    });

    it('finds the point when location is turned on from the notification shade (no pause)', async () => {
      jest.replaceProperty(Platform, 'OS', 'android');
      enabledMock.mockResolvedValue(false);
      const { result } = renderActive();
      await waitFor(() => expect(result.current.status).toBe('servicesOff'));
      expect(focusListeners).toHaveLength(1);

      enabledMock.mockResolvedValue(true);
      await act(async () => {
        [...focusListeners].forEach(listener => listener('active'));
      });

      await waitFor(() => expect(result.current.status).toBe('found'));
    });

    it("falls back to the app's settings when the location page cannot open", async () => {
      jest.replaceProperty(Platform, 'OS', 'android');
      jest.spyOn(Linking, 'sendIntent').mockRejectedValue(new Error('no activity'));
      enabledMock.mockResolvedValue(false);
      const { result } = renderActive();
      await waitFor(() => expect(result.current.status).toBe('servicesOff'));

      await act(async () => {
        result.current.openSettings();
      });

      await waitFor(() => expect(openSettings).toHaveBeenCalledTimes(1));
    });

    it('tries for a fix when it cannot be told (iOS, a native failure)', async () => {
      enabledMock.mockResolvedValue(null);
      const { result } = renderActive();

      await waitFor(() => expect(result.current.status).toBe('found'));
    });
  });

  it('forgets everything when pickup is chosen again, and drops a late fix', async () => {
    const late = deferred<PositionFix>();
    fixMock.mockImplementation(() => late.promise);
    const { result, rerender } = renderActive();
    await waitFor(() => expect(fixMock).toHaveBeenCalled());

    rerender({ on: false });
    await act(async () => late.resolve(HOME));

    expect(result.current.center).toBeNull();
    expect(result.current.point).toBeNull();
    expect(result.current.status).toBe('idle');
  });

  it('drops a permission answer that arrives after pickup was chosen again', async () => {
    const answer = deferred<LocationAccess>();
    checkMock.mockImplementation(() => answer.promise);
    const { result, rerender } = renderActive();
    await waitFor(() => expect(checkMock).toHaveBeenCalled());

    rerender({ on: false });
    await act(async () => answer.resolve(BLOCKED));

    expect(result.current.status).toBe('idle');
    expect(fixMock).not.toHaveBeenCalled();
  });

  describe('what the status line offers', () => {
    it.each([
      ['denied', ASKABLE, 'locate'],
      ['blocked', BLOCKED, 'settings'],
      ['restricted', RESTRICTED, null],
    ] as const)('%s offers %s', async (status, access, action) => {
      checkMock.mockResolvedValue(access);
      requestMock.mockResolvedValue(access);
      const { result } = renderActive();

      await waitFor(() => expect(result.current.status).toBe(status));
      expect(result.current.action).toBe(action);
    });

    it('offers a retry after a failed fix, and nothing while found', async () => {
      fixMock.mockRejectedValueOnce({ code: 2, message: 'unavailable' });
      const { result } = renderActive();
      await waitFor(() => expect(result.current.status).toBe('failed'));
      expect(result.current.action).toBe('locate');

      act(() => result.current.locate());
      await waitFor(() => expect(result.current.status).toBe('found'));
      expect(result.current.action).toBeNull();
    });
  });

  describe('a location the settings cannot give (restricted)', () => {
    it('looks for no fix and asks nothing, and leaves the map to the user', async () => {
      checkMock.mockResolvedValue(RESTRICTED);
      const { result } = renderActive();

      await waitFor(() => expect(result.current.status).toBe('restricted'));
      expect(requestMock).not.toHaveBeenCalled();
      expect(fixMock).not.toHaveBeenCalled();

      act(() => result.current.onMapMoved(DOOR, true));
      expect(result.current.point).toEqual(DOOR);
    });

    it('offers to ask once it is no longer restricted', async () => {
      checkMock.mockResolvedValue(RESTRICTED);
      const { result } = renderActive();
      await waitFor(() => expect(result.current.status).toBe('restricted'));

      checkMock.mockResolvedValue(ASKABLE);
      await comeBack();

      expect(result.current.status).toBe('denied');
      expect(result.current.action).toBe('locate');
    });
  });

  describe('an approximate location', () => {
    it('moves the map near the user but confirms no point, and does not prompt by itself', async () => {
      checkMock.mockResolvedValue(APPROXIMATE);
      const { result } = renderActive();

      await waitFor(() => expect(result.current.status).toBe('approximate'));
      expect(result.current.target).toEqual({ lat: HOME.latitude, lng: HOME.longitude });
      expect(result.current.center).toEqual({ lat: HOME.latitude, lng: HOME.longitude });
      // Kilometres off at worst: never the delivery point by itself.
      expect(result.current.point).toBeNull();
      expect(result.current.source).toBeNull();
      expect(requestMock).not.toHaveBeenCalled();
      expect(result.current.action).toBe('locate');
    });

    it('confirms the point the user moves the map to from there', async () => {
      checkMock.mockResolvedValue(APPROXIMATE);
      const { result } = renderActive();
      await waitFor(() => expect(result.current.status).toBe('approximate'));

      // The map settling on the approximate fix is not a choice.
      act(() => result.current.onMapMoved({ lat: HOME.latitude, lng: HOME.longitude }, false));
      expect(result.current.point).toBeNull();

      act(() => result.current.onMapMoved(DOOR, true));
      expect(result.current.point).toEqual(DOOR);
    });

    it('asks for precise on a tap (the Android upgrade dialog), then confirms the fix', async () => {
      checkMock.mockResolvedValue(APPROXIMATE);
      const { result } = renderActive();
      await waitFor(() => expect(result.current.status).toBe('approximate'));

      act(() => result.current.locate());

      await waitFor(() => expect(result.current.status).toBe('found'));
      // The upgrade, not the first-time prompt: on iOS that is temporary full
      // accuracy, which the first-time prompt never shows.
      expect(preciseMock).toHaveBeenCalledTimes(1);
      expect(requestMock).not.toHaveBeenCalled();
      expect(result.current.source).toBe('gps');
    });

    it('stays approximate when the upgrade is refused', async () => {
      checkMock.mockResolvedValue(APPROXIMATE);
      const { result } = renderActive();
      await waitFor(() => expect(result.current.status).toBe('approximate'));

      preciseMock.mockResolvedValue(APPROXIMATE_IN_SETTINGS);
      act(() => result.current.locate());

      await waitFor(() => expect(result.current.action).toBe('settings'));
      expect(result.current.status).toBe('approximate');
      expect(result.current.point).toBeNull();
    });

    it('offers the settings where only they can turn on precise (iOS)', async () => {
      checkMock.mockResolvedValue(APPROXIMATE_IN_SETTINGS);
      const { result } = renderActive();

      await waitFor(() => expect(result.current.status).toBe('approximate'));
      expect(result.current.action).toBe('settings');
    });

    it("leaves the user's own point and the map where they are", async () => {
      checkMock.mockResolvedValue(APPROXIMATE);
      const late = deferred<PositionFix>();
      fixMock.mockImplementation(() => late.promise);
      const { result } = renderActive();
      await waitFor(() => expect(fixMock).toHaveBeenCalled());

      act(() => result.current.onMapMoved(DOOR, true));
      await act(async () => late.resolve(HOME));

      expect(result.current.status).toBe('approximate');
      expect(result.current.point).toEqual(DOOR);
      expect(result.current.target).toBeNull();
    });

    it('confirms the fix when precise was turned on in the settings', async () => {
      checkMock.mockResolvedValue(APPROXIMATE_IN_SETTINGS);
      const { result } = renderActive();
      await waitFor(() => expect(result.current.status).toBe('approximate'));

      checkMock.mockResolvedValue(PRECISE);
      await comeBack();

      await waitFor(() => expect(result.current.status).toBe('found'));
      expect(result.current.source).toBe('gps');
    });

    it('offers the settings once the upgrade can only be made there', async () => {
      checkMock.mockResolvedValue(APPROXIMATE);
      const { result } = renderActive();
      await waitFor(() => expect(result.current.action).toBe('locate'));

      checkMock.mockResolvedValue(APPROXIMATE_IN_SETTINGS);
      await comeBack();

      expect(result.current.status).toBe('approximate');
      expect(result.current.action).toBe('settings');
    });

    it('keeps offering the settings on Android, where reading cannot see the upgrade blocked', async () => {
      onAndroid();
      checkMock.mockResolvedValue(APPROXIMATE);
      preciseMock.mockResolvedValue(APPROXIMATE_IN_SETTINGS);
      const { result } = renderActive();
      await waitFor(() => expect(result.current.status).toBe('approximate'));
      act(() => result.current.locate());
      await waitFor(() => expect(result.current.action).toBe('settings'));

      await comeBack();

      expect(result.current.action).toBe('settings');
    });

    it('says location is off when the approximate grant was taken away', async () => {
      checkMock.mockResolvedValue(APPROXIMATE);
      const { result } = renderActive();
      await waitFor(() => expect(result.current.status).toBe('approximate'));

      checkMock.mockResolvedValue(ASKABLE);
      await comeBack();

      expect(result.current.status).toBe('denied');
      expect(result.current.point).toBeNull();
    });

    it('looks for no new fix when the app comes back still approximate', async () => {
      checkMock.mockResolvedValue(APPROXIMATE);
      const { result } = renderActive();
      await waitFor(() => expect(result.current.status).toBe('approximate'));

      await comeBack();

      expect(fixMock).toHaveBeenCalledTimes(1);
      expect(result.current.status).toBe('approximate');
    });
  });

  it('starts no GPS search for a screen closed while the permission was read', async () => {
    const answer = deferred<LocationAccess>();
    checkMock.mockImplementation(() => answer.promise);
    const { unmount } = renderActive();
    await waitFor(() => expect(checkMock).toHaveBeenCalled());

    unmount();
    await act(async () => answer.resolve(PRECISE));

    // Nobody is there to place the pin: no fix is asked for.
    expect(fixMock).not.toHaveBeenCalled();
  });

  it('starts over at the start when delivery is chosen again', async () => {
    const { result, rerender } = renderActive();
    await waitFor(() => expect(result.current.status).toBe('found'));

    rerender({ on: false });
    fixMock.mockImplementation(never);
    rerender({ on: true });

    expect(result.current.center).toEqual(START);
    expect(result.current.point).toBeNull();
  });
});
