'use client';

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { adminKeys } from '@/hooks/use-admin';
import { notificationEngineService } from '@/services/notification-engine.service';
import type {
  CopyPreviewResult,
  EngineCopy,
  EngineSettings,
  EngineSettingsVersion,
} from '@/types/notification-engine';

/** Settings change when an admin saves; a minute survives tab switching without hiding a colleague's save for long. */
const SETTINGS_STALE_TIME = 60 * 1000;
/** Daily counters move as pushes go out; five minutes is fresh enough for a report. */
const STATS_STALE_TIME = 5 * 60 * 1000;
/** A preview of the same draft renders the same forms (a real offer may change; the admin re-checks by editing). */
const PREVIEW_STALE_TIME = 60 * 1000;
const HISTORY_LIMIT = 20;

export function useEngineSettings() {
  return useQuery({
    queryKey: adminKeys.engineSettings(),
    queryFn: () => notificationEngineService.getSettings().then(r => r.data.data),
    staleTime: SETTINGS_STALE_TIME,
  });
}

export function useEngineHistory(enabled: boolean) {
  return useQuery({
    queryKey: adminKeys.engineHistory(),
    queryFn: () => notificationEngineService.getHistory(HISTORY_LIMIT).then(r => r.data.data),
    staleTime: SETTINGS_STALE_TIME,
    enabled,
  });
}

export function useEngineCopy(enabled: boolean) {
  return useQuery({
    queryKey: adminKeys.engineCopy(),
    queryFn: () => notificationEngineService.getCopy().then(r => r.data.data),
    staleTime: SETTINGS_STALE_TIME,
    enabled,
  });
}

/**
 * Settings and wording share one version counter: a save of either moves it,
 * so the other's cached `version` (its next `baseVersion`) is refetched.
 */
function useVersionMoved() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: adminKeys.engineSettings() });
    void qc.invalidateQueries({ queryKey: adminKeys.engineCopy() });
    void qc.invalidateQueries({ queryKey: adminKeys.engineHistory() });
  };
}

/**
 * The version a save returned, written into its own cache entry before the
 * refetch: until that lands the form shows what was saved, never the values
 * from before the save under a "Saved as version N" toast.
 */
function useWriteSettings() {
  const qc = useQueryClient();
  return (saved: EngineSettingsVersion) => {
    qc.setQueryData(adminKeys.engineSettings(), saved);
  };
}

export function useSaveEngineSettings() {
  const moved = useVersionMoved();
  const write = useWriteSettings();
  return useMutation({
    mutationFn: (payload: { baseVersion: number; reason: string; settings: EngineSettings }) =>
      notificationEngineService.saveSettings(payload).then(r => r.data.data),
    onSuccess: write,
    onSettled: moved,
  });
}

export function useRollbackEngineSettings() {
  const moved = useVersionMoved();
  const write = useWriteSettings();
  return useMutation({
    mutationFn: ({
      version,
      ...payload
    }: {
      version: number;
      baseVersion: number;
      reason: string;
    }) => notificationEngineService.rollback(version, payload).then(r => r.data.data),
    onSuccess: write,
    onSettled: moved,
  });
}

export function useSaveEngineCopy() {
  const qc = useQueryClient();
  const moved = useVersionMoved();
  return useMutation({
    mutationFn: (payload: { baseVersion: number; reason: string; copy: Record<string, unknown> }) =>
      notificationEngineService.saveCopy(payload).then(r => r.data.data),
    // The stored wording as the server kept it (trimmed, tags stripped), not as it was typed.
    onSuccess: (saved: EngineCopy) => {
      qc.setQueryData(adminKeys.engineCopy(), saved);
    },
    onSettled: moved,
  });
}

/**
 * The server's render of a wording draft: the 72 worst cases, or one real offer
 * in every language, with the draft's violations. `copyKey` is the draft as
 * JSON, so the key changes exactly when the draft does; a superseded request
 * is cancelled through the query's signal.
 */
export function useCopyPreview(
  copy: Record<string, unknown>,
  copyKey: string,
  offerId: string | null,
  enabled: boolean,
) {
  return useQuery({
    queryKey: adminKeys.engineCopyPreview(copyKey, offerId),
    queryFn: async ({ signal }): Promise<CopyPreviewResult> => {
      if (offerId === null) {
        const r = await notificationEngineService.previewExamples(copy, signal);
        return { ...r.data.data, sendableNow: null, reason: null };
      }
      const r = await notificationEngineService.previewOffer(offerId, copy, signal);
      return r.data.data;
    },
    staleTime: PREVIEW_STALE_TIME,
    // The last render stays on screen while the next draft of the same source renders (no
    // flicker per keystroke). Never across sources: the examples are not an offer's push,
    // and offer A's push is not offer B's. The key's last part is the offer id (null: examples).
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey.at(-1) === offerId ? previous : undefined,
    retry: false,
    enabled,
  });
}

export function useEngineStats(from: string, to: string) {
  return useQuery({
    queryKey: adminKeys.engineStats(from, to),
    queryFn: () => notificationEngineService.getStats(from, to).then(r => r.data.data),
    staleTime: STATS_STALE_TIME,
    placeholderData: keepPreviousData,
  });
}
