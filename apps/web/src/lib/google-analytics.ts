/**
 * Google Analytics (gtag.js), started only after the visitor has accepted
 * analytics (lib/analytics-consent.ts) and stopped when they withdraw.
 *
 * Basic (blocking) consent: no Google script is requested and nothing is
 * queued for Google until `startGoogleAnalytics` runs. Consent Mode alone is
 * not relied on to block anything; its defaults are only set first, so that
 * the tag starts with ads storage denied.
 *
 * Idempotent: the scripts are inserted once per page, whatever the number of
 * calls, consent changes or client-side navigations. A withdrawal cannot
 * unload a script already running, so it turns the tag off with Google's
 * documented per-property switch (`window['ga-disable-<id>']`), records the
 * denial in Consent Mode, and deletes the `_ga` cookies.
 */

export const GA_SCRIPT_ID = 'ga-gtag';
export const GA_INIT_SCRIPT_ID = 'ga-init';

/** A GA4 measurement id. It is written into an inline script, so nothing else is accepted. */
export const MEASUREMENT_ID = /^G-[A-Z0-9]+$/;

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
    /** Google's per-property switch: true stops gtag.js sending for that id. */
    [disableFlag: `ga-disable-${string}`]: boolean | undefined;
  }
}

const disableFlag = (measurementId: string) => `ga-disable-${measurementId}` as const;

export function startGoogleAnalytics(measurementId: string): void {
  if (!MEASUREMENT_ID.test(measurementId)) return;

  // Withdrawn earlier on this page and accepted again: switch it back on.
  window[disableFlag(measurementId)] = false;
  if (document.getElementById(GA_SCRIPT_ID)) {
    window.gtag?.('consent', 'update', { analytics_storage: 'granted' });
    return;
  }

  // Consent defaults go on the queue before the tag itself: gtag.js reads the
  // queue in order, so 'consent' is applied before 'js' and 'config'.
  const init = document.createElement('script');
  init.id = GA_INIT_SCRIPT_ID;
  // Google's snippet, with gtag assigned on window rather than declared: the
  // same function, as an ordinary property that always pushes to the queue.
  init.text = `window.dataLayer = window.dataLayer || [];
window.gtag = function gtag(){window.dataLayer.push(arguments);};
gtag('consent', 'default', { analytics_storage: 'granted', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' });
gtag('js', new Date());
gtag('config', '${measurementId}');`;
  document.head.appendChild(init);

  const tag = document.createElement('script');
  tag.id = GA_SCRIPT_ID;
  tag.async = true;
  tag.src = `https://www.googletagmanager.com/gtag/js?id=${measurementId}`;
  document.head.appendChild(tag);
}

export function stopGoogleAnalytics(measurementId: string): void {
  if (!MEASUREMENT_ID.test(measurementId)) return;
  window[disableFlag(measurementId)] = true;
  window.gtag?.('consent', 'update', { analytics_storage: 'denied' });
  deleteAnalyticsCookies();
}

/**
 * `_ga` and `_ga_<container>`, on this host and on every parent domain GA may
 * have used (it sets them on the highest one it can, e.g. .toofreshtowaste.com).
 */
export function deleteAnalyticsCookies(): void {
  const names = document.cookie
    .split(';')
    .map(pair => pair.split('=')[0]?.trim() ?? '')
    .filter(name => name === '_ga' || name.startsWith('_ga_'));
  if (names.length === 0) return;

  const labels = window.location.hostname.split('.');
  const domains = [''];
  for (let i = 0; i < labels.length - 1; i++) {
    domains.push(`; domain=.${labels.slice(i).join('.')}`);
  }

  const expired = 'expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
  for (const name of names) {
    for (const domain of domains) document.cookie = `${name}=; ${expired}${domain}`;
  }
}
