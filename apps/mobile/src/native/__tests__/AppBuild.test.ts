/**
 * The build the app reports is the installed package's (AppBuildModule), never
 * a config value, and the headers say exactly that.
 *
 * Production, 2026-11-07: every build sent `X-App-Version: 1.0.0` from its
 * `.env`, so the server could not hold an old build to a minimum.
 */
import { NativeModules } from 'react-native';

type AppBuildModule = typeof import('../AppBuild');

/** A fresh module, on the given platform (the isolated registry has its own Platform). */
const load = (os: 'android' | 'ios' = 'android'): AppBuildModule => {
  let mod!: AppBuildModule;
  jest.isolateModules(() => {
    jest.requireActual<typeof import('react-native')>('react-native').Platform.OS = os;
    mod = jest.requireActual<AppBuildModule>('../AppBuild');
  });
  return mod;
};

const setNative = (value: unknown) => {
  (NativeModules as Record<string, unknown>)['AppBuild'] = value;
};

afterEach(() => {
  delete (NativeModules as Record<string, unknown>)['AppBuild'];
});

describe('appBuild', () => {
  it('reads the installed package: name and code', () => {
    setNative({ versionName: '1.2.0', versionCode: 57 });
    const { appBuild, APP_BUILD_HEADERS, APP_USER_AGENT } = load();

    expect(appBuild).toEqual({ versionName: '1.2.0', versionCode: 57, os: 'android' });
    expect(APP_BUILD_HEADERS).toEqual({
      'X-Platform': 'mobile',
      'X-App-Version': '1.2.0',
      'X-App-OS': 'android',
      'X-App-Build': '57',
    });
    expect(APP_USER_AGENT).toBe('FoodWasteApp/1.2.0 (57)');
  });

  it('without the module (iOS today) sends no build number, so it never claims one', () => {
    const { appBuild, APP_BUILD_HEADERS } = load('ios');

    expect(appBuild).toEqual({ versionName: 'unknown', versionCode: null, os: 'ios' });
    expect(APP_BUILD_HEADERS).not.toHaveProperty('X-App-Build');
    expect(APP_BUILD_HEADERS).toMatchObject({ 'X-App-OS': 'ios', 'X-Platform': 'mobile' });
  });

  it.each([
    ['a string code', { versionName: '1.0.0', versionCode: '57' }],
    ['zero', { versionName: '1.0.0', versionCode: 0 }],
    ['a fraction', { versionName: '1.0.0', versionCode: 5.5 }],
    ['NaN', { versionName: '1.0.0', versionCode: Number.NaN }],
  ])('a malformed code from the module (%s) is no code at all', (_, native) => {
    setNative(native);
    const { appBuild, APP_BUILD_HEADERS } = load();
    expect(appBuild.versionCode).toBeNull();
    expect(APP_BUILD_HEADERS).not.toHaveProperty('X-App-Build');
  });

  it('an empty name reads as "unknown", never as a version', () => {
    setNative({ versionName: '', versionCode: 57 });
    expect(load().appBuild.versionName).toBe('unknown');
  });

  it('the headers cannot be changed by a caller', () => {
    setNative({ versionName: '1.2.0', versionCode: 57 });
    const { APP_BUILD_HEADERS } = load();
    expect(Object.isFrozen(APP_BUILD_HEADERS)).toBe(true);
  });
});
