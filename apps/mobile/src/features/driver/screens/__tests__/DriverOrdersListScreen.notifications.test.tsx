/**
 * The driver's jobs screen asks for the notification permission (new
 * deliveries near an online driver arrive as pushes) only from its card's
 * tap, and shows the card until the permission is allowed. The phone is
 * `fakeNotificationPhone`; location is granted precise so the screen renders.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';
import { givenPhone, type PhoneOptions } from '@/test-utils/fakeNotificationPhone';

import DriverOrdersListScreen from '../DriverOrdersListScreen';

import type { DriverOrdersListNavigationProp } from '@/navigation/types';

jest.mock('@shopify/flash-list', () => {
  const { FlatList } = jest.requireActual('react-native');
  return { FlashList: FlatList };
});

jest.mock('react-native-permissions', () => ({
  ...jest.requireActual('react-native-permissions/mock'),
  ...jest.requireActual('@/test-utils/fakeNotificationPhone').permissionsModule,
}));

const mockReport = jest.fn(() => Promise.resolve());
jest.mock('@/features/notifications/services/osPermissionReport', () => ({
  reportOsPermissionIfChanged: () => mockReport(),
}));

jest.mock('@/services/location/locationPermission', () => ({
  ...jest.requireActual('@/services/location/locationPermission'),
  checkLocationAccess: jest.fn(async () => ({ grant: 'precise', next: 'none' })),
  requestLocationAccess: jest.fn(async () => ({ grant: 'precise', next: 'none' })),
  requestPreciseAccess: jest.fn(async () => ({ grant: 'precise', next: 'none' })),
}));

jest.mock('@/native/LastKnownLocation', () => ({
  isLocationEnabled: jest.fn(async () => true),
}));

jest.mock('@react-native-community/geolocation', () => ({
  __esModule: true,
  default: { watchPosition: jest.fn(() => 7), clearWatch: jest.fn() },
}));

jest.mock('../../hooks/useLocationHeartbeat', () => ({ useLocationHeartbeat: jest.fn() }));

let mockOnline = true;
jest.mock('../../hooks/useDriverOrders', () => ({
  useDriverProfile: () => ({
    data: jest.requireActual('@/test-utils/fixtures/driver').makeDriverProfile({
      isOnline: mockOnline,
    }),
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

const navigation = {
  navigate: jest.fn(),
  addListener: () => () => undefined,
} as unknown as DriverOrdersListNavigationProp;

async function openJobs(): Promise<void> {
  render(
    <ThemeProvider>
      <DriverOrdersListScreen navigation={navigation} />
    </ThemeProvider>,
  );
  await waitFor(() => expect(screen.queryByText(en.driver.startingUp)).not.toBeOnTheScreen());
  await act(async () => {
    for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  mockReport.mockClear();
  mockOnline = true;
});

describe('driver jobs: the notification card', () => {
  it.each([true, false])(
    'askable (online: %s): the driver card; a tap asks Android once and reports',
    async online => {
      mockOnline = online;
      const phone = givenPhone({ state: 'notAsked', answer: 'allow' });
      await openJobs();
      expect(screen.getByText(en.notificationAccess.driver.title)).toBeTruthy();
      expect(screen.getByText(en.notificationAccess.driver.body)).toBeTruthy();
      expect(phone.dialogs).toBe(0);

      await act(async () => {
        fireEvent.press(screen.getByTestId('driver-notification-access-allow'));
      });
      await waitFor(() => expect(mockReport).toHaveBeenCalledTimes(1));
      expect(phone.dialogs).toBe(1);
      await waitFor(() =>
        expect(screen.queryByTestId('driver-notification-access')).not.toBeOnTheScreen(),
      );
    },
  );

  it('a refusal keeps the card, quiet, until the driver taps again', async () => {
    const phone = givenPhone({ state: 'notAsked', answer: 'deny' });
    await openJobs();
    await act(async () => {
      fireEvent.press(screen.getByTestId('driver-notification-access-allow'));
    });
    await waitFor(() => expect(mockReport).toHaveBeenCalledTimes(1));
    expect(phone.dialogs).toBe(1);
    expect(screen.getByTestId('driver-notification-access-allow')).toBeTruthy();
  });

  it('blocked: "Open settings", no dialog', async () => {
    const phone = givenPhone({ api: 31, state: 'refusedForGood' });
    await openJobs();
    expect(screen.getByTestId('driver-notification-access-open-settings')).toBeTruthy();
    expect(phone.dialogs).toBe(0);
  });

  it.each<[string, PhoneOptions]>([
    ['allowed', { state: 'granted' }],
    ['unsupported', { state: 'notAsked', unsupported: true }],
  ])('%s: no card', async (_l, options) => {
    givenPhone(options);
    await openJobs();
    expect(screen.queryByTestId('driver-notification-access')).toBeNull();
  });
});
