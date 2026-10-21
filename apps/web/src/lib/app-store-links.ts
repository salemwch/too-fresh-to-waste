/**
 * Where the "Download the app" buttons point.
 *
 * ## Why this is one module
 *
 * Nineteen download buttons across the header, footer and four marketing pages
 * all opened a "coming soon" modal, because there was nothing to link to yet.
 * The day the app is published that has to become a real link in nineteen
 * places at once, and any one that is missed keeps telling visitors the app is
 * not out.
 *
 * So the decision lives here and nowhere else: a button links when a store URL
 * is known and falls back to the launch modal when it is not.
 *
 * ## Android is published, so its URL is committed (2026-10-21)
 *
 * The app is live on Google Play. Its listing URL is public and fixed by the
 * package id, so it is the default here rather than something every build has
 * to be given: a preview or local build without `NEXT_PUBLIC_PLAY_STORE_URL`
 * used to turn every Google Play button into "coming soon" for an app that was
 * already out. The variable still overrides it, and a value that is not a real
 * Play URL falls back to this default, never to the modal.
 *
 * ## The two platforms are independent on purpose
 *
 * Android and iOS resolve separately. This app ships Android only - iOS builds
 * need a macOS runner with Xcode (see CLAUDE.md) - so Google Play buttons are
 * links, App Store buttons open the modal ("coming soon on the App Store", with
 * the Google Play link), and nobody is sent to a 404 on the App Store. iOS goes
 * live with `NEXT_PUBLIC_APP_STORE_URL` and a redeploy.
 *
 * ## `process.env` is read with literal keys, deliberately
 *
 * Next.js inlines `NEXT_PUBLIC_*` into the client bundle at build time by
 * textually substituting `process.env.NEXT_PUBLIC_FOO`. A dynamic lookup -
 * `process.env[key]` - is not substituted and evaluates to `undefined` in the
 * browser, so the buttons would silently stay on the modal in production while
 * working in `next dev`. The literal reads below are what make this work.
 */

export type AppPlatform = 'android' | 'ios';

/**
 * The published Google Play listing. The same URL the backend sends as the
 * update link (`app-config.controller.ts`, `APP_UPDATE_URL` fallback).
 */
const PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=com.toofreshtowaste.app';

/**
 * Raw values, read once at module scope with literal keys so the Next.js build
 * can inline them. Empty or unset means "not published yet".
 */
const RAW_STORE_URLS: Record<AppPlatform, string | undefined> = {
  android: process.env['NEXT_PUBLIC_PLAY_STORE_URL'],
  ios: process.env['NEXT_PUBLIC_APP_STORE_URL'],
};

/**
 * Only ever link somewhere a store actually lives.
 *
 * A mistyped environment variable would otherwise become a live anchor on the
 * homepage pointing at whatever was pasted in. A value must be https, on a
 * known store host, and the address of one listing (a Play URL with no `id`
 * opens the Play homepage). Anything else is ignored: Android falls back to
 * the committed `PLAY_STORE_URL`, iOS to the launch modal.
 */
const ALLOWED_STORE_HOSTS: Record<AppPlatform, readonly string[]> = {
  android: ['play.google.com'],
  ios: ['apps.apple.com', 'itunes.apple.com'],
};

const IS_LISTING: Record<AppPlatform, (url: URL) => boolean> = {
  android: url => url.pathname === '/store/apps/details' && Boolean(url.searchParams.get('id')),
  ios: url => /\/app\/.*id\d+/.test(url.pathname),
};

function resolve(platform: AppPlatform): string | null {
  const raw = RAW_STORE_URLS[platform]?.trim();
  if (!raw) return null;

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }

  if (url.protocol !== 'https:') return null;
  if (!ALLOWED_STORE_HOSTS[platform].includes(url.hostname)) return null;
  if (!IS_LISTING[platform](url)) return null;

  return url.toString();
}

/**
 * Resolved once per platform. These are build-time constants, so there is
 * nothing to recompute per render.
 */
const STORE_URLS: Record<AppPlatform, string | null> = {
  android: resolve('android') ?? PLAY_STORE_URL,
  ios: resolve('ios'),
};

/** The store URL for a platform, or `null` when it is not published yet. */
export function getStoreUrl(platform: AppPlatform): string | null {
  return STORE_URLS[platform];
}

/**
 * Where a button with no specific platform should go.
 *
 * Android is the only platform this app ships, so a generic "Download the app"
 * CTA resolves there. Never `null` now that Android is published; the return
 * type stays nullable so the buttons keep one code path for both platforms.
 *
 * The rendered link does not sniff the user agent: choosing it from
 * `navigator.userAgent` differs between the server and client renders, which is
 * a hydration mismatch. An iPhone visitor is handled at click time instead
 * (`isAppleMobileDevice`, in `AppDownloadButton`), where no render depends on it.
 */
export function getPrimaryStoreUrl(): string | null {
  return STORE_URLS.android;
}

/**
 * Whether this browser is an iPhone or iPad, read at click time only, never
 * during render (see `getPrimaryStoreUrl`). iPadOS reports itself as a Mac,
 * so a Mac with a touch screen counts too.
 */
export function isAppleMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua)) return true;
  return /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
}
