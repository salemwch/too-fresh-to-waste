/**
 * The app's NotificationChannels module (NotificationChannelsModule.kt), read
 * as source: the order of its checks decides what the server is told, and a
 * wrong order is silent (a missing channel would read "enabled", an app-wide
 * block would read as the channel's own state).
 *
 * - `stateOf` is the channel's own state: API 26, then the channel's
 *   existence, then IMPORTANCE_NONE, then (API 28+) the group, then
 *   `enabled`; a null channel answers `unknown`/`missing`, never `enabled`;
 *   NONE is the only importance read as off (LOW and MIN still show). The
 *   app-wide switch is not a channel state: it is `appEnabled`, beside it.
 * - The answer map's keys are the ones the JS wrapper reads
 *   (`CHANNEL_READING_KEYS`), and every state and reason is one it accepts.
 * - `openChannelSettings` opens the channel page with the package and channel
 *   extras, the app's notification page when the app is off or for group /
 *   missing / unreadable, a new task without an activity; a page that refuses
 *   to start (any RuntimeException, a SecurityException from an OEM page among
 *   them) resolves false rather than leaving the promise unsettled; it never
 *   writes a setting.
 * - MainApplication registers the package, and the package builds the module
 *   under the name the wrapper reads from NativeModules.
 *
 * Declared only: this reads the Kotlin; it does not build or run it.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

import {
  CHANNEL_READING_KEYS,
  CHANNEL_STATE_REASONS,
  CHANNEL_STATES,
} from '@/native/NotificationChannels';

const APP = join(
  __dirname,
  '..',
  '..',
  '..',
  'android',
  'app',
  'src',
  'main',
  'java',
  'com',
  'toofreshtowaste',
  'app',
);
/** A Kotlin file without its comments, so commented-out code proves nothing. */
const code = (file: string): string =>
  readFileSync(join(APP, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//gu, '')
    .replace(/^\s*\/\/.*$/gmu, '');

const MODULE = code('NotificationChannelsModule.kt');
const PACKAGE = code('NotificationChannelsPackage.kt');
const MAIN_APPLICATION = code('MainApplication.kt');

/** A member function's body: from its signature to the closing brace at the members' indent. */
const bodyOf = (source: string, signature: string): string =>
  new RegExp(`${signature}[^{]*\\{([\\s\\S]*?)\\n {4}\\}`, 'u').exec(source)?.[1] ?? '';

/** An expression-bodied member (`fun x(): T = ...`): from its signature to the next blank line. */
const expressionOf = (source: string, signature: string): string =>
  new RegExp(`${signature}[^=]*=([\\s\\S]*?)\\n\\s*\\n`, 'u').exec(source)?.[1] ?? '';

const GET = bodyOf(MODULE, 'fun getChannelState\\(');
const STATE_OF = bodyOf(MODULE, 'private fun stateOf\\(');
const OPEN = bodyOf(MODULE, 'fun openChannelSettings\\(');
const START = bodyOf(MODULE, 'private fun start\\(');
const APP_ENABLED = expressionOf(MODULE, 'private fun appEnabled\\(');
const NEEDS_APP_PAGE = expressionOf(MODULE, 'private fun needsAppPage\\(');

/** Each `"state" to "reason"` / `"state" to null` the function answers, in source order. */
const answers = (body: string): [string, string | null][] =>
  [...body.matchAll(/"(\w+)" to (?:"(\w+)"|null)/gu)].map(m => [m[1] ?? '', m[2] ?? null]);

const indexOf = (body: string, needle: string): number => {
  const at = body.indexOf(needle);
  expect({ needle, found: at >= 0 }).toEqual({ needle, found: true });
  return at;
};

it('reads the bodies it checks (the test would pass on empty strings otherwise)', () => {
  for (const body of [GET, STATE_OF, OPEN, START, APP_ENABLED, NEEDS_APP_PAGE]) {
    expect(body.length).toBeGreaterThan(0);
  }
});

describe('NotificationChannelsModule.getChannelState', () => {
  it('writes the keys the wrapper reads: state and reason as strings, appEnabled as a boolean', () => {
    const { state, reason, appEnabled } = CHANNEL_READING_KEYS;
    expect(GET).toContain(`putString("${state}", state)`);
    expect(GET).toContain(`if (reason != null) putString("${reason}", reason)`);
    expect(GET).toContain(`putBoolean("${appEnabled}", appEnabled())`);
    // No other key goes into the map.
    expect([...GET.matchAll(/put\w+\("(\w+)"/gu)].map(m => m[1])).toEqual([
      state,
      reason,
      appEnabled,
    ]);
  });

  it('appEnabled is the app-wide switch', () => {
    expect(APP_ENABLED).toMatch(
      /NotificationManagerCompat\.from\(reactApplicationContext\)\.areNotificationsEnabled\(\)/u,
    );
  });

  it("answers the channel's own state, in this order: unsupported, missing, channel off, group off, enabled", () => {
    expect(answers(STATE_OF)).toEqual([
      ['unsupported', null],
      ['unknown', 'missing'],
      ['unknown', 'missing'],
      ['disabled', 'channel'],
      ['disabled', 'group'],
      ['enabled', null],
    ]);
  });

  it('never folds the app-wide switch into the channel state', () => {
    expect(STATE_OF).not.toMatch(/areNotificationsEnabled|appEnabled/u);
  });

  it('a channel that does not exist answers unknown/missing, never enabled', () => {
    expect(STATE_OF).toMatch(
      /getNotificationChannel\(channelId\)\s*\?:\s*return "unknown" to "missing"/u,
    );
  });

  it('reads only IMPORTANCE_NONE as off (LOW and MIN still show)', () => {
    const importances = [...STATE_OF.matchAll(/IMPORTANCE_(\w+)/gu)].map(m => m[1]);
    expect(importances).toEqual(['NONE']);
    expect(STATE_OF).toMatch(
      /importance == NotificationManager\.IMPORTANCE_NONE\) return "disabled" to "channel"/u,
    );
  });

  it('reads channels from API 26 and blocked groups from API 28 only', () => {
    expect(STATE_OF).toMatch(/SDK_INT < Build\.VERSION_CODES\.O\) return "unsupported" to null/u);
    expect(indexOf(STATE_OF, 'SDK_INT >= Build.VERSION_CODES.P')).toBeLessThan(
      indexOf(STATE_OF, 'isBlocked'),
    );
  });

  it('answers only states and reasons the JS wrapper accepts', () => {
    for (const [state, reason] of answers(STATE_OF)) {
      expect(CHANNEL_STATES).toContain(state);
      if (reason !== null) expect(CHANNEL_STATE_REASONS).toContain(reason);
    }
  });
});

describe('NotificationChannelsModule.openChannelSettings', () => {
  it('opens the channel page with the package and the channel', () => {
    expect(OPEN).toMatch(
      /Intent\(Settings\.ACTION_CHANNEL_NOTIFICATION_SETTINGS\)\s*\.putExtra\(Settings\.EXTRA_APP_PACKAGE, packageName\)\s*\.putExtra\(Settings\.EXTRA_CHANNEL_ID, channelId\)/u,
    );
  });

  it("opens the app's notification page when the channel page cannot help (app off, group, missing, unreadable)", () => {
    expect(MODULE).toMatch(/APP_PAGE_REASONS[^=]*= setOf\("group", "missing"\)/u);
    expect(NEEDS_APP_PAGE).toMatch(
      /!appEnabled\(\) \|\| stateOf\(channelId\)\.second in APP_PAGE_REASONS[\s\S]*catch \(e: RuntimeException\) \{\s*true/u,
    );
    expect(OPEN).toMatch(
      /needsAppPage\(channelId\) ->\s*Intent\(Settings\.ACTION_APP_NOTIFICATION_SETTINGS\)\s*\.putExtra\(Settings\.EXTRA_APP_PACKAGE, packageName\)/u,
    );
  });

  it('a page that refuses to start answers false: start catches every RuntimeException', () => {
    expect(START).toMatch(/catch \(e: RuntimeException\) \{\s*false/u);
  });

  it('settles its promise exactly once, whatever throws', () => {
    expect(OPEN).toMatch(
      /val opened = try \{[\s\S]*\} catch \(e: RuntimeException\) \{\s*false\s*\}/u,
    );
    expect([...OPEN.matchAll(/promise\.\w+\(/gu)].map(m => m[0])).toEqual(['promise.resolve(']);
    expect(OPEN.trim().endsWith('promise.resolve(opened)')).toBe(true);
  });

  it('starts a new task when there is no activity', () => {
    expect(START).toMatch(/activity != null[\s\S]*addFlags\(Intent\.FLAG_ACTIVITY_NEW_TASK\)/u);
  });

  it('never changes a setting', () => {
    expect(MODULE).not.toMatch(
      /createNotificationChannel|deleteNotificationChannel|setImportance|updateNotificationChannel|requestPermissions/u,
    );
  });
});

describe('registration', () => {
  it('MainApplication adds the package to the React host', () => {
    expect(MAIN_APPLICATION).toMatch(
      /PackageList\(this\)\.packages\.apply \{[\s\S]*?add\(NotificationChannelsPackage\(\)\)[\s\S]*?\}/u,
    );
  });

  it('the package builds the module, named as the wrapper reads it from NativeModules', () => {
    expect(PACKAGE).toMatch(
      /if \(name == NotificationChannelsModule\.NAME\) NotificationChannelsModule\(reactContext\)/u,
    );
    // src/native/NotificationChannels.ts: `const { NotificationChannels } = NativeModules`.
    expect(MODULE).toMatch(/const val NAME = "NotificationChannels"/u);
  });
});
