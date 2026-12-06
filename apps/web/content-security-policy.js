/**
 * The web Content-Security-Policy, built per environment.
 *
 * Kept out of next.config.js so it can be unit tested
 * (src/__tests__/security/content-security-policy.test.ts).
 *
 * Production allows no localhost wildcard. It used to: img-src carried
 * `http://localhost:*` in every environment because development images come
 * from the local backend (audit F-22). Images from the backend are now allowed
 * through its configured origin, the same one connect-src already trusts; the
 * wildcard stays in development only, where images come from any local port.
 *
 * Known, deliberate allowances:
 * - script-src 'unsafe-eval': the Maps JavaScript API requires it in both
 *   Google's allowlist and strict CSP examples
 *   (https://developers.google.com/maps/documentation/javascript/content-security-policy),
 *   and a CSP is fixed per document, so it cannot be scoped to the one map
 *   page without breaking it after a client-side navigation.
 * - script-src 'unsafe-inline': Next.js injects inline scripts. The fix is a
 *   per-request nonce, which forces every page to render dynamically and so
 *   gives up the static/ISR marketing pages. Deferred; recorded in
 *   .claude/work/audit-remaining-2026-10-14.md.
 */

// Sign In With Google (Google Identity Services).
const GSI_CLIENT = 'https://accounts.google.com/gsi/client';
const GSI_STYLE = 'https://accounts.google.com/gsi/style';
const GSI_FRAMES = 'https://accounts.google.com/gsi/';

// Browser alerts (Firebase Cloud Messaging, src/lib/browser-alerts.ts). The
// worker public/firebase-messaging-sw.js imports Firebase's compat scripts from
// this exact versioned path (the pattern in
// https://firebase.google.com/docs/cloud-messaging/web/receive-messages); a
// worker's script is governed by the CSP of its own response, which is this
// one. Same version as the web app's firebase dependency, held together by
// src/__tests__/browser-alerts-worker.test.ts.
const FIREBASE_SDK_CDN = 'https://www.gstatic.com/firebasejs/13.4.0/';
// The hosts the messaging SDK calls to register the browser: Firebase
// Installations (its FID and auth token) and FCM registrations. Firebase's
// CSP notes (https://firebase.google.com/docs/web/environments-js-sdk) list no
// host for messaging; these are the endpoints in the SDK 13.4.0 itself
// (@firebase/installations INSTALLATIONS_API_URL, @firebase/messaging ENDPOINT).
const FIREBASE_MESSAGING_HOSTS = [
  'https://firebaseinstallations.googleapis.com',
  'https://fcmregistrations.googleapis.com',
];

/**
 * @param {{ isDev: boolean, apiOrigin: string, wsOrigin: string }} options
 * @returns {string}
 */
function buildContentSecurityPolicy({ isDev, apiOrigin, wsOrigin }) {
  // Exactly the configured backend: the API's public origin when deployed, a
  // local API for `pnpm build && pnpm start` against it. Never a wildcard.
  const backend = [apiOrigin, wsOrigin];
  const backendHttp = backend.filter(origin => /^https?:/.test(origin));
  const devImages = isDev ? ['http://localhost:*'] : [];

  return [
    "default-src 'self'",
    // maps.googleapis.com loads the Maps JavaScript API for the admin dispatch
    // map; it then pulls its modules from maps.gstatic.com. accounts.google.com
    // is Sign In With Google on /login and /merchant-signup, with exactly the
    // paths Google lists
    // (https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid#content_security_policy).
    `script-src 'self' 'unsafe-inline' 'unsafe-eval' https://www.googletagmanager.com https://www.google-analytics.com https://va.vercel-scripts.com https://maps.googleapis.com https://maps.gstatic.com ${GSI_CLIENT} ${FIREBASE_SDK_CDN}`,
    `style-src 'self' 'unsafe-inline' https://fonts.googleapis.com ${GSI_STYLE}`,
    // Map tiles are images from several Google hosts; marker and control
    // sprites come from gstatic. The backend origin serves uploaded images.
    [
      "img-src 'self' data: blob:",
      ...backendHttp,
      ...devImages,
      'https://*.supabase.co https://www.google-analytics.com https://www.googletagmanager.com https://maps.googleapis.com https://maps.gstatic.com https://*.googleusercontent.com',
    ].join(' '),
    "font-src 'self' https://fonts.gstatic.com",
    // The Maps JS API fetches tile metadata and place data over XHR.
    [
      "connect-src 'self' https://www.google-analytics.com https://region1.google-analytics.com https://vitals.vercel-insights.com https://maps.googleapis.com",
      GSI_FRAMES,
      ...FIREBASE_MESSAGING_HOSTS,
      ...backend,
    ].join(' '),
    // The Google button renders in an iframe from accounts.google.com.
    `frame-src ${GSI_FRAMES}`,
    // blob: workers, e.g. Sentry's worker-based envelope transport.
    "worker-src 'self' blob:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; ');
}

module.exports = { buildContentSecurityPolicy, FIREBASE_SDK_CDN };
