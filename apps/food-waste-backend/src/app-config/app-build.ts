import type { ConfigService } from '@nestjs/config';

/**
 * The build policy: which installed Android builds the API still serves. One
 * reader for `GET /config/app-version` and for `AppVersionGuard`, so the
 * minimum the app is told and the minimum it is held to cannot differ.
 *
 * The unit is the Play `versionCode`, an integer Play requires to rise with
 * every upload. Never the `versionName`: until 2026-11-07 every build reported
 * the name "1.0.0" from its `.env`, whatever it was, so a name says nothing
 * about which build sent a request.
 */

/** Play's own ceiling for a versionCode. */
const PLAY_MAX_VERSION_CODE = 2_100_000_000;

/**
 * What a build from before 2026-11-07 is told as its text minimum, once a
 * minimum build is set. Those builds send `X-App-Version: 1.0.0` and no build
 * number, so they cannot be told apart; any minimum set after this change is
 * above all of them, and "1.0.1" is the smallest name their own check reads as
 * newer than "1.0.0".
 */
export const LEGACY_FORCE_VERSION_NAME = '1.0.1';
export const LEGACY_NO_MINIMUM = '0.0.0';

/**
 * `MIN_ANDROID_VERSION_CODE`: the lowest Android build still served. 0 (the
 * default, also for an empty value) means no minimum. `env.validation.ts`
 * refuses to boot on anything but an integer in Play's range, so the fallback
 * here only covers a config built without that schema (tests).
 */
export function minAndroidVersionCode(config: ConfigService): number {
  const raw = Number(config.get<number | string>('MIN_ANDROID_VERSION_CODE') ?? 0);
  return Number.isInteger(raw) && raw >= 0 && raw <= PLAY_MAX_VERSION_CODE ? raw : 0;
}

/**
 * The build number in an `X-App-Build` header, or null when there is none or
 * it is not a Play versionCode (digits only, no sign, no leading zero, within
 * Play's range). Strict on purpose: `parseInt("12abc")` is 12, and a header a
 * client can write must not be read more generously than Play reads the build.
 */
export function parseVersionCode(header: string | string[] | undefined): number | null {
  if (typeof header !== 'string' || !/^[1-9]\d{0,9}$/.test(header)) {
    return null;
  }
  const code = Number(header);
  return code <= PLAY_MAX_VERSION_CODE ? code : null;
}
