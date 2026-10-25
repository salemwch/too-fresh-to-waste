/**
 * The custom URL scheme the mobile app registers (`toofreshtowaste://...`).
 *
 * Read by every TypeScript place that builds or accepts one: the app's
 * linking `prefixes`, the web's "open the app" links (`mobile-app-link.ts`),
 * and the backend's default `MOBILE_DEEP_LINK` (the Konnect payment return).
 * The native registrations cannot import it: the mobile `linking.test.ts`
 * checks AndroidManifest.xml and Info.plist against it. A link with a scheme
 * the phone does not know does nothing: no error, no app.
 */
export const MOBILE_APP_SCHEME = 'toofreshtowaste';
