/**
 * The driver list's location access, state by state. The platform mapping
 * (FINE and COARSE asked together, iOS accuracy) is locationPermission.test.ts;
 * here only its answers are driven, and what the driver sees and can do.
 *
 * Approximate is granted for this screen: the pool is matched by distance in
 * kilometres. Precise is an upgrade on a tap, never a gate and never a prompt
 * the driver did not ask for.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import Geolocation from '@react-native-community/geolocation';
import React from 'react';
import { AppState, Linking, Platform, type AppStateStatus } from 'react-native';
import { openSettings } from 'react-native-permissions';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';
import { isLocationEnabled } from '@/native/LastKnownLocation';
import {
  checkLocationAccess,
  requestLocationAccess,
  requestPreciseAccess,
  type LocationAccess,
} from '@/services/location/locationPermission';
import { DRIVER_COORDS, makeDriverProfile } from '@/test-utils/fixtures/driver';

import DriverOrdersListScreen from '../DriverOrdersListScreen';

import type { DriverOrdersListNavigationProp } from '@/navigation/types';

jest.mock('@shopify/flash-list', () => {
  const { FlatList } = jest.requireActual('react-native');
  return { FlashList: FlatList };
});

jest.mock('react-native-permissions', () => ({
  ...jest.requireActual('react-native-permissions/mock'),
  openSettings: jest.fn(async () => undefined),
}));

// `recheckedNext` stays real: it is the rule on return from the settings.
jest.mock('@/services/location/locationPermission', () => ({
  ...jest.requireActual('@/services/location/locationPermission'),
  checkLocationAccess: jest.fn(),
  requestLocationAccess: jest.fn(),
  requestPreciseAccess: jest.fn(),
}));

jest.mock('@/native/LastKnownLocation', () => ({
  isLocationEnabled: jest.fn(),
}));

type WatchSuccess = (p: { coords: { latitude: number; longitude: number } }) => void;
const mockWatch: { success: WatchSuccess | null; error: (() => void) | null } = {
  success: null,
  error: null,
};

jest.mock('@react-native-community/geolocation', () => ({
  __esModule: true,
  default: {
    watchPosition: jest.fn((success: WatchSuccess, error: () => void) => {
      mockWatch.success = success;
      mockWatch.error = error;
      return 7;
    }),
    clearWatch: jest.fn(),
  },
}));

const mockHeartbeat = { enabled: false };
jest.mock('../../hooks/useLocationHeartbeat', () => ({
  useLocationHeartbeat: (enabled: boolean) => {
    mockHeartbeat.enabled = enabled;
  },
}));

jest.mock('../../hooks/useDriverOrders', () => ({
  useDriverProfile: () => ({
    data: jest.requireActual('@/test-utils/fixtures/driver').makeDriverProfile(),
    isLoading: false,
    isError: false,
    refetch: jest.fn(),
  }),
  useSetOnlineStatus: () => ({ mutate: jest.fn(), isPending: false }),
  useActiveOrder: () => ({ data: undefined }),
  useAvailableOrders: () => ({
    data: [],
    isLoading: false,
    isRefetching: false,
    isError: false,
    refetch: jest.fn(),
  }),
}));

const checkMock = jest.mocked(checkLocationAccess);
const requestMock = jest.mocked(requestLocationAccess);
const preciseMock = jest.mocked(requestPreciseAccess);
const enabledMock = jest.mocked(isLocationEnabled);

const PRECISE: LocationAccess = { grant: 'precise', next: 'none' };
const APPROXIMATE: LocationAccess = { grant: 'approximate', next: 'ask' };
const APPROXIMATE_IN_SETTINGS: LocationAccess = { grant: 'approximate', next: 'settings' };
const ASKABLE: LocationAccess = { grant: 'none', next: 'ask' };
const BLOCKED: LocationAccess = { grant: 'none', next: 'settings' };
const RESTRICTED: LocationAccess = { grant: 'none', next: 'none' };

const navigation = {
  navigate: jest.fn(),
  addListener: () => () => undefined,
} as unknown as DriverOrdersListNavigationProp;

/** 'change' listeners; 'focus' (Android) also fires when the notification shade closes. */
let appStateListeners: Array<(state: AppStateStatus) => void> = [];
let focusListeners: Array<(state: AppStateStatus) => void> = [];

/** The app goes to the settings and comes back. */
const comeBack = async () => {
  await act(async () => {
    appStateListeners.forEach(listener => listener('background'));
    appStateListeners.forEach(listener => listener('active'));
  });
};

/** Android for the screen (Platform.OS) and for the mapping (Platform.select, which the jest preset fixes to iOS). */
const onAndroid = () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  jest
    .spyOn(Platform, 'select')
    .mockImplementation(
      (spec: Record<string, unknown>) =>
        ('android' in spec ? spec['android'] : spec['default']) as never,
    );
};

/** Rendered, past the permission read, waiting for (or with) a fix. */
async function openList() {
  render(
    <ThemeProvider>
      <DriverOrdersListScreen navigation={navigation} />
    </ThemeProvider>,
  );
  await waitFor(() => expect(screen.queryByText(en.driver.startingUp)).not.toBeOnTheScreen());
  await waitFor(() =>
    expect(screen.queryByText(en.driver.requestingLocation)).not.toBeOnTheScreen(),
  );
}

const fix = () =>
  act(() =>
    mockWatch.success?.({
      coords: { latitude: DRIVER_COORDS.lat, longitude: DRIVER_COORDS.lng },
    }),
  );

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
  jest.mocked(Geolocation.watchPosition).mockClear();
  jest.mocked(Geolocation.clearWatch).mockClear();
  jest.mocked(openSettings).mockClear();
  mockWatch.success = null;
  mockWatch.error = null;
  mockHeartbeat.enabled = false;
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('driver list - precise', () => {
  it('lists without a notice, and reports its position while online', async () => {
    await openList();
    fix();

    expect(screen.getByText(en.driver.liveOrdersNearYou)).toBeTruthy();
    expect(screen.queryByTestId('driver-location-notice')).toBeNull();
    expect(mockHeartbeat.enabled).toBe(true);
    expect(requestMock).not.toHaveBeenCalled();
  });
});

describe('driver list - approximate', () => {
  it('works on an approximate grant, says so, and never prompts again on its own', async () => {
    checkMock.mockResolvedValue(APPROXIMATE);
    await openList();
    fix();

    expect(screen.getByText(en.driver.liveOrdersNearYou)).toBeTruthy();
    expect(screen.getByText(en.driver.approximateLocation)).toBeTruthy();
    expect(Geolocation.watchPosition).toHaveBeenCalledTimes(1);
    expect(mockHeartbeat.enabled).toBe(true);
    expect(requestMock).not.toHaveBeenCalled();
    expect(preciseMock).not.toHaveBeenCalled();
  });

  it('asks Android for precise on the tap, and drops the notice once granted', async () => {
    onAndroid();
    checkMock.mockResolvedValue(APPROXIMATE);
    await openList();
    fix();
    expect(screen.getByTestId('driver-location-notice-action')).toHaveTextContent(
      en.driver.usePreciseLocation,
    );

    await act(async () => {
      fireEvent.press(screen.getByTestId('driver-location-notice-action'));
    });

    expect(preciseMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('driver-location-notice')).toBeNull();
    // One watch: the upgrade does not stack a second one.
    expect(Geolocation.watchPosition).toHaveBeenCalledTimes(1);
  });

  it('offers the settings once Android refuses the upgrade for good', async () => {
    onAndroid();
    checkMock.mockResolvedValue(APPROXIMATE);
    preciseMock.mockResolvedValue(APPROXIMATE_IN_SETTINGS);
    await openList();
    fix();

    await act(async () => {
      fireEvent.press(screen.getByTestId('driver-location-notice-action'));
    });

    expect(screen.getByText(en.driver.approximateLocation)).toBeTruthy();
    expect(screen.getByTestId('driver-location-notice-action')).toHaveTextContent(
      en.driver.openSettings,
    );
    expect(screen.getByText(en.driver.liveOrdersNearYou)).toBeTruthy();
  });

  it('stays approximate, and keeps working, when the upgrade throws', async () => {
    onAndroid();
    checkMock.mockResolvedValue(APPROXIMATE);
    preciseMock.mockRejectedValue(new Error('activity gone'));
    await openList();
    fix();

    await act(async () => {
      fireEvent.press(screen.getByTestId('driver-location-notice-action'));
    });

    expect(screen.getByText(en.driver.approximateLocation)).toBeTruthy();
    expect(mockHeartbeat.enabled).toBe(true);
  });

  it("sends iOS to the settings: checkout's accuracy prompt is not the driver's", async () => {
    checkMock.mockResolvedValue(APPROXIMATE);
    await openList();
    fix();

    fireEvent.press(screen.getByTestId('driver-location-notice-action'));

    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(preciseMock).not.toHaveBeenCalled();
  });

  it('offers nothing when nothing can raise it', async () => {
    checkMock.mockResolvedValue({ grant: 'approximate', next: 'none' });
    await openList();
    fix();

    expect(screen.getByText(en.driver.approximateLocation)).toBeTruthy();
    expect(screen.queryByTestId('driver-location-notice-action')).toBeNull();
  });
});

describe('driver list - no location', () => {
  it('prompts once when never asked, and offers to ask again after a refusal', async () => {
    checkMock.mockResolvedValue(ASKABLE);
    requestMock.mockResolvedValue(ASKABLE);
    await openList();

    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(screen.getByText(en.driver.locationNeededBody)).toBeTruthy();
    expect(mockHeartbeat.enabled).toBe(false);
    expect(Geolocation.watchPosition).not.toHaveBeenCalled();

    requestMock.mockResolvedValue(APPROXIMATE);
    await act(async () => {
      fireEvent.press(screen.getByText(en.driver.grantLocationAccess));
    });

    expect(requestMock).toHaveBeenCalledTimes(2);
    expect(Geolocation.watchPosition).toHaveBeenCalledTimes(1);
  });

  it('sends a permanent refusal to the settings, without a prompt', async () => {
    checkMock.mockResolvedValue(BLOCKED);
    await openList();

    expect(screen.getByText(en.driver.locationBlockedBody)).toBeTruthy();
    fireEvent.press(screen.getByText(en.driver.openSettings));

    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(requestMock).not.toHaveBeenCalled();
  });

  it('offers no button where neither a prompt nor the settings can change it', async () => {
    checkMock.mockResolvedValue(RESTRICTED);
    await openList();

    expect(screen.getByTestId('driver-location-restricted')).toBeTruthy();
    expect(screen.getByText(en.driver.locationRestrictedBody)).toBeTruthy();
    expect(screen.queryByText(en.driver.openSettings)).toBeNull();
    expect(screen.queryByText(en.driver.grantLocationAccess)).toBeNull();
    expect(requestMock).not.toHaveBeenCalled();
    expect(mockHeartbeat.enabled).toBe(false);
  });
});

describe('driver list - the permissions module failing', () => {
  it('reads an unreadable permission as not granted, with the retry, and no spinner left', async () => {
    checkMock.mockRejectedValue(new Error('no module'));
    await openList();

    expect(screen.getByText(en.driver.locationNeededBody)).toBeTruthy();
    expect(Geolocation.watchPosition).not.toHaveBeenCalled();
    expect(mockHeartbeat.enabled).toBe(false);
  });

  it('reads a prompt that throws as not granted', async () => {
    checkMock.mockResolvedValue(ASKABLE);
    requestMock.mockRejectedValue(new Error('activity gone'));
    await openList();

    expect(screen.getByText(en.driver.grantLocationAccess)).toBeTruthy();
    expect(Geolocation.watchPosition).not.toHaveBeenCalled();
  });

  it('keeps its state when the read on return throws', async () => {
    await openList();
    fix();
    checkMock.mockRejectedValue(new Error('no module'));

    await comeBack();

    expect(screen.getByText(en.driver.liveOrdersNearYou)).toBeTruthy();
    expect(Geolocation.clearWatch).not.toHaveBeenCalled();
  });
});

describe('driver list - back from the settings', () => {
  it('starts once location was allowed there', async () => {
    checkMock.mockResolvedValue(BLOCKED);
    await openList();

    checkMock.mockResolvedValue(PRECISE);
    await comeBack();

    expect(Geolocation.watchPosition).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(en.driver.locationBlockedBody)).toBeNull();
  });

  it('keeps a known refusal on Android, where a read cannot see it', async () => {
    onAndroid();
    checkMock.mockResolvedValue(ASKABLE);
    requestMock.mockResolvedValue(BLOCKED);
    await openList();
    expect(screen.getByText(en.driver.locationBlockedBody)).toBeTruthy();

    checkMock.mockResolvedValue(ASKABLE);
    await comeBack();

    expect(screen.getByText(en.driver.locationBlockedBody)).toBeTruthy();
  });

  it('stops watching, and reporting, when location was taken away meanwhile', async () => {
    await openList();
    fix();

    checkMock.mockResolvedValue(BLOCKED);
    await comeBack();

    expect(Geolocation.clearWatch).toHaveBeenCalledWith(7);
    expect(mockHeartbeat.enabled).toBe(false);
    expect(screen.getByText(en.driver.locationBlockedBody)).toBeTruthy();
  });
});

describe('driver list - location off for the whole phone (Android)', () => {
  it('says so instead of a weak signal, and opens the location page', async () => {
    onAndroid();
    const sendIntent = jest.spyOn(Linking, 'sendIntent').mockResolvedValue(undefined);
    enabledMock.mockResolvedValue(false);
    await openList();

    await act(async () => {
      mockWatch.error?.();
    });

    expect(screen.getByText(en.driver.locationOffTitle)).toBeTruthy();
    expect(screen.queryByText(en.driver.gpsWeak)).toBeNull();
    fireEvent.press(screen.getByTestId('driver-turn-on-location'));
    expect(sendIntent).toHaveBeenCalledWith('android.settings.LOCATION_SOURCE_SETTINGS');
  });

  it('shows a weak signal when location is on', async () => {
    await openList();

    await act(async () => {
      mockWatch.error?.();
    });

    expect(screen.getByText(en.driver.gpsWeak)).toBeTruthy();
  });

  it('clears once a fix arrives', async () => {
    onAndroid();
    enabledMock.mockResolvedValue(false);
    await openList();
    await act(async () => {
      mockWatch.error?.();
    });

    fix();

    expect(screen.queryByText(en.driver.locationOffTitle)).toBeNull();
    expect(screen.getByText(en.driver.liveOrdersNearYou)).toBeTruthy();
  });

  it('says so above the list when turned off after a fix', async () => {
    onAndroid();
    await openList();
    fix();

    enabledMock.mockResolvedValue(false);
    await comeBack();

    expect(screen.getByText(en.driver.locationServicesOff)).toBeTruthy();
    expect(screen.getByTestId('driver-location-notice-action')).toHaveTextContent(
      en.driver.turnOnLocation,
    );
  });
});

describe('driver list - location turned back on (Android)', () => {
  /** Location off when the watch starts: the library fails it at once. */
  async function openWithLocationOff() {
    onAndroid();
    enabledMock.mockResolvedValue(false);
    await openList();
    await act(async () => {
      mockWatch.error?.();
    });
    expect(screen.getByText(en.driver.locationOffTitle)).toBeTruthy();
  }

  it('drops the dead watch, and starts a new one once location is back', async () => {
    await openWithLocationOff();
    expect(Geolocation.clearWatch).toHaveBeenCalledWith(7);

    enabledMock.mockResolvedValue(true);
    await comeBack();

    expect(Geolocation.watchPosition).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(en.driver.locationOffTitle)).toBeNull();
    // A new watch has no failure yet: no weak signal before it answers.
    expect(screen.queryByText(en.driver.gpsWeak)).toBeNull();
    fix();
    expect(screen.getByText(en.driver.liveOrdersNearYou)).toBeTruthy();
  });

  it('starts no watch on return while location is still off', async () => {
    await openWithLocationOff();

    await comeBack();

    expect(Geolocation.watchPosition).toHaveBeenCalledTimes(1);
    expect(screen.getByText(en.driver.locationOffTitle)).toBeTruthy();
  });

  it('notices location turned on from the notification shade (no pause)', async () => {
    await openWithLocationOff();
    expect(focusListeners).toHaveLength(1);

    enabledMock.mockResolvedValue(true);
    await act(async () => {
      [...focusListeners].forEach(listener => listener('active'));
    });

    expect(Geolocation.watchPosition).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(en.driver.locationOffTitle)).toBeNull();
    // Listened for only while location is off.
    expect(focusListeners).toHaveLength(0);
  });

  it("falls back to the app's settings when the location page cannot open", async () => {
    const openAppSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    jest.spyOn(Linking, 'sendIntent').mockRejectedValue(new Error('no activity'));
    await openWithLocationOff();

    await act(async () => {
      fireEvent.press(screen.getByTestId('driver-turn-on-location'));
    });

    expect(openAppSettings).toHaveBeenCalledTimes(1);
  });
});

describe('driver list - a prompt on screen', () => {
  it('does not read the permission again while its own prompt is up', async () => {
    // The prompt sends the app to the background and back; its answer wins.
    checkMock.mockResolvedValue(ASKABLE);
    let answer: (access: LocationAccess) => void = () => undefined;
    requestMock.mockImplementation(
      () =>
        new Promise<LocationAccess>(resolve => {
          answer = resolve;
        }),
    );
    render(
      <ThemeProvider>
        <DriverOrdersListScreen navigation={navigation} />
      </ThemeProvider>,
    );
    await waitFor(() => expect(requestMock).toHaveBeenCalledTimes(1));

    await comeBack();
    expect(checkMock).toHaveBeenCalledTimes(1);

    await act(async () => answer(PRECISE));
    expect(Geolocation.watchPosition).toHaveBeenCalledTimes(1);
  });

  it('asks for precise once, however many taps land while the dialog is up', async () => {
    onAndroid();
    checkMock.mockResolvedValue(APPROXIMATE);
    let answer: (access: LocationAccess) => void = () => undefined;
    preciseMock.mockImplementation(
      () =>
        new Promise<LocationAccess>(resolve => {
          answer = resolve;
        }),
    );
    await openList();
    fix();

    fireEvent.press(screen.getByTestId('driver-location-notice-action'));
    fireEvent.press(screen.getByTestId('driver-location-notice-action'));
    await act(async () => answer(PRECISE));

    expect(preciseMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('driver-location-notice')).toBeNull();
  });
});

it('fixture: the driver is online', () => {
  // Every case above assumes an online driver (the list and heartbeat gate on it).
  expect(makeDriverProfile().isOnline).toBe(true);
});
