/**
 * The leaderboard consent sheet never waits on the network: a tap closes it
 * and writes the answer to the cache at once, the PATCH runs behind it, and a
 * failed save rolls the cache back and says so. Real hook and service over a
 * mocked HTTP client whose answer the test releases by hand.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';

const mockPatch = jest.fn();
jest.mock('@/services/apiClient', () => ({
  apiClient: { patch: (...a: unknown[]) => mockPatch(...a) },
  unwrapBackendResponse: (r: { data: { data: unknown } }) => r.data.data,
}));

const mockErrorToast = jest.fn();
jest.mock('@/utils/toast', () => ({
  showErrorToast: (...a: unknown[]) => mockErrorToast(...a),
  ToastHost: () => null,
}));

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<Record<string, unknown>>('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

import { PrivacyConsentModal } from '../PrivacyConsentModal';

const ACCOUNT_KEY = ['loyalty', 'account'];
const UNSET = { points: 40, leaderboardConsent: { given: false, showRealName: false } };

interface Pending {
  resolve: () => void;
  reject: (e: unknown) => void;
}

function deferPatch(): Pending {
  const pending = {} as Pending;
  mockPatch.mockImplementationOnce(
    () =>
      new Promise<void>((resolve, reject) => {
        pending.resolve = resolve;
        pending.reject = reject;
      }),
  );
  return pending;
}

/** Lets the mutation and React Query's batched notifications settle. */
const flush = () => act(() => new Promise<void>(r => setTimeout(r, 0)));

function renderSheet() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  client.setQueryData(ACCOUNT_KEY, UNSET);
  const onConsentSaved = jest.fn();
  render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <PrivacyConsentModal visible onConsentSaved={onConsentSaved} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return { client, onConsentSaved };
}

beforeEach(() => {
  mockPatch.mockReset();
  mockErrorToast.mockReset();
});

describe.each([
  { button: en.leaderboard.showNameAndPhoto, showRealName: true },
  { button: en.leaderboard.stayAnonymous, showRealName: false },
])('"$button"', ({ button, showRealName }) => {
  it('closes the sheet and records the answer before the server replies', async () => {
    const pending = deferPatch();
    const { client, onConsentSaved } = renderSheet();

    fireEvent.press(screen.getByText(button));

    expect(onConsentSaved).toHaveBeenCalledTimes(1);
    await flush();
    expect(client.getQueryData(ACCOUNT_KEY)).toEqual({
      ...UNSET,
      leaderboardConsent: { given: true, showRealName },
    });
    expect(mockPatch).toHaveBeenCalledWith('/loyalty/leaderboard-consent', { showRealName });

    await act(async () => pending.resolve());
    await flush();
    expect(mockErrorToast).not.toHaveBeenCalled();
  });

  it('a failed save rolls the answer back and says so', async () => {
    const pending = deferPatch();
    const { client, onConsentSaved } = renderSheet();

    fireEvent.press(screen.getByText(button));
    await flush();
    await act(async () => pending.reject(new Error('offline')));
    await flush();

    expect(onConsentSaved).toHaveBeenCalledTimes(1);
    expect(client.getQueryData(ACCOUNT_KEY)).toEqual(UNSET);
    expect(mockErrorToast).toHaveBeenCalledWith(en.leaderboard.consentSaveFailed);
  });
});

it('never shows a spinner or a disabled button while the save is out', async () => {
  deferPatch();
  renderSheet();

  fireEvent.press(screen.getByText(en.leaderboard.stayAnonymous));
  await flush();

  expect(screen.queryByRole('progressbar')).toBeNull();
  for (const label of [en.leaderboard.showNameAndPhoto, en.leaderboard.stayAnonymous]) {
    expect(screen.getByRole('button', { name: label })).toBeEnabled();
  }
});
