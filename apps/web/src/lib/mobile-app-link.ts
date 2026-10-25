/**
 * Links that open the installed mobile app from a web page (after email
 * verification on a phone, the referral page's "open the app" button).
 *
 * The scheme is `MOBILE_APP_SCHEME` from `@foodwaste/shared`, the one the
 * app's linking `prefixes` are built from; the mobile `linking.test.ts`
 * checks AndroidManifest.xml and Info.plist register it, because a link with
 * an unregistered scheme does nothing on a phone - no error, no app.
 */
import { MOBILE_APP_SCHEME } from '@foodwaste/shared';

/** `path` is the in-app route with its query, without a leading slash. */
export function mobileAppLink(path: string): string {
  return `${MOBILE_APP_SCHEME}://${path}`;
}
