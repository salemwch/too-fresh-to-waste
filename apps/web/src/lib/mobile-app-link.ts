/**
 * Links that open the installed mobile app from a web page (after email
 * verification on a phone, the referral page's "open the app" button).
 *
 * The scheme must be one the app registers: `prefixes` in
 * apps/mobile/src/navigation/linking.ts, AndroidManifest.xml and Info.plist.
 * The mobile `linking.test.ts` reads the constant below and fails when the app
 * does not accept it, because a link with an unregistered scheme does nothing
 * on a phone - no error, no app.
 */
const MOBILE_APP_SCHEME = 'toofreshtowaste';

/** `path` is the in-app route with its query, without a leading slash. */
export function mobileAppLink(path: string): string {
  return `${MOBILE_APP_SCHEME}://${path}`;
}
