/**
 * Which apps toofreshtowaste.com trusts to open its links.
 *
 * WHY THIS EXISTS
 * ---------------
 * The web app serves `/.well-known/assetlinks.json`. Android reads it to decide
 * which installed app opens `https://toofreshtowaste.com/verify-email`,
 * `/reset-password` and `/login` directly, with no browser and no chooser
 * (the `autoVerify` filters in AndroidManifest.xml). Those links carry one-time
 * email-verification and password-reset tokens, and the file also grants
 * `get_login_creds`: the trusted app is offered the passwords saved for the
 * site.
 *
 * So the file trusts the production app, signed by a production key, and
 * nothing else. Until 2026-10-29 it also trusted the debug keystore's key for
 * the production package (added for development on 2026-04-16 and 2026-07-10):
 * any build signed on a developer machine was a verified handler for those
 * tokens. The `.dev` and `.staging` flavours are deliberately absent - on a
 * phone with only the dev build, Android shows its "Open with" chooser, which
 * is expected (checked on an OPPO CPH1937, Android 11: `Status: ask`).
 *
 * Adding a package or a key is a security decision. This test makes it a
 * visible one: it fails until the pin below is edited, with a reason.
 */

import { readFileSync } from 'fs';
import { join } from 'path';

const REPO = join(__dirname, '..', '..', '..', '..', '..');

/**
 * The production signing keys, SHA-256. Google Play re-signs the app with its
 * App Signing key; the upload key signs what is sent to Play (and any build
 * installed from it directly).
 */
const TRUSTED_KEYS = [
  // Upload key (apps/mobile/android/app/release.keystore), commit 533fec8e.
  'C2:E7:CB:C8:1C:A0:3E:B7:BC:9E:2E:8E:89:29:7C:97:20:F9:0C:A8:9D:F9:7B:91:B9:DB:40:40:A2:73:DE:30',
  // Google Play App Signing key, commit c7c531ea.
  '04:8C:2B:DA:A7:C9:EB:1C:C3:94:65:6E:B4:AE:61:49:38:AE:16:C9:A7:BE:2B:D7:56:0B:61:52:67:EE:CE:57',
];

interface Statement {
  relation: string[];
  target: { namespace: string; package_name?: string; sha256_cert_fingerprints?: string[] };
}

const statements = JSON.parse(
  readFileSync(join(REPO, 'apps/web/public/.well-known/assetlinks.json'), 'utf8'),
) as Statement[];

const appStatements = statements.filter(s => s.target.namespace === 'android_app');

/** The production applicationId, as Gradle declares it (flavours only add a suffix). */
const productionPackage = (() => {
  const gradle = readFileSync(join(REPO, 'apps/mobile/android/app/build.gradle'), 'utf8');
  const match = /applicationId\s+"([^"]+)"/.exec(gradle);
  if (!match?.[1]) throw new Error('no applicationId in android/app/build.gradle');
  return match[1];
})();

describe('assetlinks.json trust', () => {
  it('names at least one app, or no link would open the app', () => {
    expect(appStatements.length).toBeGreaterThan(0);
  });

  it('trusts only the production package, never a .dev or .staging flavour', () => {
    expect(productionPackage).toBe('com.toofreshtowaste.app');
    for (const statement of appStatements) {
      expect(statement.target.package_name).toBe(productionPackage);
    }
  });

  it('trusts only the production signing keys - no debug key', () => {
    for (const statement of appStatements) {
      expect([...(statement.target.sha256_cert_fingerprints ?? [])].sort()).toEqual(
        [...TRUSTED_KEYS].sort(),
      );
    }
  });
});
