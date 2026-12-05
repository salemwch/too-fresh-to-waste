/*
 * Browser alerts for the merchant dashboard (Firebase Cloud Messaging).
 *
 * Registered by src/lib/browser-alerts.ts at scope '/', with the Firebase web
 * config in this script's own query string: a static file cannot read the
 * build's environment.
 *
 * Firebase's messaging worker shows a push only when no tab of the site is
 * visible; with one visible it posts the message to the tabs instead and shows
 * nothing (the firebase package 13.4.0, which bundles @firebase/messaging
 * 0.13.3: its sw onPush). And on a tap it only focuses a tab of the site when
 * one exists, without opening the push's link. So this worker adds two
 * listeners, before Firebase's own:
 * - push: with a tab visible, shows the notification itself, exactly as
 *   Firebase would (the push's whole webpush.notification: title, body, icon,
 *   tag, requireInteraction, vibrate), the message kept under FCM_MSG;
 * - notificationclick: for every FCM notification, opens the path, query and
 *   hash of its fcmOptions.link on this worker's own origin (the link may name
 *   www. or the apex), focusing the tab already on that page or opening a new
 *   one; with no link, it focuses a tab of the site, else opens the dashboard.
 *   It never closes an alert without opening something, and never navigates
 *   another tab away, which could lose unsaved work.
 *
 * No fetch handler: the worker never sits between the page and the network.
 *
 * The SDK version is the web app's firebase dependency (package.json) and the
 * CSP's script-src entry (content-security-policy.js FIREBASE_SDK_CDN); the
 * three are held together by src/__tests__/browser-alerts-worker.test.ts.
 * Pattern from https://firebase.google.com/docs/cloud-messaging/web/receive-messages
 */
importScripts('https://www.gstatic.com/firebasejs/13.4.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/13.4.0/firebase-messaging-compat.js');

/** The key Firebase's worker keeps the message under on its notifications. */
const FCM_MSG = 'FCM_MSG';

const params = new URL(self.location.href).searchParams;
const config = {
  apiKey: params.get('apiKey'),
  authDomain: params.get('authDomain'),
  projectId: params.get('projectId'),
  messagingSenderId: params.get('messagingSenderId'),
  appId: params.get('appId'),
};

/** The same windows, and the same test, Firebase uses to decide a push is foreground. */
function windows() {
  return self.clients.matchAll({ type: 'window', includeUncontrolled: true });
}
function anyVisible(list) {
  return list.some(
    client => client.visibilityState === 'visible' && !client.url.startsWith('chrome-extension://'),
  );
}

function readPush(event) {
  try {
    return event.data ? event.data.json() : null;
  } catch {
    return null;
  }
}

function onPush(event) {
  const message = readPush(event);
  if (!message || !message.notification) return;
  event.waitUntil(
    windows().then(list => {
      // Background: Firebase's own listener shows it.
      if (!anyVisible(list)) return undefined;
      const options = Object.assign({}, message.notification, { data: { [FCM_MSG]: message } });
      return self.registration.showNotification(message.notification.title || '', options);
    }),
  );
}

/** Where a tap with no link goes when no tab of the site is open; the middleware adds the language. */
const DASHBOARD_PATH = '/merchant/dashboard';

/**
 * The page the push links to (Firebase writes fcmOptions.link into
 * click_action), always on this worker's own origin: the link keeps its path,
 * query and hash, whatever origin it names. Null with no link, or one that is
 * not a web address.
 */
function pageOf(message) {
  const link =
    (message.fcmOptions && message.fcmOptions.link) ||
    (message.notification && message.notification.click_action);
  if (!link) return null;
  let url;
  try {
    url = new URL(link, self.location.href);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  // Set part by part, never parsed from a string: a path such as
  // //other.example stays a path on this origin.
  const page = new URL(self.location.origin);
  page.pathname = url.pathname;
  page.search = url.search;
  page.hash = url.hash;
  return page.href;
}

function onNotificationClick(event) {
  const data = event.notification && event.notification.data;
  const message = data && data[FCM_MSG];
  // Not an FCM notification, or an action button: not ours to handle.
  if (!message || event.action) return;
  // Firebase's own click listener would only focus a tab; this one replaces it.
  event.stopImmediatePropagation();
  event.notification.close();
  // Closed, so something always opens: its page, or with no link the site.
  const href = pageOf(message);
  event.waitUntil(
    windows().then(list => {
      if (href) {
        const open = list.find(client => client.url === href);
        return open ? open.focus() : self.clients.openWindow(href);
      }
      // Most recently focused first (Clients.matchAll).
      const site = list[0];
      return site
        ? site.focus()
        : self.clients.openWindow(new URL(DASHBOARD_PATH, self.location.origin).href);
    }),
  );
}

// Handlers must be added while the script first runs, so this is synchronous,
// and ours before Firebase's (listeners run in the order they were added).
if (config.apiKey && config.projectId && config.messagingSenderId && config.appId) {
  self.addEventListener('push', onPush);
  self.addEventListener('notificationclick', onNotificationClick);
  firebase.initializeApp(config);
  firebase.messaging();
}
