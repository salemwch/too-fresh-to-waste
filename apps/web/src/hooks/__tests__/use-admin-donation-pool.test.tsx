import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';

import { isDonationRestartConflict, useResetDonationPool } from '../use-admin';
import { dashboardService } from '@/services/dashboard.service';

import type { DonationStats } from '@/types/dashboard';
import type { ReactNode } from 'react';

/**
 * The admin's restart archives every pool and opens a new round, so the
 * donation history changes with it: the page must not keep showing the
 * history from before the restart. The start-season action this replaced
 * marked it stale; the restart did not. The restart names the round the
 * admin saw, and a 409 (another admin restarted first) reloads the round.
 */

jest.mock('@/services/dashboard.service', () => ({
  dashboardService: { resetAdminDonationPool: jest.fn() },
}));

const mockReset = dashboardService.resetAdminDonationPool as jest.MockedFunction<
  typeof dashboardService.resetAdminDonationPool
>;

const HISTORY_KEY = ['admin', 'donation-history'];
const POOL_KEY = ['admin', 'donation-pool'];

/** A refused request as axios rejects it, with the API's error body. */
const refused = (status: number, code: string) =>
  Object.assign(new Error('Request failed'), {
    response: { status, data: { status, code, message: 'Refused' } },
  });

function setup() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  queryClient.setQueryData(HISTORY_KEY, [{ season: 1, pools: [] }]);
  queryClient.setQueryData(POOL_KEY, { season: 1, status: 'active' });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useResetDonationPool(), { wrapper });
  return { queryClient, result };
}

describe('useResetDonationPool', () => {
  beforeEach(() => mockReset.mockReset());

  it('restarts the round the admin saw, answers with the new one and marks the history stale', async () => {
    const { queryClient, result } = setup();
    const round = { season: 2, status: 'active' } as unknown as DonationStats;
    mockReset.mockResolvedValue({ data: { data: round } } as never);

    await act(async () => {
      await result.current.mutateAsync(1);
    });

    expect(mockReset).toHaveBeenCalledWith(1);
    expect(queryClient.getQueryData(POOL_KEY)).toEqual(round);
    expect(queryClient.getQueryState(HISTORY_KEY)?.isInvalidated).toBe(true);
  });

  it('no pool shown: the restart names no round', async () => {
    const { result } = setup();
    mockReset.mockResolvedValue({ data: { data: { season: 1 } } } as never);

    await act(async () => {
      await result.current.mutateAsync(undefined);
    });

    expect(mockReset).toHaveBeenCalledWith(undefined);
  });

  it('409 CONFLICT (another admin restarted first): the pool and the history are reloaded', async () => {
    const { queryClient, result } = setup();
    const conflict = refused(409, 'CONFLICT');
    mockReset.mockRejectedValue(conflict);

    await act(async () => {
      await expect(result.current.mutateAsync(1)).rejects.toBe(conflict);
    });

    expect(isDonationRestartConflict(conflict)).toBe(true);
    expect(queryClient.getQueryState(POOL_KEY)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(HISTORY_KEY)?.isInvalidated).toBe(true);
  });

  it('another failure changed nothing: the pool shown stays as it is', async () => {
    const { queryClient, result } = setup();
    const failure = refused(500, 'INTERNAL_ERROR');
    mockReset.mockRejectedValue(failure);

    await act(async () => {
      await expect(result.current.mutateAsync(1)).rejects.toBe(failure);
    });

    expect(isDonationRestartConflict(failure)).toBe(false);
    expect(queryClient.getQueryState(POOL_KEY)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(HISTORY_KEY)?.isInvalidated).toBe(false);
  });
});
