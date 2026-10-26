/**
 * useSeasonProgress / useMarkLockedInSeen - the season card's data, over the
 * HTTP seam: the real service, query and cache run; only the client is faked.
 *
 * - The progress is asked only while a season runs (`enabled`), and a null
 *   payload (no season in play) is null, not an error.
 * - Marking the sheet seen names its season and marks the cached progress at
 *   once, so the sheet cannot reopen on a refocus while the POST is in flight.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import React from 'react';

import { useMarkLockedInSeen, useSeasonProgress } from '../useSeasonProgress';

import type { SeasonProgress } from '../../services/seasonProgressService';

const mockGet = jest.fn();
const mockPost = jest.fn();
jest.mock('@/services/apiClient', () => ({
  apiClient: {
    get: (...a: unknown[]) => mockGet(...a),
    post: (...a: unknown[]) => mockPost(...a),
  },
  unwrapBackendResponse: (r: { data: { data: unknown } }) => r.data.data,
}));

const KEY = ['loyalty', 'season-progress'];

const progress = (over: Partial<SeasonProgress> = {}): SeasonProgress => ({
  cycleId: 'c2',
  startsAt: '2026-10-01T00:00:00.000Z',
  endsAt: '2026-12-31T00:00:00.000Z',
  minimumBags: 18,
  recipientCount: 3,
  discountPercent: 10,
  bagsThisSeason: 18,
  bagsToQualify: 0,
  qualified: true,
  rank: 1,
  prizeNow: true,
  winsOnceQualified: true,
  lockedInSeen: false,
  ...over,
});

let queryClient: QueryClient;
const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
});

afterEach(() => {
  queryClient.clear();
});

describe('useSeasonProgress', () => {
  it('reads the progress from GET /loyalty/season-progress', async () => {
    mockGet.mockResolvedValue({ data: { status: 200, message: 'ok', data: progress() } });

    const { result } = renderHook(() => useSeasonProgress(true), { wrapper });

    await waitFor(() => expect(result.current.data).toEqual(progress()));
    expect(mockGet.mock.calls[0]?.[0]).toBe('/loyalty/season-progress');
  });

  it('is null with no season in play, not an error', async () => {
    mockGet.mockResolvedValue({ data: { status: 200, message: 'ok', data: null } });

    const { result } = renderHook(() => useSeasonProgress(true), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toBeNull();
    expect(result.current.isError).toBe(false);
  });

  it('asks nothing while no season runs', () => {
    const { result } = renderHook(() => useSeasonProgress(false), { wrapper });

    expect(mockGet).not.toHaveBeenCalled();
    expect(result.current.data).toBeUndefined();
  });

  it('fails into the error state when the request fails', async () => {
    mockGet.mockRejectedValue(new Error('Network Error'));

    const { result } = renderHook(() => useSeasonProgress(true), { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
  });
});

describe('useMarkLockedInSeen', () => {
  it('names the season in the POST body', async () => {
    mockPost.mockResolvedValue({ data: { status: 204 } });

    const { result } = renderHook(() => useMarkLockedInSeen(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync('c2');
    });

    expect(mockPost).toHaveBeenCalledWith('/loyalty/season-progress/locked-in-seen', {
      cycleId: 'c2',
    });
  });

  it('marks the cached progress seen before the request settles', async () => {
    queryClient.setQueryData(KEY, progress());
    // Never settles: what the screen sees while the POST is in flight.
    mockPost.mockReturnValue(new Promise(() => undefined));

    const { result } = renderHook(() => useMarkLockedInSeen(), { wrapper });
    act(() => {
      result.current.mutate('c2');
    });

    await waitFor(() =>
      expect(queryClient.getQueryData<SeasonProgress>(KEY)?.lockedInSeen).toBe(true),
    );
  });

  it('leaves the cache alone when it holds another season', async () => {
    queryClient.setQueryData(KEY, progress({ cycleId: 'c3' }));
    mockPost.mockResolvedValue({ data: { status: 204 } });

    const { result } = renderHook(() => useMarkLockedInSeen(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync('c2');
    });

    expect(queryClient.getQueryData<SeasonProgress>(KEY)?.lockedInSeen).toBe(false);
  });
});
