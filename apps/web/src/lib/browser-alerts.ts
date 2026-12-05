/**
 * Browser alerts for the merchant dashboard: Firebase Cloud Messaging web push
 * (.claude/work/merchant-daily-availability.md, Alerts, C14).
 *
 * The browser's push address is its Firebase Installation ID (FID): `register`
 * subscribes it and hands it to `onRegistered`, which posts it once to
 * `POST /notifications/device-token`; `onUnregistered` deletes it. `getToken`
 * is deprecated in firebase 13 and is not used.
 *
 * Firebase is loaded with a dynamic import, only when a dashboard needs it, so
 * it stays out of every other route's JavaScript.
 *
 * The permission is asked only from the "Allow alerts" tap (`requestAlertsPermission`),
 * never on load: `register` itself asks when the permission is still
 * `default`, so it is called only once the permission is `granted`.
 */
import type { FirebaseApp } from 'firebase/app';
import type { Messaging } from 'firebase/messaging';

import { notificationsService } from '@/services/notifications.service';

/** The worker in `public/`, served at the site root so its scope can be `/`. */
export const ALERTS_WORKER_PATH = '/firebase-messaging-sw.js';

/** A worker that never activates (blocked script, broken CDN) fails the attempt rather than hanging it. */
const WORKER_ACTIVE_TIMEOUT_MS = 10_000;

/** Sign-out waits at most this long for the device to be released; it is best effort. */
export const RELEASE_TIMEOUT_MS = 3_000;

interface FirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  messagingSenderId: string;
  appId: string;
}

export interface BrowserAlertsConfig {
  firebase: FirebaseWebConfig;
  vapidKey: string;
}

/**
 * The Firebase web config, or null when any value is missing: the feature
 * then hides itself. Read per call with literal keys, which Next inlines at
 * build time (a `process.env[key]` lookup is not inlined).
 */
export function browserAlertsConfig(): BrowserAlertsConfig | null {
  const firebase: FirebaseWebConfig = {
    apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY ?? '',
    authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN ?? '',
    projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ?? '',
    messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID ?? '',
    appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID ?? '',
  };
  const vapidKey = process.env.NEXT_PUBLIC_FIREBASE_VAPID_KEY ?? '';
  const values = [...Object.values(firebase), vapidKey];
  return values.every(value => value.trim() !== '') ? { firebase, vapidKey } : null;
}

/** The worker's URL: it reads its Firebase config from its own query (a static file cannot see env). */
export function alertsWorkerUrl(firebase: FirebaseWebConfig): string {
  return `${ALERTS_WORKER_PATH}?${new URLSearchParams({ ...firebase }).toString()}`;
}

export type AlertsAvailability = 'unconfigured' | 'install-on-iphone' | 'unsupported' | 'available';

/** iPhone, iPod, or an iPad (which reports itself as a Mac with a touch screen). */
function isAppleMobile(): boolean {
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod/.test(ua) || (ua.includes('Macintosh') && navigator.maxTouchPoints > 1);
}

/** Opened from the Home Screen icon rather than in a Safari tab. */
function isStandalone(): boolean {
  const iosStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const displayMode =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches;
  return iosStandalone || displayMode;
}

/**
 * Whether this browser can get alerts, without loading Firebase. On iPhone and
 * iPad, web push exists only for a site added to the Home Screen and opened
 * from its icon, so a Safari tab gets the install hint instead.
 */
export function alertsAvailability(): AlertsAvailability {
  if (browserAlertsConfig() === null) return 'unconfigured';
  if (typeof window === 'undefined') return 'unsupported';
  if (isAppleMobile() && !isStandalone()) return 'install-on-iphone';
  const capable =
    'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
  return capable ? 'available' : 'unsupported';
}

/** The browser said it cannot run Firebase messaging (`isSupported` false). */
export class AlertsUnsupportedError extends Error {
  constructor() {
    super('Firebase messaging is not supported in this browser');
    this.name = 'AlertsUnsupportedError';
  }
}

/**
 * Asks for the permission. Called first thing in the button's tap handler,
 * before any other await: Safari and Firefox refuse a prompt that no longer
 * follows a user gesture.
 */
export function requestAlertsPermission(): Promise<NotificationPermission> {
  return Notification.requestPermission();
}

// ─── Firebase, loaded on demand ─────────────────────────────────────────────

type FirebaseModules = Awaited<ReturnType<typeof loadFirebase>>;

async function loadFirebase() {
  const [app, messaging, installations] = await Promise.all([
    import('firebase/app'),
    import('firebase/messaging'),
    import('firebase/installations'),
  ]);
  return { app, messaging, installations };
}

interface Connected {
  fb: FirebaseModules;
  app: FirebaseApp;
  messaging: Messaging;
}

let connected: Connected | null = null;
/** The FID last posted, and the post; cleared when it fails so the next attempt posts again. */
let posted: { fid: string; promise: Promise<void> } | null = null;
/** The FID deletes in flight, one per FID. */
const deleting = new Map<string, Promise<void>>();

function postFidOnce(fid: string): Promise<void> {
  if (posted?.fid === fid) return posted.promise;
  const promise = notificationsService
    .addDeviceToken({ deviceToken: fid, platform: 'web', osPermission: 'granted' })
    .then(() => undefined);
  const entry = { fid, promise };
  posted = entry;
  promise.catch(() => {
    if (posted === entry) posted = null;
  });
  return promise;
}

function deleteFid(fid: string): Promise<void> {
  const inFlight = deleting.get(fid);
  if (inFlight) return inFlight;
  const promise = notificationsService
    .removeDeviceToken(fid)
    .then(() => undefined)
    .finally(() => deleting.delete(fid));
  deleting.set(fid, promise);
  return promise;
}

/** The last post `onRegistered` started; read after `register` resolves. */
let lastPost: Promise<void> | null = null;

async function connect(config: BrowserAlertsConfig): Promise<Connected> {
  if (connected) return connected;
  const fb = await loadFirebase();
  if (!(await fb.messaging.isSupported())) throw new AlertsUnsupportedError();
  const app = fb.app.getApps()[0] ?? fb.app.initializeApp(config.firebase);
  const messaging = fb.messaging.getMessaging(app);
  fb.messaging.onRegistered(messaging, fid => {
    lastPost = postFidOnce(fid);
  });
  fb.messaging.onUnregistered(messaging, fid => {
    deleteFid(fid).catch(() => undefined);
  });
  connected = { fb, app, messaging };
  return connected;
}

function waitUntilActive(registration: ServiceWorkerRegistration): Promise<void> {
  if (registration.active) return Promise.resolve();
  const pending = registration.installing ?? registration.waiting;
  if (!pending) return Promise.reject(new Error('No service worker is installing'));
  const incoming: ServiceWorker = pending;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      incoming.removeEventListener('statechange', onChange);
      reject(new Error('The service worker did not activate'));
    }, WORKER_ACTIVE_TIMEOUT_MS);
    function onChange() {
      if (incoming.state === 'activated') {
        clearTimeout(timer);
        incoming.removeEventListener('statechange', onChange);
        resolve();
      } else if (incoming.state === 'redundant') {
        clearTimeout(timer);
        incoming.removeEventListener('statechange', onChange);
        reject(new Error('The service worker failed to install'));
      }
    }
    incoming.addEventListener('statechange', onChange);
  });
}

/**
 * Subscribes this browser and saves its FID for the signed-in user. Only
 * once the permission is granted. Resolves when the server has the FID;
 * rejects with `AlertsUnsupportedError` when Firebase cannot run here, or
 * with the failure (worker, Firebase, or the API) otherwise.
 */
export async function registerBrowserAlerts(config: BrowserAlertsConfig): Promise<void> {
  const registration = await navigator.serviceWorker.register(alertsWorkerUrl(config.firebase), {
    scope: '/',
  });
  await waitUntilActive(registration);
  const { fb, messaging } = await connect(config);
  lastPost = null;
  await fb.messaging.register(messaging, {
    vapidKey: config.vapidKey,
    serviceWorkerRegistration: registration,
  });
  // `register` resolves after it has called `onRegistered`; no call means no FID to save.
  const post = lastPost as Promise<void> | null;
  if (post === null) throw new Error('Firebase registered no installation id');
  await post;
}

function isAlertsWorker(registration: ServiceWorkerRegistration | undefined): boolean {
  const worker = registration?.active ?? registration?.waiting ?? registration?.installing;
  if (!worker) return false;
  return new URL(worker.scriptURL).pathname === ALERTS_WORKER_PATH;
}

async function release(): Promise<void> {
  const config = browserAlertsConfig();
  if (config === null || alertsAvailability() !== 'available') return;
  if (Notification.permission !== 'granted') return;
  // Nothing to release on a browser that never turned alerts on: Firebase is not loaded.
  const registration = await navigator.serviceWorker.getRegistration('/');
  if (!isAlertsWorker(registration)) return;
  const { fb, app, messaging } = await connect(config);
  try {
    // Calls `onUnregistered` on success, which deletes the FID on the server.
    await fb.messaging.unregister(messaging);
  } catch {
    // Firebase could not drop it: the server still forgets this browser for this user.
    const fid = await fb.installations.getId(fb.installations.getInstallations(app));
    deleteFid(fid).catch(() => undefined);
  }
  await Promise.allSettled([...deleting.values()]);
  // Signed out: the next user to sign in on this browser posts the FID again.
  posted = null;
}

/**
 * On sign-out, before the session ends: this browser stops receiving the
 * user's alerts (Firebase unregister, then `DELETE /notifications/device-token`).
 * Best effort, never throws, and gives up after `RELEASE_TIMEOUT_MS` so a
 * slow network never holds the sign-out.
 */
export async function releaseBrowserAlerts(): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>(resolve => {
    timer = setTimeout(resolve, RELEASE_TIMEOUT_MS);
  });
  try {
    await Promise.race([release().catch(() => undefined), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Tests only: forget the Firebase instance and what was posted. */
export function resetBrowserAlertsForTests(): void {
  connected = null;
  posted = null;
  lastPost = null;
  deleting.clear();
}
