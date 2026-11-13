'use client';

import { useQuery } from '@tanstack/react-query';

import { dashboardKeys } from '@/hooks/use-merchant-dashboard';
import { useAuthStore } from '@/lib/auth';
import { dashboardService, type MerchantWins } from '@/services/dashboard.service';
import type { SalesPeriod } from '@/types/payments';

/** The two periods the My wins page offers. */
export type WinsPeriod = Extract<SalesPeriod, 'month' | 'all'>;

/**
 * Everything the My wins page shows, in one request.
 * Backend: GET /merchant-wins?period=&establishmentId=
 */
export function useMerchantWins(period: WinsPeriod) {
  const estId = useAuthStore(s => s.activeEstablishmentId) ?? undefined;
  return useQuery({
    queryKey: dashboardKeys.wins(period, estId),
    queryFn: async (): Promise<MerchantWins> => {
      const response = await dashboardService.getMerchantWins(period, estId);
      return response.data.data;
    },
    staleTime: 60 * 1000,
  });
}
