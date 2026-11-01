/**
 * The consent read and the answer, over the HTTP client: the real service,
 * unwrap, query and cache run.
 */

import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import i18next from 'i18next';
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

import { consentTextVersion } from '../../services/consentService';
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

  it('reads an answer without favoriteBack as a failed read, not as a spinner forever', async () => {
    mockGet.mockResolvedValue({ data: { data: {} } });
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
  ] as const)(
    "PUTs %s from %s with that place's text version, in English",
    async (decision, source) => {
      mockPut.mockResolvedValue(envelope({ status: 'granted', promptEligible: false }));
      const { result } = renderHook(() => useDecideFavoriteBack(), { wrapper });

      await act(() => result.current.mutateAsync({ decision, source }));

      expect(mockPut).toHaveBeenCalledWith('/notifications/consents/favorite-back', {
        decision,
        source,
        textVersion: `${source === 'settings' ? 'settings-v1' : 'sheet-b-v1'}-en`,
      });
    },
  );

  it.each(['fr', 'ar'])('names the language the wording was read in (%s)', async language => {
    i18next.addResourceBundle(language, 'translation', { any: 'x' });
    await act(() => i18next.changeLanguage(language).then(() => undefined));
    try {
      mockPut.mockResolvedValue(envelope({ status: 'granted', promptEligible: false }));
      const { result } = renderHook(() => useDecideFavoriteBack(), { wrapper });
      await act(() => result.current.mutateAsync({ decision: 'granted', source: 'settings' }));
      expect(mockPut.mock.calls[0]?.[1]).toEqual(
        expect.objectContaining({ textVersion: `settings-v1-${language}` }),
      );
    } finally {
      await act(() => i18next.changeLanguage('en').then(() => undefined));
      i18next.removeResourceBundle(language, 'translation');
    }
  });

  it('fails at once offline instead of waiting for the connection', async () => {
    onlineManager.setOnline(false);
    try {
      mockPut.mockRejectedValue(new Error('Network Error'));
      const { result } = renderHook(() => useDecideFavoriteBack(), { wrapper });
      await act(async () => {
        await expect(
          result.current.mutateAsync({ decision: 'granted', source: 'first_save_sheet' }),
        ).rejects.toBeDefined();
      });
      expect(mockPut).toHaveBeenCalledTimes(1);
    } finally {
      onlineManager.setOnline(true);
    }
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

  it.each([
    ['granted', 'unknown', 'granted'],
    ['revoked', 'granted', 'revoked'],
    ['not_now', 'unknown', 'unknown'],
    ['not_now', 'revoked', 'revoked'],
  ] as const)(
    '%s from %s shows %s in the cache before the server answers, and asks no more',
    async (decision, from, shown) => {
      client.setQueryData(CONSENTS_KEY, { favoriteBack: { status: from, promptEligible: true } });
      mockPut.mockReturnValue(new Promise(() => undefined));
      const { result } = renderHook(() => useDecideFavoriteBack(), { wrapper });

      act(() => {
        result.current.mutate({ decision, source: 'first_save_sheet' });
      });

      await waitFor(() =>
        expect(client.getQueryData(CONSENTS_KEY)).toEqual({
          favoriteBack: { status: shown, promptEligible: false },
        }),
      );
      expect(result.current.isPending).toBe(true);
    },
  );

  it('puts the earlier consent back when the answer fails after showing it', async () => {
    const before = { favoriteBack: { status: 'unknown', promptEligible: true } };
    client.setQueryData(CONSENTS_KEY, before);
    let fail!: (e: Error) => void;
    mockPut.mockReturnValue(new Promise((_r, reject) => (fail = reject)));
    const { result } = renderHook(() => useDecideFavoriteBack(), { wrapper });

    let done!: Promise<unknown>;
    act(() => {
      done = result.current
        .mutateAsync({ decision: 'granted', source: 'first_save_sheet' })
        .catch(() => undefined);
    });
    await waitFor(() =>
      expect(client.getQueryData(CONSENTS_KEY)).toEqual({
        favoriteBack: { status: 'granted', promptEligible: false },
      }),
    );

    await act(async () => {
      fail(new Error('500'));
      await done;
    });
    expect(client.getQueryData(CONSENTS_KEY)).toEqual(before);
  });

  it('a read in flight when the answer starts cannot overwrite it', async () => {
    client.setQueryData(CONSENTS_KEY, {
      favoriteBack: { status: 'unknown', promptEligible: true },
    });
    let answerRead!: (v: unknown) => void;
    mockGet.mockReturnValue(new Promise(resolve => (answerRead = resolve)));
    void client.refetchQueries({ queryKey: CONSENTS_KEY });
    mockPut.mockReturnValue(new Promise(() => undefined));
    const { result } = renderHook(() => useDecideFavoriteBack(), { wrapper });

    act(() => {
      result.current.mutate({ decision: 'granted', source: 'settings' });
    });
    await waitFor(() =>
      expect(client.getQueryData(CONSENTS_KEY)).toEqual({
        favoriteBack: { status: 'granted', promptEligible: false },
      }),
    );
    await act(async () => {
      answerRead(envelope({ status: 'unknown', promptEligible: true }));
    });
    expect(client.getQueryData(CONSENTS_KEY)).toEqual({
      favoriteBack: { status: 'granted', promptEligible: false },
    });
  });
});

describe('consentTextVersion', () => {
  it.each([
    ['first_save_sheet', 'en', 'sheet-b-v1-en'],
    ['first_save_sheet', 'ar', 'sheet-b-v1-ar'],
    ['settings', 'fr', 'settings-v1-fr'],
    ['settings', 'FR', 'settings-v1-fr'],
    ['settings', undefined, 'settings-v1-en'],
    ['settings', 'en-US', 'settings-v1-en'],
    ['settings', '../x', 'settings-v1-en'],
  ] as const)('%s in %s -> %s', (source, language, expected) => {
    expect(consentTextVersion(source, language)).toBe(expected);
  });
});
