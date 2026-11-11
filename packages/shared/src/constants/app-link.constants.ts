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

/**
 * The query parameter naming the reader's language on an email link to a
 * website path the app opens itself (`/verify-email?token=...&lang=fr`).
 * Those paths stay at the root, with no `/{locale}/` prefix, so the installed
 * app keeps opening them. Written by the backend's `websiteLink`; read by the
 * web middleware (which sends the browser on to `/{lang}{path}`; it keeps its
 * own copy, held to this one by `middleware-lang-query.test.ts`, so the edge
 * bundle does not pull in this package) and by the app (`linkLanguage.ts`).
 */
export const LINK_LANGUAGE_PARAM = 'lang';
