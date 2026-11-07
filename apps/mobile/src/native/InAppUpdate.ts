import { NativeEventEmitter, NativeModules, Platform } from 'react-native';

/**
 * Google Play in-app updates (InAppUpdateModule). Reports what Play says and
 * starts what `useAppUpdate` decides; Android only, and absent on a build
 * before the module (`isInAppUpdateSupported` is then false).
 * https://developer.android.com/guide/playcore/in-app-updates
 */

export type PlayAvailability = 'unknown' | 'not_available' | 'available' | 'in_progress';
export type PlayInstallStatus =
  | 'unknown'
  | 'pending'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'installed'
  | 'failed'
  | 'canceled';
export type PlayFlowResult = 'accepted' | 'canceled' | 'failed';

export interface PlayUpdateInfo {
  readonly availability: PlayAvailability;
  readonly installStatus: PlayInstallStatus;
  readonly availableVersionCode: number;
  readonly immediateAllowed: boolean;
  readonly flexibleAllowed: boolean;
  readonly stalenessDays: number | null;
}

export interface PlayInstallState {
  readonly status: PlayInstallStatus;
  readonly bytesDownloaded: number;
  readonly totalBytesToDownload: number;
}

interface InAppUpdateNative {
  getUpdateInfo(): Promise<PlayUpdateInfo>;
  startUpdate(type: 'immediate' | 'flexible'): Promise<PlayFlowResult>;
  completeUpdate(): Promise<null>;
  addListener(eventName: string): void;
  removeListeners(count: number): void;
}

const native =
  Platform.OS === 'android'
    ? (NativeModules['InAppUpdate'] as InAppUpdateNative | undefined)
    : undefined;

export const isInAppUpdateSupported = native !== undefined;

const EVENT_INSTALL_STATE = 'InAppUpdateInstallState';

/** What Play reports now. Rejects with Play's error name, e.g. ERROR_APP_NOT_OWNED. */
export function getPlayUpdateInfo(): Promise<PlayUpdateInfo> {
  if (!native) return Promise.reject(new Error('IN_APP_UPDATE_UNSUPPORTED'));
  return native.getUpdateInfo();
}

/** Starts Play's own update screen (immediate) or background download (flexible). */
export function startPlayUpdate(type: 'immediate' | 'flexible'): Promise<PlayFlowResult> {
  if (!native) return Promise.reject(new Error('IN_APP_UPDATE_UNSUPPORTED'));
  return native.startUpdate(type);
}

/** Installs a downloaded flexible update; Play restarts the app. */
export async function completePlayUpdate(): Promise<void> {
  if (!native) throw new Error('IN_APP_UPDATE_UNSUPPORTED');
  await native.completeUpdate();
}

/** Flexible-download progress; returns the unsubscribe. A no-op without the module. */
export function onPlayInstallState(listener: (state: PlayInstallState) => void): () => void {
  if (!native) return () => {};
  const emitter = new NativeEventEmitter(native as never);
  const subscription = emitter.addListener(EVENT_INSTALL_STATE, event =>
    listener(event as PlayInstallState),
  );
  return () => subscription.remove();
}
