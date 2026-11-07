/**
 * The update decision over every input it can get: the installed build against
 * the API's minimum, a 426 from the API, and each state Google Play reports.
 *
 * The mandatory rows are the ones that matter most: a build below the minimum
 * is refused by the API, so it must always end on an update screen, and it
 * must fall back to the Store page whenever Play cannot run its own flow.
 */
import type { PlayAvailability, PlayInstallStatus, PlayUpdateInfo } from '@/native/InAppUpdate';

import {
  decideUpdate,
  isBelowMinimum,
  softUpdateState,
  type UpdateDecision,
} from '../decideUpdate';

const play = (
  availability: PlayAvailability,
  overrides: Partial<PlayUpdateInfo> = {},
): PlayUpdateInfo => ({
  availability,
  installStatus: 'unknown',
  availableVersionCode: availability === 'available' ? 50 : 0,
  immediateAllowed: availability === 'available',
  flexibleAllowed: availability === 'available',
  stalenessDays: null,
  ...overrides,
});

const MANDATORY_IMMEDIATE = { kind: 'mandatory', via: 'immediate' };
const MANDATORY_STORE = { kind: 'mandatory', via: 'store' };

describe('a build below the minimum (installed 39, minimum 40)', () => {
  const below = { installedVersionCode: 39, minVersionCode: 40, refusedByServer: false };

  it.each<[string, PlayUpdateInfo | null, UpdateDecision]>([
    [
      'Play offers it and allows the immediate flow',
      play('available'),
      MANDATORY_IMMEDIATE as UpdateDecision,
    ],
    [
      'an immediate update is already in progress (resumed)',
      play('in_progress', { immediateAllowed: false }),
      MANDATORY_IMMEDIATE as UpdateDecision,
    ],
    [
      'Play offers it but not the immediate flow',
      play('available', { immediateAllowed: false }),
      MANDATORY_STORE as UpdateDecision,
    ],
    [
      'Play has no update yet (not rolled out to this user)',
      play('not_available'),
      MANDATORY_STORE as UpdateDecision,
    ],
    ['Play reports unknown', play('unknown'), MANDATORY_STORE as UpdateDecision],
    [
      'Play cannot be asked (not installed from Play, error, iOS)',
      null,
      MANDATORY_STORE as UpdateDecision,
    ],
    [
      'a background download already finished: install it',
      play('available', { installStatus: 'downloaded' }),
      { kind: 'mandatory', via: 'install' },
    ],
    [
      'finished even where Play would not run the immediate flow',
      play('not_available', { installStatus: 'downloaded', immediateAllowed: false }),
      { kind: 'mandatory', via: 'install' },
    ],
  ])('%s: mandatory', (_, info, expected) => {
    expect(decideUpdate({ ...below, play: info })).toEqual(expected);
  });
});

describe('the API refused a request from this build with 426', () => {
  it.each<[string, number | null, number]>([
    ['even when the minimum could not be read', 39, 0],
    ['even when the installed build is unknown (iOS)', null, 40],
    ['even when this build looks current to the app', 41, 40],
  ])('%s: mandatory', (_, installed, minimum) => {
    const decision = decideUpdate({
      installedVersionCode: installed,
      minVersionCode: minimum,
      refusedByServer: true,
      play: null,
    });
    expect(decision).toEqual(MANDATORY_STORE);
  });

  it('uses Play when Play can run it', () => {
    expect(
      decideUpdate({
        installedVersionCode: 41,
        minVersionCode: 0,
        refusedByServer: true,
        play: play('available'),
      }),
    ).toEqual(MANDATORY_IMMEDIATE);
  });
});

describe('a build at or above the minimum', () => {
  it.each<[string, number, PlayUpdateInfo | null, UpdateDecision['kind']]>([
    ['exactly at the minimum, nothing on Play', 40, play('not_available'), 'none'],
    ['above it, a newer build on Play with the flexible flow', 41, play('available'), 'optional'],
    [
      'a newer build Play will not let us download in the background',
      41,
      play('available', { flexibleAllowed: false }),
      'none',
    ],
    [
      'the background download is queued',
      41,
      play('available', { installStatus: 'pending' }),
      'downloading',
    ],
    [
      'the background download is running',
      41,
      play('available', { installStatus: 'downloading' }),
      'downloading',
    ],
    [
      'the background download finished',
      41,
      play('not_available', { installStatus: 'downloaded' }),
      'ready',
    ],
    [
      'the download failed (Play is asked again, nothing to show)',
      41,
      play('not_available', { installStatus: 'failed' }),
      'none',
    ],
    ['Play cannot be asked', 41, null, 'none'],
    [
      'an immediate update the user left part way, not required now',
      41,
      play('in_progress'),
      'none',
    ],
  ])('%s: %s', (_, installed, info, kind) => {
    expect(
      decideUpdate({
        installedVersionCode: installed,
        minVersionCode: 40,
        refusedByServer: false,
        play: info,
      }).kind,
    ).toBe(kind);
  });

  it.each<PlayInstallStatus>(['installing', 'installed', 'canceled', 'unknown'])(
    'install status %s alone shows nothing',
    status => {
      expect(
        decideUpdate({
          installedVersionCode: 41,
          minVersionCode: 40,
          refusedByServer: false,
          play: play('not_available', { installStatus: status }),
        }).kind,
      ).toBe('none');
    },
  );
});

describe('isBelowMinimum', () => {
  it.each<[number | null, number, boolean]>([
    [39, 40, true],
    [40, 40, false],
    [41, 40, false],
    [1, 0, false], // no minimum set
    [null, 40, false], // build unknown: only a 426 can force it
  ])('installed %p, minimum %p: %p', (installed, minimum, expected) => {
    expect(isBelowMinimum(installed, minimum)).toBe(expected);
  });
});

describe('softUpdateState', () => {
  it.each<[UpdateDecision, string]>([
    [{ kind: 'optional' }, 'optional'],
    [{ kind: 'downloading' }, 'downloading'],
    [{ kind: 'ready' }, 'ready'],
    [{ kind: 'none' }, 'optional'],
  ])('%p reads as %p', (decision, state) => {
    expect(softUpdateState(decision)).toBe(state);
  });
});
