/**
 * A fake phone behind react-native-permissions' two notification calls, for
 * every suite that drives the notification permission. It answers only what
 * the installed library (5.6.2) answers, read from
 * `node_modules/react-native-permissions/src/methods.android.ts` and
 * `android/.../RNPermissionsModuleImpl.kt`:
 *
 * Android 13+ (API 33):
 * - `checkNotifications` is `check(POST_NOTIFICATIONS)`: `granted` or
 *   `denied`, never `blocked`.
 * - `requestNotifications(options, rationale)`: `granted` at once when
 *   granted. When Android would show a rationale (the user refused once), the
 *   `rationale` function runs first. Then Android's dialog, except after two
 *   refusals, when Android answers without one. A refusal answers `denied`
 *   when Android would still show the rationale (the first), `blocked` when
 *   not (the second, and every silent answer).
 *
 * Android below 13: no dialog exists. Check: `granted` / `denied` from the
 * app's notification setting; request: `granted` / `blocked`.
 *
 * iOS: check `denied` until the user answered, then `granted` / `blocked`;
 * request shows the dialog once.
 *
 * A suite mocks the library with this module's `permissionsModule`:
 *
 *     jest.mock('react-native-permissions', () =>
 *       jest.requireActual('@/test-utils/fakeNotificationPhone').permissionsModule);
 *
 * and picks a phone with `givenPhone` in each test.
 *
 * The phone's notification channels are the app's NotificationChannels
 * module (NotificationChannelsModule.kt, read, not run). The state is the
 * channel's own: below API 26 `unsupported`; no channel `unknown`/`missing`;
 * importance NONE `disabled`/`channel` (MIN and LOW still show: `enabled`);
 * API 28+ a blocked group `disabled`/`group`; else `enabled`. Beside it,
 * `appEnabled`: the app-wide switch (on this fake, the permission granted).
 * A suite that reads them
 * loads the real wrapper over this module:
 *
 *     jest.mock('@/native/NotificationChannels', () =>
 *       jest.requireActual('@/test-utils/fakeNotificationPhone').channelsWrapper());
 */

import { NativeModules, Platform } from 'react-native';

import { NotificationAndroidChannel } from '@foodwaste/shared';

import type { NotificationsResponse, PermissionStatus, Rationale } from 'react-native-permissions';

type ResultName = 'UNAVAILABLE' | 'BLOCKED' | 'DENIED' | 'GRANTED' | 'LIMITED';
const { RESULTS } = jest.requireActual<{ RESULTS: Readonly<Record<ResultName, PermissionStatus>> }>(
  'react-native-permissions/mock',
);

/**
 * `notAsked`: never answered. `refusedOnce`: one "Don't allow" (Android would
 * show its rationale). `refusedForGood`: two refusals, or turned off in the
 * phone's settings on Android below 13: no dialog any more.
 */
type PhoneState = 'granted' | 'notAsked' | 'refusedOnce' | 'refusedForGood';

/** A channel's importance as the user left it in the phone's settings. */
type Importance = 'none' | 'min' | 'low' | 'default' | 'high';

/** The Offers channel on the phone; `missing` when the app never created it. */
type FakeChannel = { importance: Importance; groupBlocked?: boolean } | 'missing';

export interface PhoneOptions {
  os?: 'android' | 'ios';
  /** Android API level; 33 is Android 13. */
  api?: number;
  state: PhoneState;
  /** What the user taps in the next dialog. */
  answer?: 'allow' | 'deny';
  /** A device without notification support (`unavailable`). */
  unsupported?: boolean;
  /** The Offers channel (default: as the app creates it, importance default). */
  offersChannel?: FakeChannel;
}

export interface FakePhone {
  state: PhoneState;
  answer: 'allow' | 'deny';
  /** Dialogs actually shown to the user. */
  readonly dialogs: number;
  /** How many times the library ran the `rationale` before a dialog. */
  readonly rationales: number;
  /** Holds the next Android dialog open until `closeDialog()`: the user is still reading it. */
  holdDialog: boolean;
  /** The user answers the dialog held open (`answer` decides how). */
  closeDialog: () => void;
  /** The Offers channel; the user changes it in the phone's settings. */
  offersChannel: FakeChannel;
}

interface Phone extends FakePhone {
  dialogs: number;
  rationales: number;
  readonly os: 'android' | 'ios';
  readonly api: number;
  readonly unsupported: boolean;
}

let phone: Phone | null = null;

function current(): Phone {
  if (!phone) throw new Error('fakeNotificationPhone: call givenPhone() first');
  return phone;
}

const response = (status: PermissionStatus): NotificationsResponse => ({ status, settings: {} });

function check(p: Phone): PermissionStatus {
  if (p.unsupported) return RESULTS.UNAVAILABLE;
  if (p.state === 'granted') return RESULTS.GRANTED;
  if (p.os === 'ios') return p.state === 'notAsked' ? RESULTS.DENIED : RESULTS.BLOCKED;
  return RESULTS.DENIED;
}

/** The user answers Android's (or iOS's) dialog; returns the state after it. */
function showDialog(p: Phone): PhoneState {
  p.dialogs += 1;
  if (p.answer === 'allow') p.state = 'granted';
  else p.state = p.state === 'notAsked' ? 'refusedOnce' : 'refusedForGood';
  return p.state;
}

async function request(p: Phone, rationale: Rationale | undefined): Promise<PermissionStatus> {
  if (p.unsupported) return RESULTS.UNAVAILABLE;
  if (p.state === 'granted') return RESULTS.GRANTED;

  if (p.os === 'ios') {
    const after = p.state === 'notAsked' ? showDialog(p) : p.state;
    return after === 'granted' ? RESULTS.GRANTED : RESULTS.BLOCKED;
  }

  // Below 13 the library reads areNotificationsEnabled(): no dialog.
  if (p.api < 33) return RESULTS.BLOCKED;

  if (p.state === 'refusedOnce' && rationale !== undefined) {
    p.rationales += 1;
    const go = typeof rationale === 'function' ? await rationale() : true;
    if (!go) return RESULTS.DENIED; // the library answers with check()
  }

  if (p.state !== 'refusedForGood' && p.holdDialog) {
    await new Promise<void>(resolve => {
      p.closeDialog = resolve;
    });
  }
  const after = p.state === 'refusedForGood' ? p.state : showDialog(p);
  if (after === 'granted') return RESULTS.GRANTED;
  return after === 'refusedOnce' ? RESULTS.DENIED : RESULTS.BLOCKED;
}

/**
 * The library as a suite mocks it; each call can still be overridden with `mockRejectedValueOnce`.
 * @public read through `jest.requireActual`, which knip cannot follow.
 */
export const permissionsModule = {
  RESULTS,
  checkNotifications: jest.fn(async (): Promise<NotificationsResponse> =>
    response(check(current())),
  ),
  requestNotifications: jest.fn(
    async (_options?: unknown, rationale?: Rationale): Promise<NotificationsResponse> =>
      response(await request(current(), rationale)),
  ),
  openSettings: jest.fn(async () => undefined),
};

/** Picks the phone for this test (default: Android 14, answer "allow") and sets Platform to match. */
export function givenPhone(options: PhoneOptions): FakePhone {
  const os = options.os ?? 'android';
  const api = options.api ?? 34;
  phone = {
    os,
    api,
    unsupported: options.unsupported ?? false,
    state: options.state,
    answer: options.answer ?? 'allow',
    dialogs: 0,
    rationales: 0,
    holdDialog: false,
    closeDialog: () => undefined,
    offersChannel: options.offersChannel ?? { importance: 'default' },
  };
  jest.replaceProperty(Platform, 'OS', os);
  Object.defineProperty(Platform, 'Version', { configurable: true, get: () => api });
  return phone;
}

/** What NotificationChannelsModule.getChannelState answers on this phone. */
function channelState(
  p: Phone,
  channelId: string,
): { state: string; reason?: string; appEnabled: boolean } {
  return { ...ownState(p, channelId), appEnabled: p.state === 'granted' };
}

/** The channel's own state, whatever the app-wide switch says. */
function ownState(p: Phone, channelId: string): { state: string; reason?: string } {
  if (p.api < 26) return { state: 'unsupported' };
  const channel: FakeChannel =
    channelId === NotificationAndroidChannel.OFFERS
      ? p.offersChannel
      : channelId === NotificationAndroidChannel.DEFAULT
        ? { importance: 'high' }
        : 'missing';
  if (channel === 'missing') return { state: 'unknown', reason: 'missing' };
  if (channel.importance === 'none') return { state: 'disabled', reason: 'channel' };
  if (p.api >= 28 && channel.groupBlocked === true) return { state: 'disabled', reason: 'group' };
  return { state: 'enabled' };
}

/**
 * The app's NotificationChannels module on this phone; each call can still be
 * overridden with `mockRejectedValueOnce`.
 * @public read through `jest.requireActual`, which knip cannot follow.
 */
export const channelsModule = {
  getChannelState: jest.fn(async (channelId: string) => channelState(current(), channelId)),
  openChannelSettings: jest.fn(async (_channelId: string) => true),
};

/**
 * The real JS wrapper (`@/native/NotificationChannels`) over `channelsModule`.
 * @public read through `jest.requireActual`, which knip cannot follow.
 */
export function channelsWrapper(): typeof import('@/native/NotificationChannels') {
  (NativeModules as Record<string, unknown>)['NotificationChannels'] = channelsModule;
  return jest.requireActual<typeof import('@/native/NotificationChannels')>(
    '@/native/NotificationChannels',
  );
}
