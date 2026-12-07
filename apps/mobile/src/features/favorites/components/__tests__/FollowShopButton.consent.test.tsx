/**
 * A shop followed online offers the first-save consent sheet under the rules
 * an offer save does (dynamic-pricing.md, owner 2026-12-07): on a follow, not
 * on an unfollow, not again once answered in this sign-in, not when the
 * server says it may not ask (already granted, or snoozed after "Not now").
 *
 * Real end to end: FollowShopButton, useFollowShop, favoritesService, the
 * consent signal, FavoriteBackConsentHost and its sheet, over a fake HTTP
 * client (favourites routes + the consent read and answer). The phone is
 * `fakeNotificationPhone`. Mocked: the queue (online, nothing queued), the
 * network flag, navigation, toasts.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import { FavoriteBackConsentHost } from '@/features/notifications/components/FavoriteBackConsentHost';
import en from '@/i18n/locales/en.json';
import { apiClient } from '@/services/apiClient';
import { fakeFavoritesServer, resetFavoritesServer } from '@/test-utils/fakeFavoritesApi';
import { givenPhone } from '@/test-utils/fakeNotificationPhone';

jest.mock(
  '@/services/apiClient',
  () =>
    jest.requireActual<typeof import('@/test-utils/fakeFavoritesApi')>(
      '@/test-utils/fakeFavoritesApi',
    ).apiClientModule,
);
jest.mock(
  'react-native-permissions',
  () => jest.requireActual('@/test-utils/fakeNotificationPhone').permissionsModule,
);
jest.mock('@/native/NotificationChannels', () =>
  jest.requireActual('@/test-utils/fakeNotificationPhone').channelsWrapper(),
);
jest.mock('@/features/notifications/services/osPermissionReport', () => ({
  reportOsPermissionIfChanged: () => Promise.resolve(),
}));
jest.mock('@/utils/toast', () => ({ showErrorToast: jest.fn(), ToastHost: () => null }));
jest.mock('@/services/OfflineWriteQueue', () => ({
  offlineWriteQueue: {
    enqueue: jest.fn(() => 'queued'),
    mustQueue: () => false,
    flush: jest.fn(() => Promise.resolve()),
    pending: () => [],
  },
}));
jest.mock('@/utils/offlineManager', () => ({ offlineManager: { isOffline: () => false } }));
jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('@react-navigation/native', () => ({ useNavigation: () => ({ dispatch: jest.fn() }) }));
jest.mock('react-native-toast-message', () => ({ show: jest.fn(), hide: jest.fn() }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<Record<string, unknown>>('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@/hooks/redux', () => ({
  useAppSelector: (fn: (s: unknown) => unknown) =>
    fn({
      auth: {
        isAuthenticated: true,
        sessionExpiresAt: null,
        isRecoveringSession: false,
        user: { role: 'consumer' },
      },
    }),
}));

import { FollowShopButton } from '../FollowShopButton';

const SHOP = '650000000000000000000abc';
const sheet = en.favoriteBack.sheet;
const follow = en.favorites.followShop;

const consentReads: string[] = [];
const mockPut = apiClient.put as jest.Mock;

/** The server's consent: whether the sheet may ask. */
function consentIs(status: string, promptEligible: boolean): void {
  fakeFavoritesServer.otherGet = url => {
    if (!url.endsWith('/notifications/consents')) {
      return Promise.reject(new Error(`no route ${url}`));
    }
    consentReads.push(url);
    return Promise.resolve({ data: { data: { favoriteBack: { status, promptEligible } } } });
  };
}

let client: QueryClient;

function renderApp() {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <ThemeProvider defaultTheme='light'>
      <QueryClientProvider client={client}>
        <FollowShopButton shopId={SHOP} shopName='Boulangerie Messadine' />
        <FavoriteBackConsentHost />
      </QueryClientProvider>
    </ThemeProvider>,
  );
}

async function press(label: string): Promise<void> {
  await screen.findByText(label);
  await act(async () => {
    fireEvent.press(screen.getByTestId('follow-shop'));
  });
}

/** Lets the save, the consent read and the permission read land. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 10));
    });
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  consentReads.length = 0;
  resetFavoritesServer();
  givenPhone({ state: 'notAsked' });
  consentIs('unknown', true);
  mockPut.mockResolvedValue({
    data: { data: { favoriteBack: { status: 'unknown', promptEligible: false } } },
  });
});

afterEach(() => {
  client.clear();
});

describe('the consent sheet after "Follow shop"', () => {
  it('opens after a follow saved online, when the server says it may ask', async () => {
    renderApp();

    await press(follow.follow);

    expect(await screen.findByText(sheet.title)).toBeTruthy();
    expect(fakeFavoritesServer.held.has(`establishment:${SHOP}`)).toBe(true);
  });

  it('does not open, nor read the consent, after an unfollow', async () => {
    resetFavoritesServer([`establishment:${SHOP}`]);
    consentIs('unknown', true);
    renderApp();

    await press(follow.following);
    await settle();

    await waitFor(() => expect(fakeFavoritesServer.held.size).toBe(0));
    expect(consentReads).toEqual([]);
    expect(screen.queryByText(sheet.title)).toBeNull();
  });

  it('is not shown again in this sign-in once answered', async () => {
    renderApp();
    await press(follow.follow);
    await screen.findByText(sheet.title);

    fireEvent.press(screen.getByTestId('favorite-back-not-now'));
    await waitFor(() => expect(screen.queryByText(sheet.title)).not.toBeOnTheScreen());
    expect(mockPut).toHaveBeenCalledTimes(1);

    // Unfollow, then follow again: the server would still say eligible.
    await press(follow.following);
    await press(follow.follow);
    await settle();

    expect(fakeFavoritesServer.held.has(`establishment:${SHOP}`)).toBe(true);
    expect(consentReads).toHaveLength(1);
    expect(screen.queryByText(sheet.title)).toBeNull();
  });

  it.each([
    ['already granted', 'granted'],
    ['snoozed after "Not now"', 'unknown'],
  ])('does not open when the server says it may not ask (%s)', async (_case, status) => {
    consentIs(status, false);
    renderApp();

    await press(follow.follow);
    await settle();

    expect(consentReads).toHaveLength(1);
    expect(screen.queryByText(sheet.title)).toBeNull();
  });
});
