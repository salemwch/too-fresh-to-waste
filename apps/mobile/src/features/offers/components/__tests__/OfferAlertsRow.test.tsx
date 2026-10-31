/**
 * "Alerts for this offer" on a saved offer. Shown only when the person said
 * yes to "saved offer is back" alerts and the favourite's alerts have loaded;
 * a loading or failed read shows no row. The switch changes that one
 * preference (`PUT /favorites/:id { preferences: { pushNotifications } }`),
 * at once, and goes back with a translated toast when the write fails.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '../../../../design-system/providers';
import en from '../../../../i18n/locales/en.json';
import { OfferAlertsRow } from '../OfferAlertsRow';

const mockShow = jest.fn();
jest.mock('react-native-toast-message', () => ({
  __esModule: true,
  default: { show: (...a: unknown[]) => mockShow(...a), hide: jest.fn() },
}));

jest.mock('@/utils/logger', () => ({
  Logger: { debug: jest.fn(), warn: jest.fn(), info: jest.fn(), error: jest.fn() },
}));

const mockGetCheck = jest.fn();
const mockUpdate = jest.fn();
jest.mock('@/features/favorites/services', () => ({
  favoritesService: {
    getFavoriteCheck: (...a: unknown[]) => mockGetCheck(...a),
    updateFavorite: (...a: unknown[]) => mockUpdate(...a),
  },
}));

/** The consent query as the row sees it; `setConsent` re-renders subscribers, as React Query does. */
type ConsentResult = { data: { status: string } | undefined };
const mockConsentStore = {
  current: { data: { status: 'granted' } } as ConsentResult,
  listeners: new Set<() => void>(),
};
const setConsent = (data: ConsentResult['data']): void => {
  mockConsentStore.current = { data };
  mockConsentStore.listeners.forEach(listener => listener());
};
jest.mock('@/features/notifications/hooks/useFavoriteBackConsent', () => {
  const { useSyncExternalStore } = jest.requireActual<typeof import('react')>('react');
  const subscribe = (listener: () => void) => {
    mockConsentStore.listeners.add(listener);
    return () => mockConsentStore.listeners.delete(listener);
  };
  return {
    useFavoriteBackConsent: () => useSyncExternalStore(subscribe, () => mockConsentStore.current),
  };
});

const OFFER_ID = '0123456789abcdef01234567';
const FAVORITE_ID = 'fedcba9876543210fedcba98';

let queryClient: QueryClient;
const renderRow = () =>
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <OfferAlertsRow offerId={OFFER_ID} />
      </ThemeProvider>
    </QueryClientProvider>,
  );

const saved = (pushNotifications?: boolean) => ({
  isFavorite: true,
  favoriteId: FAVORITE_ID,
  ...(pushNotifications !== undefined && { pushNotifications }),
});

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  mockConsentStore.current = { data: { status: 'granted' } };
  mockGetCheck.mockReset().mockResolvedValue(saved(true));
  mockUpdate.mockReset().mockResolvedValue({});
  mockShow.mockReset();
});

afterEach(() => {
  queryClient.clear();
});

const theSwitch = () => screen.getByRole('switch', { name: en.favoriteBack.offerAlerts.title });

describe('OfferAlertsRow - when it shows', () => {
  it('shows the switch, on, for a saved offer with alerts on', async () => {
    renderRow();

    expect(await screen.findByTestId('offer-alerts-switch')).toBeTruthy();
    expect(theSwitch().props['value']).toBe(true);
    // Read by the switch's label and hint; hidden from the reader as plain text.
    expect(
      screen.getByText(en.favoriteBack.offerAlerts.body, { includeHiddenElements: true }),
    ).toBeTruthy();
    expect(mockGetCheck).toHaveBeenCalledWith('offer', OFFER_ID, expect.anything());
  });

  it('shows the switch off for a muted favourite', async () => {
    mockGetCheck.mockResolvedValue(saved(false));

    renderRow();

    await screen.findByTestId('offer-alerts-switch');
    expect(theSwitch().props['value']).toBe(false);
  });

  it('reads a favourite with no pushNotifications as on (the server default)', async () => {
    mockGetCheck.mockResolvedValue(saved());

    renderRow();

    await screen.findByTestId('offer-alerts-switch');
    expect(theSwitch().props['value']).toBe(true);
  });

  it.each([['unknown'], ['revoked']])(
    'shows nothing and reads nothing when consent is %s',
    async status => {
      setConsent({ status });

      renderRow();
      await act(async () => undefined);

      expect(screen.queryByTestId('offer-alerts-row')).toBeNull();
      expect(mockGetCheck).not.toHaveBeenCalled();
    },
  );

  it('hides a row already loaded once consent is revoked (Settings, another screen)', async () => {
    renderRow();
    await screen.findByTestId('offer-alerts-switch');

    act(() => setConsent({ status: 'revoked' }));

    expect(screen.queryByTestId('offer-alerts-row')).toBeNull();
  });

  it('shows nothing while the consent read is loading or failed', async () => {
    setConsent(undefined);

    renderRow();
    await act(async () => undefined);

    expect(screen.queryByTestId('offer-alerts-row')).toBeNull();
    expect(mockGetCheck).not.toHaveBeenCalled();
  });

  it('shows nothing while the favourite read is loading', () => {
    mockGetCheck.mockReturnValue(new Promise(() => undefined));

    renderRow();

    expect(screen.queryByTestId('offer-alerts-row')).toBeNull();
  });

  it('shows nothing when the favourite read fails', async () => {
    mockGetCheck.mockRejectedValue(new Error('network'));

    renderRow();
    await waitFor(() => expect(mockGetCheck).toHaveBeenCalled());
    await act(async () => undefined);

    expect(screen.queryByTestId('offer-alerts-row')).toBeNull();
  });

  it('shows nothing when the server says the offer is not saved', async () => {
    mockGetCheck.mockResolvedValue({ isFavorite: false });

    renderRow();
    await waitFor(() => expect(mockGetCheck).toHaveBeenCalled());
    await act(async () => undefined);

    expect(screen.queryByTestId('offer-alerts-row')).toBeNull();
  });
});

describe('OfferAlertsRow - the toggle', () => {
  it('sends preferences.pushNotifications alone, to this favourite, and flips at once', async () => {
    let finish: (() => void) | undefined;
    mockUpdate.mockReturnValue(new Promise<void>(resolve => (finish = resolve)));
    renderRow();
    await screen.findByTestId('offer-alerts-switch');

    fireEvent(theSwitch(), 'valueChange', false);

    await waitFor(() => expect(theSwitch().props['value']).toBe(false));
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledWith(FAVORITE_ID, {
      preferences: { pushNotifications: false },
    });
    // Disabled while the write runs: a second flip cannot race the first.
    expect(theSwitch().props['disabled']).toBe(true);
    await act(async () => finish?.());
    expect(theSwitch().props['value']).toBe(false);
    expect(mockShow).not.toHaveBeenCalled();
  });

  it('turns alerts back on with pushNotifications true', async () => {
    mockGetCheck.mockResolvedValue(saved(false));
    renderRow();
    await screen.findByTestId('offer-alerts-switch');

    fireEvent(theSwitch(), 'valueChange', true);

    await waitFor(() =>
      expect(mockUpdate).toHaveBeenCalledWith(FAVORITE_ID, {
        preferences: { pushNotifications: true },
      }),
    );
  });

  it('a failed write puts the switch back and shows the translated toast', async () => {
    mockUpdate.mockRejectedValue(new Error('network'));
    renderRow();
    await screen.findByTestId('offer-alerts-switch');

    fireEvent(theSwitch(), 'valueChange', false);

    await waitFor(() => expect(mockShow).toHaveBeenCalledTimes(1));
    expect(mockShow).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        text1: en.favorites.failedToUpdate,
        text2: en.favorites.checkConnection,
      }),
    );
    expect(theSwitch().props['value']).toBe(true);
    expect(theSwitch().props['disabled']).toBe(false);
  });
});
