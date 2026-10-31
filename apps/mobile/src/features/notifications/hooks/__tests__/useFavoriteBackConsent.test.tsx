/**
 * The consent read and the answer, over the HTTP client: the real service,
 * unwrap, query and cache run.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import React from 'react';

const mockGet = jest.fn();
const mockPut = jest.fn();
jest.mock('@/services/apiClient', () => ({
  apiClient: {
    get: (...a: unknown[]) => mockGet(...a),
    put: (...a: unknown[]) => mockPut(...a),
  },
  unwrapBackendResponse: (r: { data: { data: unknown } }) => r.data.data,
}));

import { CONSENT_TEXT_VERSION } from '../../services/consentService';
import {
  CONSENTS_KEY,
  useDecideFavoriteBack,
  useFavoriteBackConsent,
} from '../useFavoriteBackConsent';

const envelope = (favoriteBack: { status: string; promptEligible: boolean }) => ({
  data: { data: { favoriteBack } },
});

let client: QueryClient;
const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

beforeEach(() => {
  jest.clearAllMocks();
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
});
afterEach(() => client.clear());

describe('useFavoriteBackConsent', () => {
  it('reads GET /notifications/consents and selects favoriteBack', async () => {
    mockGet.mockResolvedValue(envelope({ status: 'unknown', promptEligible: true }));
    const { result } = renderHook(() => useFavoriteBackConsent(), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual({ status: 'unknown', promptEligible: true });
    expect(mockGet).toHaveBeenCalledWith('/notifications/consents', expect.anything());
  });

  it('leaves data undefined when the read fails ("do not ask")', async () => {
    mockGet.mockRejectedValue(new Error('500'));
    const { result } = renderHook(() => useFavoriteBackConsent(), { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
  });

  it('does not read while disabled', () => {
    renderHook(() => useFavoriteBackConsent(false), { wrapper });
    expect(mockGet).not.toHaveBeenCalled();
  });
});

describe('useDecideFavoriteBack', () => {
  it.each([
    ['granted', 'first_save_sheet'],
    ['not_now', 'first_save_sheet'],
    ['revoked', 'settings'],
  ] as const)("PUTs %s from %s with that place's text version", async (decision, source) => {
    mockPut.mockResolvedValue(envelope({ status: 'granted', promptEligible: false }));
    const { result } = renderHook(() => useDecideFavoriteBack(), { wrapper });

    await act(() => result.current.mutateAsync({ decision, source }));

    expect(mockPut).toHaveBeenCalledWith('/notifications/consents/favorite-back', {
      decision,
      source,
      textVersion: CONSENT_TEXT_VERSION[source],
    });
  });

  it("seeds the read with the server's answer", async () => {
    mockPut.mockResolvedValue(envelope({ status: 'granted', promptEligible: false }));
    const { result } = renderHook(() => useDecideFavoriteBack(), { wrapper });

    await act(() => result.current.mutateAsync({ decision: 'granted', source: 'settings' }));

    expect(client.getQueryData(CONSENTS_KEY)).toEqual({
      favoriteBack: { status: 'granted', promptEligible: false },
    });
  });

  it('leaves the cached consent as it was when the answer fails', async () => {
    const before = { favoriteBack: { status: 'unknown', promptEligible: true } };
    client.setQueryData(CONSENTS_KEY, before);
    mockPut.mockRejectedValue(new Error('500'));
    const { result } = renderHook(() => useDecideFavoriteBack(), { wrapper });

    await act(async () => {
      await expect(
        result.current.mutateAsync({ decision: 'granted', source: 'first_save_sheet' }),
      ).rejects.toBeDefined();
    });
    expect(client.getQueryData(CONSENTS_KEY)).toEqual(before);
  });
});
