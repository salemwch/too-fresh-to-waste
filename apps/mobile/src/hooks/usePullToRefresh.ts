import { useCallback, useState } from 'react';

/**
 * A RefreshControl's state: `refreshing` is true only while a refresh the user
 * pulled for is running. React Query's `isRefetching` is true for every
 * background refetch as well (screen focus, polling, an invalidation), so a
 * RefreshControl bound to it spins when nobody pulled.
 *
 * The callback may return a promise (the wheel stays until it settles, either
 * way) or nothing (the wheel goes at once). A failure is the query's to show:
 * it is swallowed here so it cannot surface as an unhandled rejection.
 */
export function usePullToRefresh(refresh: () => unknown): {
  refreshing: boolean;
  onRefresh: () => void;
} {
  const [refreshing, setRefreshing] = useState(false);

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    void new Promise(resolve => resolve(refresh()))
      .catch(() => undefined)
      .finally(() => setRefreshing(false));
  }, [refresh]);

  return { refreshing, onRefresh };
}
