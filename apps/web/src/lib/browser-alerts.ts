/**
 * Browser alerts for the merchant dashboard: Firebase Cloud Messaging web push
 * (.claude/work/merchant-daily-availability.md, Alerts, C14).
 *
 * The browser's push address is its Firebase Installation ID (FID): `register`
 * subscribes it and hands it to `onRegistered`, which posts it to
 * `POST /notifications/device-token` once per signed-in user; the sign-out
 * deletes it (`releaseBrowserAlerts`). `getToken` is deprecated in firebase 13
 * and is not used.
 *
 * Firebase itself is always loaded with a dynamic import, only when it is
 * needed. This module is not: the dashboard's alerts card imports it
 * statically (so /merchant/dashboard carries it), and the sign-out loads it on
 * demand (`browser-alerts-sign-out`).
 *
 * The permission is asked only from the "Allow alerts" tap (`requestAlertsPermission`),
 * never on load: `register` itself asks when the permission is still
 * `default`, so it is called only once the permission is `granted`.
 */
import type { FirebaseApp } from 'firebase/app';
import type { Messaging } from 'firebase/messaging';

import { useAuthStore } from '@/lib/auth';
import { notificationsService } from '@/services/notifications.service';

/** The worker in `public/`, served at the site root so its scope can be `/`. */
export const ALERTS_WORKER_PATH = '/firebase-messaging-sw.js';

/** A worker that never activates (blocked script, broken CDN) fails the attempt rather than hanging it. */
const WORKER_ACTIVE_TIMEOUT_MS = 10_000;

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

/** What the server is told about this browser: alerts on, or taken back (the phones' `denied`). */
type ReportedPermission = 'granted' | 'denied';

/**
 * What this tab last told the server about this browser, for which signed-in
 * user, and the post. The same again is not posted twice; a failed post is
 * forgotten so the next attempt posts again, and so is every post when the
 * session ends (`forgetPostsOnSessionEnd`).
 */
let posted: {
  userId: string;
  fid: string;
  osPermission: ReportedPermission;
  promise: Promise<void>;
} | null = null;
/** Stops watching the session; set once a post is remembered. */
let stopWatchingSession: (() => void) | null = null;

/**
 * Forgets what was posted the moment the session ends, however it ends (a
 * sign-out, an expired or suspended session, another tab's sign-out), at once
 * and with no request: the next user to sign in in this tab, or the same one
 * again, posts the FID again, and the server gives a FID to whoever posts it
 * last.
 */
function forgetPostsOnSessionEnd(): void {
  stopWatchingSession ??= useAuthStore.subscribe((state, previous) => {
    if (previous.isAuthenticated && !state.isAuthenticated) posted = null;
  });
}

function postFidOnce(fid: string, osPermission: ReportedPermission): Promise<void> {
  // No one signed in (Firebase renewing the FID after the session ended): there
  // is no one to save it for; the next sign-in's registration posts it.
  const userId = useAuthStore.getState().user?.userId;
  if (!userId) return Promise.resolve();
  if (posted?.userId === userId && posted.fid === fid && posted.osPermission === osPermission) {
    return posted.promise;
  }
  const promise = notificationsService
    .addDeviceToken({ deviceToken: fid, platform: 'web', osPermission })
    .then(() => undefined);
  const entry = { userId, fid, osPermission, promise };
  posted = entry;
  forgetPostsOnSessionEnd();
  promise.catch(() => {
    if (posted === entry) posted = null;
  });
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
    lastPost = postFidOnce(fid, 'granted');
  });
  connected = { fb, app, messaging };
  return connected;
}

/** This browser's FID, read from its installation (no permission needed). */
function installationId({ fb, app }: Connected): Promise<string> {
  return fb.installations.getId(fb.installations.getInstallations(app));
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

/**
 * Whether this browser turned alerts on, for anyone, at some point: the alerts
 * worker is registered at the root. Read without loading Firebase, so a
 * browser that never did pays nothing.
 */
async function alertsWereTurnedOnHere(): Promise<boolean> {
  if (alertsAvailability() !== 'available') return false;
  return isAlertsWorker(await navigator.serviceWorker.getRegistration('/'));
}

async function release(): Promise<void> {
  const config = browserAlertsConfig();
  if (config === null || !(await alertsWereTurnedOnHere())) return;
  // Whatever the permission is now: alerts blocked or reset after they were on
  // leave the FID on the server all the same.
  const firebase = await connect(config);
  const fid = await installationId(firebase).catch(() => null);
  // The server first, not on Firebase's word: its `onUnregistered` runs only
  // after its own FCM delete succeeded, so the DELETE does not wait for it.
  const removed = fid === null ? Promise.resolve() : notificationsService.removeDeviceToken(fid);
  // The server no longer has it for anyone: whoever signs in next posts it again.
  posted = null;
  await Promise.allSettled([removed, firebase.fb.messaging.unregister(firebase.messaging)]);
}

/**
 * On sign-out, before the session ends: this browser stops receiving the
 * user's alerts (`DELETE /notifications/device-token` for its FID, then
 * Firebase unregister). Best effort and never throws. The sign-out bounds it
 * in time, loading this module included (`browser-alerts-sign-out`).
 */
export async function releaseBrowserAlerts(): Promise<void> {
  await release().catch(() => undefined);
}

/**
 * The permission was taken back while the page is open (blocked, or reset to
 * ask): the server hears it the way it hears it from a phone,
 * `POST /notifications/device-token` with `osPermission: 'denied'`, and stops
 * sending here until a registration says `granted` again. Only a browser that
 * turned alerts on has a FID on the server to report; another reports nothing
 * (reading its FID would create one). Best effort, never throws.
 */
export async function reportAlertsDenied(config: BrowserAlertsConfig): Promise<void> {
  try {
    if (!(await alertsWereTurnedOnHere())) return;
    const fid = await installationId(await connect(config));
    await postFidOnce(fid, 'denied');
  } catch {
    // The next change, or the next registration, tells the server again.
  }
}

/**
 * Calls `onChange` with the notification permission each time it changes
 * while the page is open (site settings, the browser's own prompt), where the
 * Permissions API can watch `notifications`; elsewhere it does nothing.
 * Returns the function that stops watching.
 */
export function watchAlertsPermission(
  onChange: (permission: NotificationPermission) => void,
): () => void {
  let status: PermissionStatus | null = null;
  let stopped = false;
  const listener = () => {
    if (status) onChange(status.state === 'prompt' ? 'default' : status.state);
  };
  const permissions = typeof navigator === 'undefined' ? undefined : navigator.permissions;
  if (typeof permissions?.query === 'function') {
    permissions.query({ name: 'notifications' }).then(
      result => {
        if (stopped) return;
        status = result;
        result.addEventListener('change', listener);
      },
      // A browser that cannot query 'notifications' refuses it with a TypeError.
      () => undefined,
    );
  }
  return () => {
    stopped = true;
    status?.removeEventListener('change', listener);
  };
}

/** Tests only: forget the Firebase instance and what was posted. */
export function resetBrowserAlertsForTests(): void {
  connected = null;
  posted = null;
  lastPost = null;
  stopWatchingSession?.();
  stopWatchingSession = null;
}
