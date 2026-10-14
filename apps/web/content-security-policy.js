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
    // map; it then pulls its modules from maps.gstatic.com.
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://www.googletagmanager.com https://www.google-analytics.com https://va.vercel-scripts.com https://maps.googleapis.com https://maps.gstatic.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    // Map tiles are images from several Google hosts; marker and control
    // sprites come from gstatic. The backend origin serves uploaded images.
    [
      "img-src 'self' data: blob:",
      ...backendHttp,
      ...devImages,
      'https://storage.googleapis.com https://firebasestorage.googleapis.com https://*.supabase.co https://www.google-analytics.com https://www.googletagmanager.com https://maps.googleapis.com https://maps.gstatic.com https://*.googleusercontent.com',
    ].join(' '),
    "font-src 'self' https://fonts.gstatic.com",
    // The Maps JS API fetches tile metadata and place data over XHR.
    [
      "connect-src 'self' https://www.google-analytics.com https://region1.google-analytics.com https://vitals.vercel-insights.com https://maps.googleapis.com",
      ...backend,
    ].join(' '),
    // blob: workers, e.g. Sentry's worker-based envelope transport.
    "worker-src 'self' blob:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; ');
}

module.exports = { buildContentSecurityPolicy };
