/**
 * The Android launch screen's registration chain: the theme the manifest
 * starts MainActivity in, the splash installed before `super.onCreate` and
 * held on LaunchScreenModule, the package registered, and the JS module name
 * the Kotlin one. Miss a link and the app still builds and runs: it just shows
 * a blank frame, or never lets the launch screen go until its cap.
 *
 * Declared only: this reads the sources; it does not build or run them, so the
 * hand-off on a device is proved by the device pass, not here.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

const ANDROID = join(__dirname, '..', '..', '..', 'android', 'app');
const MAIN = join(ANDROID, 'src', 'main');
const KOTLIN = join(MAIN, 'java', 'com', 'toofreshtowaste', 'app');
/** A source without its line comments, so commented-out code proves nothing. */
const code = (path: string): string => readFileSync(path, 'utf8').replace(/^\s*\/\/.*$/gmu, '');

const MAIN_ACTIVITY = code(join(KOTLIN, 'MainActivity.kt'));
const MAIN_APPLICATION = code(join(KOTLIN, 'MainApplication.kt'));
const MODULE = code(join(KOTLIN, 'LaunchScreenModule.kt'));
const MANIFEST = readFileSync(join(MAIN, 'AndroidManifest.xml'), 'utf8');
const STYLES = readFileSync(join(MAIN, 'res', 'values', 'styles.xml'), 'utf8');
const GRADLE = readFileSync(join(ANDROID, 'build.gradle'), 'utf8');
const JS = readFileSync(join(__dirname, '..', 'LaunchScreen.ts'), 'utf8');

const onCreate =
  /override fun onCreate\([^)]*\)[^{]*\{([\s\S]*?)\n {2}\}/u.exec(MAIN_ACTIVITY)?.[1] ?? '';

describe('Android launch screen chain', () => {
  it('pins core-splashscreen to an exact version', () => {
    expect(GRADLE).toMatch(/implementation 'androidx\.core:core-splashscreen:\d+\.\d+\.\d+'/u);
  });

  it('starts MainActivity in the launch theme, which hands over to AppTheme', () => {
    const activity = /<activity[^>]*android:name="\.MainActivity"[^>]*>/u.exec(MANIFEST)?.[0];
    expect(activity).toContain('android:theme="@style/Theme.App.Starting"');
    const theme = /<style name="Theme\.App\.Starting"[\s\S]*?<\/style>/u.exec(STYLES)?.[0] ?? '';
    expect(theme).toContain('parent="Theme.SplashScreen"');
    expect(theme).toContain('<item name="postSplashScreenTheme">@style/AppTheme</item>');
    expect(theme).toContain(
      '<item name="windowSplashScreenBackground">@color/app_background</item>',
    );
  });

  it('installs the splash before super.onCreate and holds it on the module', () => {
    const install = onCreate.indexOf('installSplashScreen()');
    expect(install).toBeGreaterThanOrEqual(0);
    expect(install).toBeLessThan(onCreate.indexOf('super.onCreate('));
    expect(onCreate).toMatch(
      /setKeepOnScreenCondition\s*\{\s*LaunchScreenModule\.shouldKeepOnScreen\(\)\s*\}/u,
    );
    expect(onCreate.indexOf('LaunchScreenModule.onShown()')).toBeLessThan(install);
  });

  it('registers the package, and JS asks for the module by its Kotlin name', () => {
    expect(MAIN_APPLICATION).toContain('add(LaunchScreenPackage())');
    const name = /const val NAME = "(\w+)"/u.exec(MODULE)?.[1];
    expect(name).toBe('LaunchScreen');
    expect(JS).toMatch(new RegExp(`const \\{ ${name ?? '_'} \\} = NativeModules`, 'u'));
  });

  it('caps the hold, so a JS failure cannot leave the icon up for good', () => {
    expect(MODULE).toMatch(/MAX_HOLD_MS = [\d_]+L/u);
    expect(MODULE).toMatch(/!hidden && SystemClock\.uptimeMillis\(\) - shownAt < MAX_HOLD_MS/u);
  });
});
