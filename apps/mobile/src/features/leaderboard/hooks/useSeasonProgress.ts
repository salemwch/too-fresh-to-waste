import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { Freshness } from '@/lib/react-query/freshness';

import { seasonProgressService, type SeasonProgress } from '../services/seasonProgressService';

const SEASON_PROGRESS_KEY = ['loyalty', 'season-progress'] as const;

/**
 * The caller's race for the season's grand prize: bags against the bar, rank,
 * and whether they would win now. `data` is null when no season is in play.
 * Only asked while a season runs (`enabled`), so the closed-season screen
 * makes no request for it.
 */
export function useSeasonProgress(enabled = true) {
  return useQuery({
    queryKey: SEASON_PROGRESS_KEY,
    queryFn: ({ signal }) => seasonProgressService.getSeasonProgress(signal),
    enabled,
    staleTime: Freshness.SHORT,
    gcTime: 5 * 60_000,
  });
}

/**
 * Records that the "spot locked in" sheet was shown, so it is not shown again
 * this season on any device. Fire and forget: no AbortController, and the
 * cached progress is marked at once so the sheet cannot reopen while the
 * request is in flight.
 */
export function useMarkLockedInSeen() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (cycleId: string) => seasonProgressService.markLockedInSeen(cycleId),
    onMutate: (cycleId: string) => {
      queryClient.setQueryData<SeasonProgress | null>(SEASON_PROGRESS_KEY, progress =>
        progress?.cycleId === cycleId ? { ...progress, lockedInSeen: true } : progress,
      );
    },
  });
}
