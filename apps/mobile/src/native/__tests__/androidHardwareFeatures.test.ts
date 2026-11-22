/**
 * No hardware feature keeps a phone from installing the app. Play reads some
 * permissions as requiring a feature unless the manifest marks it optional
 * (https://developer.android.com/guide/topics/manifest/uses-feature-element#permissions):
 * `ACCESS_WIFI_STATE`, which `@react-native-community/netinfo` merges in, made
 * `android.hardware.wifi` required, and Play refused release 114 for it
 * (2026-11-22: phones, tablets, desktops and XR headsets without Wi-Fi could
 * not install). The app only asks whether it is online, which needs no Wi-Fi.
 *
 * Declared only: this reads the manifests; the merged manifest of a build is
 * checked by Play itself.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

const ROOT = join(__dirname, '..', '..', '..', '..', '..');
const MANIFEST = readFileSync(
  join(ROOT, 'apps', 'mobile', 'android', 'app', 'src', 'main', 'AndroidManifest.xml'),
  'utf8',
);

/** Permissions Play reads as requiring a feature, and that feature. */
const IMPLIED_FEATURES: ReadonlyArray<readonly [string, string]> = [
  ['android.permission.ACCESS_WIFI_STATE', 'android.hardware.wifi'],
  ['android.permission.CHANGE_WIFI_STATE', 'android.hardware.wifi'],
  ['android.permission.CHANGE_WIFI_MULTICAST_STATE', 'android.hardware.wifi'],
  ['android.permission.BLUETOOTH', 'android.hardware.bluetooth'],
  ['android.permission.CAMERA', 'android.hardware.camera'],
  ['android.permission.RECORD_AUDIO', 'android.hardware.microphone'],
];

/** The libraries whose manifests are merged into the app's and declare such a permission. */
const LIBRARY_MANIFESTS = [
  join(
    ROOT,
    'node_modules',
    '@react-native-community',
    'netinfo',
    'android',
    'src',
    'main',
    'AndroidManifest.xml',
  ),
];

const declares = (manifest: string, permission: string): boolean =>
  new RegExp(`<uses-permission[^>]*android:name="${permission.replace(/\./gu, '\\.')}"`, 'u').test(
    manifest,
  );

const optionalFeature = (feature: string): boolean =>
  new RegExp(
    `<uses-feature(?=[^>]*android:name="${feature.replace(/\./gu, '\\.')}")(?=[^>]*android:required="false")[^>]*/>`,
    'u',
  ).test(MANIFEST);

const merged = [MANIFEST, ...LIBRARY_MANIFESTS.map(path => readFileSync(path, 'utf8'))];

describe('Android hardware features', () => {
  it('netinfo still merges ACCESS_WIFI_STATE in, so the Wi-Fi feature needs its line', () => {
    expect(merged.some(m => declares(m, 'android.permission.ACCESS_WIFI_STATE'))).toBe(true);
  });

  it.each(IMPLIED_FEATURES)('a merged %s leaves %s optional', (permission, feature) => {
    if (!merged.some(m => declares(m, permission))) {
      return;
    }
    expect(optionalFeature(feature)).toBe(true);
  });

  it('declares no hardware feature as required', () => {
    expect(MANIFEST).not.toMatch(/<uses-feature(?![^>]*glEsVersion)[^>]*android:required="true"/u);
  });
});
