import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';

import { useResetDonationPool } from '../use-admin';
import { dashboardService } from '@/services/dashboard.service';

import type { DonationStats } from '@/types/dashboard';
import type { ReactNode } from 'react';

/**
 * The admin's restart archives every pool and opens a new round, so the
 * donation history changes with it: the page must not keep showing the
 * history from before the restart. The start-season action this replaced
 * marked it stale; the restart did not.
 */

jest.mock('@/services/dashboard.service', () => ({
  dashboardService: { resetAdminDonationPool: jest.fn() },
}));

const mockReset = dashboardService.resetAdminDonationPool as jest.MockedFunction<
  typeof dashboardService.resetAdminDonationPool
>;

const HISTORY_KEY = ['admin', 'donation-history'];
const POOL_KEY = ['admin', 'donation-pool'];

describe('useResetDonationPool', () => {
  it('answers with the new round and marks the donation history stale', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    queryClient.setQueryData(HISTORY_KEY, [{ season: 1, pools: [] }]);
    const round = { season: 2, status: 'active' } as unknown as DonationStats;
    mockReset.mockResolvedValue({ data: { data: round } } as never);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => useResetDonationPool(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync();
    });

    expect(queryClient.getQueryData(POOL_KEY)).toBe(round);
    expect(queryClient.getQueryState(HISTORY_KEY)?.isInvalidated).toBe(true);
  });
});
