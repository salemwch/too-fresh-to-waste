/**
 * The consumer's problem report on one order, or null when there is none.
 *
 * Shared by OrderDetails (which swaps "Report a problem" for a "reported" card)
 * and the report screen (which shows "already reported" instead of the form),
 * through one query key, so opening the form costs no second request. After a
 * successful report the screen seeds this key with the answer rather than
 * refetching it.
 */

import { useQuery } from '@tanstack/react-query';

import { Freshness } from '@/lib/react-query/freshness';

import { ordersService } from '../services/ordersService';
import { orderIssueQueryKey } from '../utils/orderQueryKeys';

import type { OrderIssueSummary } from '../types/orderIssue.types';

export function useOrderIssue(orderId: string, enabled: boolean) {
  return useQuery<OrderIssueSummary | null>({
    queryKey: orderIssueQueryKey(orderId),
    queryFn: ({ signal }) => ordersService.getIssue(orderId, signal),
    enabled,
    // Support changes a report's status by email, not second to second.
    staleTime: Freshness.SHORT,
  });
}
