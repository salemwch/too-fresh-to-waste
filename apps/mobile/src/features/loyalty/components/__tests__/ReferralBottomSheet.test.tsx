/**
 * The "Refer and earn" sheet opens on its link without a wait: the Loyalty
 * screen reads it ahead (usePrefetchReferralLink) and the sheet takes it from
 * the cache. Real hook and service over a mocked HTTP client.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, renderHook, screen } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';

const mockGet = jest.fn();
jest.mock('@/services/apiClient', () => ({
  apiClient: { get: (...a: unknown[]) => mockGet(...a) },
  unwrapBackendResponse: (r: { data: { data: unknown } }) => r.data.data,
}));

jest.mock('@react-native-clipboard/clipboard', () => ({ setString: jest.fn() }));

import { usePrefetchReferralLink } from '../../hooks/useReferralLink';
import { ReferralBottomSheet } from '../ReferralBottomSheet';

const LINK = 'https://toofreshtowaste.tn/r/ABC123';
const HIDDEN = { includeHiddenElements: true } as const;

const answer = () => Promise.resolve({ data: { data: { referralLink: LINK } } });

function newClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function wrapperFor(client: QueryClient) {
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>
      <ThemeProvider>{children}</ThemeProvider>
    </QueryClientProvider>
  );
}

function renderSheet(client: QueryClient, visible = true) {
  return render(<ReferralBottomSheet visible={visible} onClose={jest.fn()} />, {
    wrapper: wrapperFor(client),
  });
}

beforeEach(() => mockGet.mockReset());

describe('ReferralBottomSheet', () => {
  it('opens on the link read ahead, with one request and no skeleton', async () => {
    mockGet.mockImplementation(answer);
    const client = newClient();
    const { result } = renderHook(() => usePrefetchReferralLink(), {
      wrapper: wrapperFor(client),
    });
    await act(async () => result.current());

    renderSheet(client);

    expect(screen.getByText(LINK)).toBeTruthy();
    expect(screen.queryByTestId('referral-skeleton', HIDDEN)).toBeNull();
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(mockGet).toHaveBeenCalledWith('/loyalty/referral-link', expect.anything());
  });

  it('reads nothing while closed', () => {
    renderSheet(newClient(), false);
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('without a read ahead, holds an unseen skeleton, then shows the link', async () => {
    mockGet.mockImplementation(answer);
    renderSheet(newClient());

    expect(screen.getByTestId('referral-skeleton', HIDDEN)).toHaveStyle({ opacity: 0 });
    expect(await screen.findByText(LINK)).toBeTruthy();
    expect(screen.queryByTestId('referral-skeleton', HIDDEN)).toBeNull();
  });

  it('says the link failed, in words, when it cannot load', async () => {
    mockGet.mockRejectedValue(new Error('Network Error'));
    renderSheet(newClient());

    expect(await screen.findByText(en.errors.referralLinkFailed)).toBeTruthy();
    expect(screen.queryByText('Network Error')).toBeNull();
    expect(screen.queryByText(LINK)).toBeNull();
  });

  it('a second read ahead inside the freshness window sends nothing', async () => {
    mockGet.mockImplementation(answer);
    const client = newClient();
    const { result } = renderHook(() => usePrefetchReferralLink(), {
      wrapper: wrapperFor(client),
    });
    await act(async () => result.current());
    await act(async () => result.current());
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});
