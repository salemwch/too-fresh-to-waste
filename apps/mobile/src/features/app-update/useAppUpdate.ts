import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AppState, Linking } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import axios from 'axios';

import { environment } from '@/config/environment';
import { Freshness } from '@/lib/react-query/freshness';
import { appBuild } from '@/native/AppBuild';
import {
  completePlayUpdate,
  getPlayUpdateInfo,
  isInAppUpdateSupported,
  onPlayInstallState,
  startPlayUpdate,
  type PlayUpdateInfo,
} from '@/native/InAppUpdate';
import { Logger } from '@/utils/logger';

import { decideUpdate, type UpdateDecision } from './decideUpdate';
import { isUpdateRequiredByServer, subscribeUpdateRequired } from './updateRequiredSignal';

/** The Play listing, used when Play's own flows cannot run. */
const DEFAULT_UPDATE_URL = 'https://play.google.com/store/apps/details?id=com.toofreshtowaste.app';

interface BuildPolicy {
  minVersionCode: number;
  updateUrl: string;
}

/** What a failed or malformed read is taken as: no minimum. A 426 still forces. */
const NO_POLICY: BuildPolicy = Object.freeze({ minVersionCode: 0, updateUrl: DEFAULT_UPDATE_URL });

export const BUILD_POLICY_QUERY_KEY = ['config', 'app-version'] as const;

function toPolicy(data: unknown): BuildPolicy {
  const body = (data ?? {}) as { minVersionCode?: unknown; updateUrl?: unknown };
  const min = body.minVersionCode;
  const url = body.updateUrl;
  return {
    minVersionCode: typeof min === 'number' && Number.isInteger(min) && min > 0 ? min : 0,
    updateUrl: typeof url === 'string' && url.startsWith('https://') ? url : DEFAULT_UPDATE_URL,
  };
}

/** Play's flows end in a final status; past one, Play is asked again. */
const SETTLED_INSTALL = new Set(['installed', 'failed', 'canceled']);

export interface AppUpdateState {
  readonly decision: UpdateDecision;
  /** The banner (optional / downloading / ready), unless that state was dismissed. */
  readonly bannerVisible: boolean;
  /** Mandatory: Play's immediate flow, else the Store. Optional: the flexible download. */
  readonly startUpdate: () => void;
  /** Installs a downloaded flexible update (Play restarts the app). */
  readonly installUpdate: () => void;
  readonly dismissBanner: () => void;
}

/**
 * Keeps the installed build current through Google Play in-app updates, held
 * to the API's minimum build. Checked at launch and every time the app comes
 * back to the foreground, as Play's guide asks for both flows.
 * https://developer.android.com/guide/playcore/in-app-updates/kotlin-java
 */
export function useAppUpdate(): AppUpdateState {
  const { data: policy = NO_POLICY } = useQuery({
    queryKey: BUILD_POLICY_QUERY_KEY,
    queryFn: async (): Promise<BuildPolicy> => {
      const response = await axios.get<{ data: unknown }>(
        `${environment.api.baseUrl}/config/app-version`,
        { timeout: 5000 },
      );
      return toPolicy(response.data.data);
    },
    staleTime: Freshness.STANDARD,
    retry: 1,
  });

  const refusedByServer = useSyncExternalStore(subscribeUpdateRequired, isUpdateRequiredByServer);
  const [play, setPlay] = useState<PlayUpdateInfo | null>(null);
  /** The banner state dismissed this session: a later one (downloaded) shows again. */
  const [dismissedKind, setDismissedKind] = useState<UpdateDecision['kind'] | null>(null);
  /** Counts returns to the foreground (0 = launch). */
  const [foregrounds, setForegrounds] = useState(0);
  /**
   * The foreground the automatic immediate flow last ran in: one per
   * foreground, the screen's button starts any other. A count, not a flag:
   * `decision` is the same frozen object across foregrounds, so an effect
   * keyed on it alone never ran again and a stalled update was not resumed.
   */
  const autoStartedForRef = useRef(-1);

  const refreshPlay = useCallback(async () => {
    if (!isInAppUpdateSupported) return;
    try {
      const info = await getPlayUpdateInfo();
      setPlay(info);
    } catch (error) {
      // ERROR_APP_NOT_OWNED (not installed from Play), no Play Store, offline:
      // Play's flows cannot run, so a mandatory update falls back to the Store.
      Logger.debug('[AppUpdate] Play update info unavailable', { error });
      setPlay(null);
    }
  }, []);

  useEffect(() => {
    void refreshPlay();
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') return;
      setForegrounds(count => count + 1);
      void refreshPlay();
    });
    return () => subscription.remove();
  }, [refreshPlay]);

  useEffect(
    () =>
      onPlayInstallState(({ status }) => {
        if (SETTLED_INSTALL.has(status)) {
          void refreshPlay();
          return;
        }
        setPlay(previous => (previous ? { ...previous, installStatus: status } : previous));
      }),
    [refreshPlay],
  );

  const decision = useMemo(
    () =>
      decideUpdate({
        installedVersionCode: appBuild.versionCode,
        minVersionCode: policy.minVersionCode,
        refusedByServer,
        play,
      }),
    [policy.minVersionCode, refusedByServer, play],
  );

  const openStore = useCallback(() => {
    Linking.openURL(policy.updateUrl).catch((error: unknown) => {
      Logger.warn('[AppUpdate] Could not open the Store page', { error });
    });
  }, [policy.updateUrl]);

  const runImmediate = useCallback(() => {
    startPlayUpdate('immediate')
      .then(result => {
        // Cancelled or failed: the blocking screen stays, its button tries again.
        if (result !== 'accepted') void refreshPlay();
      })
      .catch((error: unknown) => {
        Logger.warn('[AppUpdate] Immediate update could not start', { error });
        void refreshPlay();
      });
  }, [refreshPlay]);

  const installUpdate = useCallback(() => {
    completePlayUpdate().catch((error: unknown) => {
      Logger.warn('[AppUpdate] Could not install the downloaded update', { error });
      void refreshPlay();
    });
  }, [refreshPlay]);

  useEffect(() => {
    if (decision.kind !== 'mandatory' || decision.via === 'store') return;
    if (autoStartedForRef.current === foregrounds) return;
    autoStartedForRef.current = foregrounds;
    if (decision.via === 'install') installUpdate();
    else runImmediate();
  }, [decision, foregrounds, runImmediate, installUpdate]);

  const startUpdate = useCallback(() => {
    if (decision.kind === 'mandatory') {
      if (decision.via === 'install') installUpdate();
      else if (decision.via === 'immediate') runImmediate();
      else openStore();
      return;
    }
    if (decision.kind !== 'optional') return;
    startPlayUpdate('flexible')
      .then(() => refreshPlay())
      .catch((error: unknown) => {
        Logger.warn('[AppUpdate] Flexible update could not start', { error });
        openStore();
      });
  }, [decision, runImmediate, installUpdate, openStore, refreshPlay]);

  const dismissBanner = useCallback(() => setDismissedKind(decision.kind), [decision.kind]);

  const bannerVisible =
    decision.kind !== dismissedKind &&
    (decision.kind === 'optional' || decision.kind === 'downloading' || decision.kind === 'ready');

  return { decision, bannerVisible, startUpdate, installUpdate, dismissBanner };
}
