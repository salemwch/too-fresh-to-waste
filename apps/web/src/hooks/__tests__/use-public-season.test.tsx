import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';

import { apiClient } from '@/lib/api-client';

import { usePublicSeason } from '../use-public';

import type { PublicSeason } from '@/types/public';
import type { ReactNode } from 'react';

/**
 * The backend-to-web seam for the homepage jar.
 *
 * The Rewards tests mock `usePublicSeason` wholesale and the backend tests stop
 * at the controller, so this is the one place that checks the request goes to
 * `/public/season` and the payload is unwrapped at the right depth. Either
 * mistake would not throw: the jar would simply draw empty, which is the state
 * the section shows on purpose when there is no season.
 */

jest.mock('@/lib/api-client', () => ({
  apiClient: { get: jest.fn() },
}));

const mockGet = apiClient.get as jest.MockedFunction<typeof apiClient.get>;

const SEASON: PublicSeason = {
  target: 30000,
  rescued: 18300,
  endsAt: '2027-04-01T00:00:00.000Z',
  goalMet: false,
};

/** The axios response: the backend envelope sits in `data`, the payload in its `data`. */
const envelope = (data: PublicSeason | null) => ({
  data: { status: 200, message: 'Season progress retrieved successfully', data },
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
);

afterEach(() => mockGet.mockReset());

it('asks /public/season and hands the jar the payload, not the envelope', async () => {
  mockGet.mockResolvedValue(envelope(SEASON) as never);

  const { result } = renderHook(() => usePublicSeason(), { wrapper });

  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(mockGet).toHaveBeenCalledWith('/public/season');
  expect(result.current.data).toEqual(SEASON);
});

it('passes "no season" through as null, which the jar reads as empty', async () => {
  mockGet.mockResolvedValue(envelope(null) as never);

  const { result } = renderHook(() => usePublicSeason(), { wrapper });

  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data).toBeNull();
});
