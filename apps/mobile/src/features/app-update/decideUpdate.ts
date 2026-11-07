import type { PlayUpdateInfo } from '@/native/InAppUpdate';

/**
 * What the app does about updating, from three inputs: the installed build,
 * the API's minimum build, and what Google Play reports. A pure function, so
 * every combination is tested without a device (`decideUpdate.test.ts`).
 *
 * - `mandatory` - the build is below the API's minimum (or the API refused a
 *   request with 426). Nothing else is usable: the API refuses this build.
 *   `via: 'install'` when a background download of a newer build already
 *   finished (one tap installs it), `'immediate'` when Play can run its immediate
 *   flow (or one is already in progress), else `'store'`: the Store page, the
 *   only way left.
 * - `ready` - a flexible update has downloaded; "Restart to install".
 * - `downloading` - a flexible download is running.
 * - `optional` - Play offers a newer build and allows the flexible flow.
 * - `none` - nothing to say.
 */
export type UpdateDecision =
  | { readonly kind: 'none' }
  | { readonly kind: 'optional' }
  | { readonly kind: 'downloading' }
  | { readonly kind: 'ready' }
  | { readonly kind: 'mandatory'; readonly via: 'install' | 'immediate' | 'store' };

export interface UpdateInputs {
  /** The installed versionCode; null where it is unknown (iOS, no module). */
  readonly installedVersionCode: number | null;
  /** The API's minimum build; 0 when there is none or it could not be read. */
  readonly minVersionCode: number;
  /** The API answered 426 APP_UPDATE_REQUIRED to a request from this build. */
  readonly refusedByServer: boolean;
  /** What Play reports; null when Play cannot be asked or the ask failed. */
  readonly play: PlayUpdateInfo | null;
}

const NONE: UpdateDecision = Object.freeze({ kind: 'none' });
const OPTIONAL: UpdateDecision = Object.freeze({ kind: 'optional' });
const DOWNLOADING: UpdateDecision = Object.freeze({ kind: 'downloading' });
const READY: UpdateDecision = Object.freeze({ kind: 'ready' });
const MANDATORY_INSTALL: UpdateDecision = Object.freeze({ kind: 'mandatory', via: 'install' });
const MANDATORY_IMMEDIATE: UpdateDecision = Object.freeze({ kind: 'mandatory', via: 'immediate' });
const MANDATORY_STORE: UpdateDecision = Object.freeze({ kind: 'mandatory', via: 'store' });

export function isBelowMinimum(installed: number | null, minimum: number): boolean {
  return installed !== null && minimum > 0 && installed < minimum;
}

export function decideUpdate({
  installedVersionCode,
  minVersionCode,
  refusedByServer,
  play,
}: UpdateInputs): UpdateDecision {
  if (refusedByServer || isBelowMinimum(installedVersionCode, minVersionCode)) {
    if (play?.installStatus === 'downloaded') return MANDATORY_INSTALL;
    const playCanRun =
      play !== null &&
      (play.availability === 'in_progress' ||
        (play.availability === 'available' && play.immediateAllowed));
    return playCanRun ? MANDATORY_IMMEDIATE : MANDATORY_STORE;
  }

  if (play === null) return NONE;
  if (play.installStatus === 'downloaded') return READY;
  if (play.installStatus === 'pending' || play.installStatus === 'downloading') {
    return DOWNLOADING;
  }
  if (play.availability === 'available' && play.flexibleAllowed) return OPTIONAL;
  return NONE;
}

/** The banner's state for a decision; 'optional' for one with no banner (it is hidden then). */
export function softUpdateState(decision: UpdateDecision): 'optional' | 'downloading' | 'ready' {
  return decision.kind === 'downloading' || decision.kind === 'ready' ? decision.kind : 'optional';
}
