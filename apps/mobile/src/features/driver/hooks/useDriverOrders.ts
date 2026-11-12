/**
 * Driver Orders Hooks
 * TanStack Query hooks for the driver delivery lifecycle.
 *
 * Every mutation invalidates `driverOrdersKeys.all`, which covers the available
 * pool, the active order, history and earnings — a single transition can change
 * all four, and they are cheap to refetch.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DeliveryFailureReason, DeliveryRecovery } from '../utils/deliveryCash';

import { Freshness } from '@/lib/react-query/freshness';
import { useQueryWithFocus } from '@/lib/react-query/hooks';
import { OWN_ERROR_UI_META } from '@/lib/react-query/mutationMeta';
import { Logger } from '@/utils/logger';

import { isDeliveryLockedError } from '../utils/deliveryCodeErrors';
import { isReportLocationError } from '../utils/driverReport';
import { readReportPosition, tryReadReportPosition } from '../utils/reportPosition';
import {
  driverService,
  type DriverAvailableOrder,
  type DriverReport,
  type DriverReportReason,
  type DriverEarningsSummary,
  type DriverOrderHistoryPage,
  type DriverProfile,
} from '../services/driver.service';

/**
 * Query key factory for driver data.
 * All keys nest under ['driver'] so one invalidate refreshes the whole feature.
 */
/** How often a locked active order is re-read, so support's unlock reaches the driver. */
const LOCKED_ORDER_REFETCH_MS = 30_000;

const driverOrdersKeys = {
  all: ['driver'] as const,
  profile: () => [...driverOrdersKeys.all, 'profile'] as const,
  available: (lat: number, lng: number) =>
    [...driverOrdersKeys.all, 'orders', 'available', lat, lng] as const,
  active: () => [...driverOrdersKeys.all, 'orders', 'active'] as const,
  history: (page: number) => [...driverOrdersKeys.all, 'orders', 'history', page] as const,
  earnings: () => [...driverOrdersKeys.all, 'earnings'] as const,
};

// ── Availability ────────────────────────────────────────────────────────────

/** The driver's profile, including the online flag that gates everything else. */
export function useDriverProfile() {
  return useQueryWithFocus(driverOrdersKeys.profile(), () => driverService.getProfile(), {
    staleTime: Freshness.LIVE,
  });
}

/**
 * Online/offline toggle.
 *
 * Optimistically flips the cached flag so the switch responds instantly, and
 * rolls back if the request fails — a switch that lags a round-trip feels broken.
 */
export function useSetOnlineStatus() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (isOnline: boolean) => driverService.setOnlineStatus(isOnline),

    onMutate: async (isOnline: boolean) => {
      await queryClient.cancelQueries({ queryKey: driverOrdersKeys.profile() });
      const previous = queryClient.getQueryData<DriverProfile>(driverOrdersKeys.profile());

      if (previous) {
        queryClient.setQueryData<DriverProfile>(driverOrdersKeys.profile(), {
          ...previous,
          isOnline,
        });
      }

      return { previous };
    },

    onError: (error, _isOnline, context) => {
      if (context?.previous) {
        queryClient.setQueryData(driverOrdersKeys.profile(), context.previous);
      }
      Logger.error('[useSetOnlineStatus] Failed to change status', undefined, error as Error);
    },

    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: driverOrdersKeys.all });
    },
  });
}

// ── Order pool ──────────────────────────────────────────────────────────────

/**
 * Available orders near the driver.
 *
 * Auto-refetches every 30s and on screen focus. Returns an empty list when the
 * driver is offline or already carrying an order — the screen renders a banner
 * for those cases rather than an empty-state.
 */
export function useAvailableOrders(lat: number, lng: number, enabled = true) {
  return useQueryWithFocus(
    driverOrdersKeys.available(lat, lng),
    () => driverService.getAvailableOrders(lat, lng),
    {
      enabled,
      refetchInterval: 30_000,
      refetchOnWindowFocus: true,
      staleTime: Freshness.REALTIME,
    },
  );
}

/**
 * The driver's in-progress delivery.
 *
 * This is the app-restart recovery path: accepted orders leave the available
 * pool, so without this query a driver who reopens the app mid-delivery would
 * see nothing.
 *
 * Polls only while the order is locked: the driver waits at the door with this
 * screen open, and nothing else would bring the code field back once support
 * has unlocked it.
 */
export function useActiveOrder(enabled = true) {
  return useQueryWithFocus(driverOrdersKeys.active(), () => driverService.getActiveOrder(), {
    enabled,
    refetchOnWindowFocus: true,
    staleTime: Freshness.REALTIME,
    refetchInterval: query =>
      query.state.data?.pickupLocked === true ? LOCKED_ORDER_REFETCH_MS : false,
  });
}

export function useDriverOrderHistory(page = 1) {
  return useQuery<DriverOrderHistoryPage>({
    queryKey: driverOrdersKeys.history(page),
    queryFn: () => driverService.getOrderHistory(page),
    staleTime: Freshness.SHORT,
  });
}

export function useDriverEarnings() {
  return useQueryWithFocus<DriverEarningsSummary>(
    driverOrdersKeys.earnings(),
    () => driverService.getEarnings(),
    { staleTime: Freshness.SHORT },
  );
}

// ── Lifecycle mutations ─────────────────────────────────────────────────────

/**
 * Accept an available order.
 *
 * No AbortController — per mobile rule #2, cleanup would abort the in-flight
 * POST and the driver would think the accept failed while the backend committed it.
 */
export function useAcceptOrder() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (orderId: string): Promise<DriverAvailableOrder> =>
      driverService.acceptOrder(orderId),

    onSuccess: data => {
      // Seed the active-order cache so the next screen renders without a refetch.
      queryClient.setQueryData(driverOrdersKeys.active(), data);
      void queryClient.invalidateQueries({ queryKey: driverOrdersKeys.all });
    },

    onError: error => {
      Logger.error('[useAcceptOrder] Failed to accept order', undefined, error as Error);
    },
  });
}

/** Confirm collection at the store: driver_assigned → out_for_delivery. */
export function useMarkPickedUp() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (orderId: string): Promise<DriverAvailableOrder> =>
      driverService.markPickedUp(orderId),

    onSuccess: data => {
      queryClient.setQueryData(driverOrdersKeys.active(), data);
      void queryClient.invalidateQueries({ queryKey: driverOrdersKeys.all });
    },

    onError: error => {
      Logger.error('[useMarkPickedUp] Failed to mark picked up', undefined, error as Error);
    },
  });
}

/** Complete the delivery with the customer's code: out_for_delivery → delivered. */
export function useMarkDelivered() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      orderId,
      deliveryCode,
    }: {
      orderId: string;
      deliveryCode: string;
    }): Promise<DriverAvailableOrder> => driverService.markDelivered(orderId, deliveryCode),

    onSuccess: () => {
      queryClient.setQueryData(driverOrdersKeys.active(), null);
      void queryClient.invalidateQueries({ queryKey: driverOrdersKeys.all });
    },

    onError: error => {
      // The attempt that locks answers before any reload: say so in the cache,
      // the one place the screen reads the lock from.
      if (isDeliveryLockedError(error)) {
        queryClient.setQueryData<DriverAvailableOrder | null>(driverOrdersKeys.active(), order =>
          order ? { ...order, pickupLocked: true } : order,
        );
      }
      Logger.error('[useMarkDelivered] Failed to mark delivered', undefined, error as Error);
    },
  });
}

/**
 * The delivery failed after pickup: out_for_delivery → cancelled, reason required.
 *
 * Sends where the driver was when the phone can say (one fix, bounded by its
 * timeout). A refused or failed location sends the failure without it: a
 * delivery that cannot finish is never held back by GPS.
 */
export function useFailDelivery() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      orderId,
      ...input
    }: {
      orderId: string;
      reason: DeliveryFailureReason;
      recovery: DeliveryRecovery;
      notes?: string;
    }): Promise<DriverAvailableOrder> => {
      const position = await tryReadReportPosition();
      const failed = await driverService.failDelivery(orderId, input, position);
      return failed;
    },

    onSuccess: () => {
      queryClient.setQueryData(driverOrdersKeys.active(), null);
      void queryClient.invalidateQueries({ queryKey: driverOrdersKeys.all });
    },

    onError: error => {
      Logger.error(
        '[useFailDelivery] Failed to report a failed delivery',
        undefined,
        error as Error,
      );
    },
  });
}

/**
 * A problem on the way that does not end the delivery: the order keeps its
 * status, so no cache changes on success.
 *
 * The GPS point is required by the API, so a refused or failed fix rejects
 * with a `ReportLocationError` and nothing is sent. The sheet says every
 * failure itself (`OWN_ERROR_UI_META`). A 404 means the order moved on (an
 * admin, a timeout): the active order is re-read so the screen follows.
 * `clientReportId` makes a retry safe: the API answers a repeat with the report
 * it already stored, so a lost response never files twice.
 */
export function useSendDriverReport() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      orderId,
      clientReportId,
      reason,
      note,
    }: {
      orderId: string;
      /** The sheet's id for this report, the same on every retry of it. */
      clientReportId: string;
      reason: DriverReportReason;
      note?: string;
    }): Promise<DriverReport> => {
      const position = await readReportPosition();
      const report = await driverService.sendReport(orderId, {
        clientReportId,
        reason,
        ...(note ? { note } : {}),
        ...position,
      });
      return report;
    },

    meta: OWN_ERROR_UI_META,

    onError: error => {
      // No fix is the phone's state, not a fault: nothing was sent.
      if (isReportLocationError(error)) {
        Logger.debug('[useSendDriverReport] No location, report not sent', {
          denied: error.denied,
        });
        return;
      }
      const status = (error as { response?: { status?: unknown } }).response?.status;
      if (status === 404) {
        void queryClient.invalidateQueries({ queryKey: driverOrdersKeys.active() });
      }
      Logger.error('[useSendDriverReport] Failed to send a report', undefined, error as Error);
    },
  });
}

/** Drop the order back into the pool. Before pickup only - see driverService.unassignOrder. */
export function useUnassignOrder() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      orderId,
      reason,
    }: {
      orderId: string;
      reason?: string;
    }): Promise<DriverAvailableOrder> => driverService.unassignOrder(orderId, reason),

    onSuccess: () => {
      queryClient.setQueryData(driverOrdersKeys.active(), null);
      void queryClient.invalidateQueries({ queryKey: driverOrdersKeys.all });
    },

    onError: error => {
      Logger.error('[useUnassignOrder] Failed to unassign', undefined, error as Error);
    },
  });
}
