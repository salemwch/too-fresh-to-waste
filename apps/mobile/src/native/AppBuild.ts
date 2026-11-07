import { NativeModules, Platform } from 'react-native';

/**
 * The installed build, as the package reports it (AppBuildModule): the one
 * place the app learns which build it is.
 *
 * Never `.env` `APP_VERSION`: it was "1.0.0" in every build ever shipped, so
 * the server could not tell one build from another (2026-11-07).
 *
 * `versionCode` is null where there is no module - iOS (no native change yet)
 * and a build before the module. The server treats a request without a build
 * number as a build from before 2026-11-07.
 */
export interface AppBuild {
  /** What Play shows, e.g. "1.2.0"; "unknown" without the module. */
  readonly versionName: string;
  /** Play's versionCode, the integer the API's minimum build is compared to. */
  readonly versionCode: number | null;
  readonly os: 'android' | 'ios';
}

interface AppBuildConstants {
  versionName?: unknown;
  versionCode?: unknown;
}

function readBuild(): AppBuild {
  const native = NativeModules['AppBuild'] as AppBuildConstants | undefined;
  const name = native?.versionName;
  const code = native?.versionCode;
  return Object.freeze({
    versionName: typeof name === 'string' && name.length > 0 ? name : 'unknown',
    versionCode: typeof code === 'number' && Number.isInteger(code) && code > 0 ? code : null,
    os: Platform.OS === 'ios' ? 'ios' : 'android',
  });
}

export const appBuild: AppBuild = readBuild();

/**
 * The headers every request to the API carries, so the server can hold an old
 * build to the minimum (`AppVersionGuard`). One frozen object for every
 * client: apiClient, the auth service and the services that use their own
 * axios call.
 */
export const APP_BUILD_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'X-Platform': 'mobile',
  'X-App-Version': appBuild.versionName,
  'X-App-OS': appBuild.os,
  ...(appBuild.versionCode !== null ? { 'X-App-Build': String(appBuild.versionCode) } : {}),
});

/** `User-Agent` for the API, naming the build. */
export const APP_USER_AGENT = `FoodWasteApp/${appBuild.versionName}${
  appBuild.versionCode !== null ? ` (${appBuild.versionCode})` : ''
}`;
