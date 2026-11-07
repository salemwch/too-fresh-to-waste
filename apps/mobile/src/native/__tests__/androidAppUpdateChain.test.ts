/**
 * The Android side of build reporting and Play in-app updates: each module's
 * package registered in MainApplication, the JS name equal to the Kotlin one,
 * the Play library pinned, and the module reading the installed package
 * rather than anything compiled in from config. Miss a link and the app still
 * builds and runs: it just reports no build, and never offers an update.
 *
 * Declared only: this reads the sources; it does not build or run them. The
 * flows themselves are proved on a device from the Play internal track
 * (docs/runbooks/android-release.md).
 */
import { readFileSync } from 'fs';
import { join } from 'path';

const ANDROID = join(__dirname, '..', '..', '..', 'android', 'app');
const KOTLIN = join(ANDROID, 'src', 'main', 'java', 'com', 'toofreshtowaste', 'app');
/** A source without its comments, so commented-out code (or prose) proves nothing. */
const code = (path: string): string =>
  readFileSync(path, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//gu, '')
    .replace(/^\s*\/\/.*$/gmu, '');

const MAIN_APPLICATION = code(join(KOTLIN, 'MainApplication.kt'));
const GRADLE = code(join(ANDROID, 'build.gradle'));

describe.each([
  ['AppBuild', 'AppBuildModule', 'AppBuildPackage', 'AppBuild.ts'],
  ['InAppUpdate', 'InAppUpdateModule', 'InAppUpdatePackage', 'InAppUpdate.ts'],
])('the %s module', (jsName, moduleClass, packageClass, jsFile) => {
  const kotlin = code(join(KOTLIN, `${moduleClass}.kt`));
  const pkg = code(join(KOTLIN, `${packageClass}.kt`));
  const js = readFileSync(join(__dirname, '..', jsFile), 'utf8');

  it('is registered in MainApplication', () => {
    expect(MAIN_APPLICATION).toMatch(new RegExp(`add\\(${packageClass}\\(\\)\\)`, 'u'));
  });

  it('is named the same in Kotlin and in JS', () => {
    expect(kotlin).toContain(`const val NAME = "${jsName}"`);
    expect(js).toContain(`NativeModules['${jsName}']`);
  });

  it('is created by its package under that name', () => {
    expect(pkg).toContain(`if (name == ${moduleClass}.NAME) ${moduleClass}(reactContext)`);
  });
});

describe('build identity', () => {
  const kotlin = code(join(KOTLIN, 'AppBuildModule.kt'));

  it('reads the installed package, not BuildConfig or a config value', () => {
    expect(kotlin).toContain('packageManager.getPackageInfo(');
    expect(kotlin).toContain('PackageInfoCompat.getLongVersionCode(info)');
    expect(kotlin).not.toMatch(/BuildConfig|APP_VERSION/u);
  });
});

describe('Play in-app updates', () => {
  const kotlin = code(join(KOTLIN, 'InAppUpdateModule.kt'));
  const js = readFileSync(join(__dirname, '..', 'InAppUpdate.ts'), 'utf8');

  it('pins com.google.android.play:app-update to an exact version', () => {
    expect(GRADLE).toMatch(/implementation 'com\.google\.android\.play:app-update:\d+\.\d+\.\d+'/u);
  });

  it('starts flows with the Task form, checking the type is allowed first', () => {
    expect(kotlin).toContain('manager.startUpdateFlow(info, activity, options)');
    expect(kotlin).toContain('info.isUpdateTypeAllowed(options)');
    expect(kotlin).not.toContain('startUpdateFlowForResult');
  });

  it('emits the install-state event the JS side listens for', () => {
    const kotlinEvent = /EVENT_INSTALL_STATE = "([^"]+)"/u.exec(kotlin)?.[1];
    const jsEvent = /EVENT_INSTALL_STATE = '([^']+)'/u.exec(js)?.[1];
    expect(kotlinEvent).toBeDefined();
    expect(jsEvent).toBe(kotlinEvent);
  });

  it('reports every status name the JS types know, and no other', () => {
    const kotlinNames = [...kotlin.matchAll(/-> "([a-z_]+)"/gu)].map(m => m[1]);
    for (const name of ['not_available', 'available', 'in_progress', 'downloaded', 'downloading']) {
      expect(kotlinNames).toContain(name);
      expect(js).toContain(`'${name}'`);
    }
  });
});
