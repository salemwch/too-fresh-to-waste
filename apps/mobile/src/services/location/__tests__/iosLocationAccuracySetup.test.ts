/**
 * Registration chain: temporary full accuracy needs three things to agree, and
 * nothing else compares them. A purpose key iOS cannot find in Info.plist makes
 * `requestLocationAccuracy` fail; a Podfile without the LocationAccuracy handler
 * makes both accuracy calls reject, and the app then reads every iOS grant as
 * approximate (it never assumes precise). This reads the files as text: it
 * proves the chain is declared, not that iOS honours it (that needs a device).
 */

import fs from 'fs';
import path from 'path';

import { PRECISE_LOCATION_PURPOSE_KEY } from '../locationPermission';

const IOS = path.resolve(__dirname, '../../../../ios');
const read = (file: string) => fs.readFileSync(path.join(IOS, file), 'utf8');

describe('iOS temporary full accuracy setup', () => {
  it('declares the purpose key the app asks with, with a sentence', () => {
    const plist = read('FoodWasteApp/Info.plist');
    const dict =
      /<key>NSLocationTemporaryUsageDescriptionDictionary<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(
        plist,
      );

    expect(dict).not.toBeNull();
    const entry = new RegExp(
      `<key>${PRECISE_LOCATION_PURPOSE_KEY}</key>\\s*<string>([^<]+)</string>`,
    ).exec(dict?.[1] ?? '');
    expect(entry?.[1]?.trim().length ?? 0).toBeGreaterThan(20);
  });

  it('installs the LocationAccuracy handler', () => {
    const setup = /setup_permissions\(\[([\s\S]*?)\]\)/.exec(read('Podfile'));

    expect(setup?.[1]).toContain("'LocationAccuracy'");
    expect(setup?.[1]).toContain("'LocationWhenInUse'");
  });

  it('asks for no background location', () => {
    expect(read('FoodWasteApp/Info.plist')).not.toMatch(/NSLocationAlways/);
    expect(read('Podfile')).not.toMatch(/'LocationAlways'/);
  });
});
