import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';

import { dashboardKeys } from '../use-merchant-dashboard';
import { useMerchantWins } from '../use-merchant-wins';
import { dashboardService, type MerchantWins } from '@/services/dashboard.service';
import { useAuthStore } from '@/lib/auth';

import type { ReactNode } from 'react';

/**
 * The backend-to-web seam for My wins. The page test mocks this hook
 * wholesale, so this suite is what holds the envelope depth, the shop the
 * request is for, and that the cache keeps each shop and period apart.
 */

jest.mock('@/services/dashboard.service', () => ({
  dashboardService: { getMerchantWins: jest.fn() },
}));

const mockGetMerchantWins = dashboardService.getMerchantWins as jest.MockedFunction<
  typeof dashboardService.getMerchantWins
>;

const WINS = { period: 'month', earned: 90 } as MerchantWins;

/** The axios-shaped response: the backend envelope under `data`, the payload under its `data`. */
function envelope(data: MerchantWins) {
  return {
    data: { status: 200, message: 'Wins retrieved successfully', data },
    status: 200,
  } as unknown as Awaited<ReturnType<typeof dashboardService.getMerchantWins>>;
}

let queryClient: QueryClient;
function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

describe('useMerchantWins', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    useAuthStore.setState({ activeEstablishmentId: null });
    mockGetMerchantWins.mockResolvedValue(envelope(WINS));
  });

  it('unwraps the payload from response.data.data, not response.data', async () => {
    const { result } = renderHook(() => useMerchantWins('month'), { wrapper });

    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data).toEqual(WINS);
  });

  it('asks for the shop the merchant is looking at, and caches it under that shop', async () => {
    useAuthStore.setState({ activeEstablishmentId: 'shop-1' });

    const { result } = renderHook(() => useMerchantWins('all'), { wrapper });

    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(mockGetMerchantWins).toHaveBeenCalledWith('all', 'shop-1');
    expect(queryClient.getQueryData(dashboardKeys.wins('all', 'shop-1'))).toEqual(WINS);
    expect(queryClient.getQueryData(dashboardKeys.wins('all'))).toBeUndefined();
  });

  it('with no shop picked, asks for all shops', async () => {
    const { result } = renderHook(() => useMerchantWins('month'), { wrapper });

    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(mockGetMerchantWins).toHaveBeenCalledWith('month', undefined);
  });

  it('does not refetch on remount within a minute', async () => {
    const first = renderHook(() => useMerchantWins('month'), { wrapper });
    await waitFor(() => expect(first.result.current.data).toBeDefined());
    first.unmount();

    const second = renderHook(() => useMerchantWins('month'), { wrapper });

    expect(second.result.current.data).toEqual(WINS);
    expect(mockGetMerchantWins).toHaveBeenCalledTimes(1);
  });
});
