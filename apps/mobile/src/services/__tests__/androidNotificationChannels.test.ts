/**
 * Every Android notification channel the backend sends to is created by the
 * app (registration chain: `NotificationAndroidChannel` in packages/shared ->
 * `MainActivity.createNotificationChannel`).
 *
 * A push naming a channel the app never created is shown on the manifest's
 * default channel instead, silently: the user cannot mute offers without
 * muting their orders, and nothing fails. So the ids are read from the
 * shared constant and looked for in `MainActivity.kt`, and the strings each
 * channel names are looked for in every locale the build keeps (`resConfigs`).
 *
 * It also follows the calls: `onCreate` calls the creation, and every channel
 * built there is handed to `createNotificationChannels` (a channel built and
 * never registered does not exist on the phone).
 *
 * Declared only: this reads the Kotlin source; it does not build or run it, so
 * it cannot prove a channel exists on a device.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

import { NotificationAndroidChannel } from '@foodwaste/shared';

const ANDROID = join(__dirname, '..', '..', '..', 'android', 'app', 'src', 'main');
const MAIN_ACTIVITY = readFileSync(
  join(ANDROID, 'java', 'com', 'toofreshtowaste', 'app', 'MainActivity.kt'),
  'utf8',
);
/** The Kotlin source without its line comments, so commented-out code proves nothing. */
const CODE = MAIN_ACTIVITY.replace(/^\s*\/\/.*$/gmu, '');
/** A member function's body: from its signature to the closing brace at the members' indent. */
const bodyOf = (signature: string): string =>
  new RegExp(`${signature}[^{]*\\{([\\s\\S]*?)\\n {2}\\}`, 'u').exec(CODE)?.[1] ?? '';
const ON_CREATE = bodyOf('override fun onCreate\\(');
const CREATION = bodyOf('private fun createNotificationChannel\\(\\)');
const MANIFEST = readFileSync(join(ANDROID, 'AndroidManifest.xml'), 'utf8');
const LOCALE_DIRS = ['values', 'values-fr', 'values-ar'] as const;

const stringsIn = (dir: string): Map<string, string> => {
  const xml = readFileSync(join(ANDROID, 'res', dir, 'strings.xml'), 'utf8');
  return new Map(
    [...xml.matchAll(/<string\s+name="([\w.]+)"[^>]*>([^<]*)<\/string>/gu)].map(
      m => [m[1] ?? '', m[2] ?? ''] as const,
    ),
  );
};

/** Each `NotificationChannel(` call: its id, and the rest of the call up to the next one. */
const created = new Map(
  [...MAIN_ACTIVITY.matchAll(/NotificationChannel\(\s*"([\w-]+)",([\s\S]*?)\)\s*\.apply/gu)].map(
    m => [m[1] ?? '', m[2] ?? ''] as const,
  ),
);

describe('Android notification channels', () => {
  it.each(Object.entries(NotificationAndroidChannel))(
    '%s (%s) is created by MainActivity',
    (_k, id) => {
      expect([...created.keys()]).toContain(id);
    },
  );

  it('creates no channel the shared constant does not name', () => {
    const known = new Set<string>(Object.values(NotificationAndroidChannel));
    expect([...created.keys()].filter(id => !known.has(id))).toEqual([]);
  });

  it('onCreate calls the creation', () => {
    expect(ON_CREATE).toMatch(/\bcreateNotificationChannel\(\)/u);
  });

  it.each(Object.entries(NotificationAndroidChannel))(
    '%s (%s) is registered with createNotificationChannels, not only built',
    (_k, id) => {
      const variable = new RegExp(`val (\\w+) = NotificationChannel\\(\\s*"${id}"`, 'u').exec(
        CREATION,
      )?.[1];
      const registered = /createNotificationChannels\(\s*listOf\(([^)]*)\)\s*\)/u
        .exec(CREATION)?.[1]
        ?.split(',')
        .map(name => name.trim());

      expect(variable).toBeDefined();
      expect(registered).toContain(variable);
    },
  );

  it('the manifest default channel is DEFAULT', () => {
    expect(MANIFEST).toContain(`android:value="${NotificationAndroidChannel.DEFAULT}"`);
  });

  it('OFFERS is promotional: default importance, no heads-up', () => {
    expect(created.get(NotificationAndroidChannel.OFFERS)).toContain('IMPORTANCE_DEFAULT');
  });

  it.each(LOCALE_DIRS)('every R.string a channel uses exists, non-empty, in %s', dir => {
    const names = [...MAIN_ACTIVITY.matchAll(/R\.string\.(\w+)/gu)].map(m => m[1] ?? '');
    expect(names.length).toBeGreaterThan(0);
    const strings = stringsIn(dir);
    for (const name of names) {
      expect({ name, value: strings.get(name)?.trim() }).toEqual({
        name,
        value: expect.stringMatching(/\S/u),
      });
    }
  });
});
