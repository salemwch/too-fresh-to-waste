/**
 * @jest-environment node
 */

/**
 * The browser-alerts worker (public/firebase-messaging-sw.js), run in a
 * sandbox with Firebase's globals and the worker scope stubbed:
 *
 * - its Firebase compat scripts are the same version as the page's firebase
 *   dependency, from the one path the CSP allows;
 * - it reads its config from its own query, the names `alertsWorkerUrl` sends;
 * - with a tab of the site visible, where Firebase shows nothing, it shows the
 *   push itself with every field of webpush.notification;
 * - a tap opens the push's link (Firebase alone only focuses a tab), never a
 *   link to another origin, and leaves other notifications alone;
 * - its listeners come before Firebase's, and it has no fetch handler.
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import { FIREBASE_SDK_CDN } from '../../content-security-policy';
import { ALERTS_WORKER_PATH, alertsWorkerUrl } from '../lib/browser-alerts';

const WORKER = path.join(__dirname, '..', '..', 'public', ALERTS_WORKER_PATH);
const source = fs.readFileSync(WORKER, 'utf8');

// eslint-disable-next-line @typescript-eslint/no-require-imports -- the installed version, not the manifest range
const firebaseVersion = (require('firebase/package.json') as { version: string }).version;

const ORIGIN = 'https://toofreshtowaste.com';
const FIREBASE = {
  apiKey: 'key',
  authDomain: 'proj.firebaseapp.com',
  projectId: 'proj',
  messagingSenderId: '123',
  appId: '1:123:web:abc',
};
const WORKER_URL = `${ORIGIN}${alertsWorkerUrl(FIREBASE)}`;

interface WindowStub {
  url: string;
  visibilityState: 'visible' | 'hidden';
  focus: jest.Mock;
}

type Listener = (event: unknown) => void;

function runWorker(url = WORKER_URL, windows: WindowStub[] = []) {
  const imported: string[] = [];
  const order: string[] = [];
  const listeners = new Map<string, Listener>();
  const initializeApp = jest.fn(() => order.push('initializeApp'));
  const messaging = jest.fn(() => order.push('messaging'));
  const showNotification = jest.fn(async () => undefined);
  const openWindow = jest.fn(async () => null);
  const matchAll = jest.fn(async () => windows);
  const addEventListener = (type: string, listener: Listener) => {
    order.push(`listener:${type}`);
    listeners.set(type, listener);
  };
  const context = {
    URL,
    Object,
    importScripts: (...urls: string[]) => imported.push(...urls),
    firebase: { initializeApp, messaging },
    self: {
      location: { href: url, origin: new URL(url).origin },
      addEventListener,
      registration: { showNotification },
      clients: { matchAll, openWindow },
    },
    addEventListener,
  };
  vm.runInNewContext(source, context);
  return {
    imported,
    order,
    listeners,
    initializeApp,
    messaging,
    showNotification,
    openWindow,
    matchAll,
  };
}

/** Fires an event at a listener and waits for what it handed to waitUntil. */
async function fire(listener: Listener | undefined, event: Record<string, unknown>) {
  const waits: Promise<unknown>[] = [];
  const stopImmediatePropagation = jest.fn();
  listener?.({
    ...event,
    waitUntil: (promise: Promise<unknown>) => waits.push(promise),
    stopImmediatePropagation,
  });
  await Promise.all(waits);
  return { stopImmediatePropagation, waited: waits.length };
}

const tab = (url: string, visibilityState: 'visible' | 'hidden' = 'visible'): WindowStub => ({
  url,
  visibilityState,
  focus: jest.fn(async () => undefined),
});

/** A push as FCM delivers it to the worker: webpush.notification, the link in click_action. */
const NOTIFICATION = {
  title: 'New order',
  body: '2 Surprise Bags, pickup 19:00-20:00',
  icon: '/icon-192.png',
  tag: 'order-665f',
  requireInteraction: true,
  vibrate: [300, 100, 300],
  click_action: `${ORIGIN}/fr/merchant/orders/665f`,
};
const MESSAGE = { from: '123', fcmMessageId: 'm1', notification: NOTIFICATION };
const pushEvent = (body: unknown) => ({
  data: {
    json: () => {
      if (typeof body === 'string') throw new SyntaxError('not JSON');
      return body;
    },
  },
});

describe('the browser-alerts worker', () => {
  it('imports the installed firebase version from the path the CSP allows', () => {
    const { imported } = runWorker();

    expect(imported).toEqual([
      `${FIREBASE_SDK_CDN}firebase-app-compat.js`,
      `${FIREBASE_SDK_CDN}firebase-messaging-compat.js`,
    ]);
    expect(FIREBASE_SDK_CDN).toBe(`https://www.gstatic.com/firebasejs/${firebaseVersion}/`);
  });

  it('initialises Firebase messaging with the config the page puts in its URL', () => {
    const { initializeApp, messaging } = runWorker();

    expect(initializeApp).toHaveBeenCalledWith(FIREBASE);
    expect(messaging).toHaveBeenCalledTimes(1);
  });

  it.each(['apiKey', 'projectId', 'messagingSenderId', 'appId'] as const)(
    'starts nothing when %s is missing from its URL',
    name => {
      const { [name]: _dropped, ...rest } = FIREBASE;
      const query = new URLSearchParams(rest).toString();
      const { initializeApp, messaging, listeners } = runWorker(
        `${ORIGIN}${ALERTS_WORKER_PATH}?${query}`,
      );

      expect(initializeApp).not.toHaveBeenCalled();
      expect(messaging).not.toHaveBeenCalled();
      expect(listeners.size).toBe(0);
    },
  );

  it("adds its listeners before Firebase's, and no fetch handler", () => {
    const { order, listeners } = runWorker();

    expect(order).toEqual([
      'listener:push',
      'listener:notificationclick',
      'initializeApp',
      'messaging',
    ]);
    expect(listeners.has('fetch')).toBe(false);
    expect(source).not.toMatch(/addEventListener\(\s*['"]fetch['"]|onfetch/);
  });
});

describe('a push while a tab of the site is visible', () => {
  it('is shown with every field of the webpush notification, the message kept for the tap', async () => {
    const worker = runWorker(WORKER_URL, [tab(`${ORIGIN}/fr/merchant/dashboard`)]);

    await fire(worker.listeners.get('push'), pushEvent(MESSAGE));

    expect(worker.matchAll).toHaveBeenCalledWith({ type: 'window', includeUncontrolled: true });
    expect(worker.showNotification).toHaveBeenCalledTimes(1);
    expect(worker.showNotification).toHaveBeenCalledWith('New order', {
      ...NOTIFICATION,
      data: { FCM_MSG: MESSAGE },
    });
  });

  it.each([
    ['no tab is open', []],
    ['every tab is hidden', [tab(`${ORIGIN}/fr/merchant/dashboard`, 'hidden')]],
    ['only an extension page is visible', [tab('chrome-extension://abc/background.html')]],
  ])('is left to Firebase when %s', async (_label, windows) => {
    const worker = runWorker(WORKER_URL, windows);

    await fire(worker.listeners.get('push'), pushEvent(MESSAGE));

    expect(worker.showNotification).not.toHaveBeenCalled();
  });

  it.each([
    ['carries no notification', pushEvent({ data: { k: 'v' } })],
    ['is not JSON', pushEvent('not json')],
    ['has no data', {}],
  ])('shows nothing when the push %s', async (_label, event) => {
    const worker = runWorker(WORKER_URL, [tab(`${ORIGIN}/fr/merchant/dashboard`)]);

    const { waited } = await fire(worker.listeners.get('push'), event);

    expect(waited).toBe(0);
    expect(worker.showNotification).not.toHaveBeenCalled();
  });
});

describe('a tap on an alert', () => {
  const clickEvent = (data: unknown, action = '') => ({
    action,
    notification: { data, close: jest.fn() },
  });

  it("opens the push's link in a new tab when no tab is on that page", async () => {
    const dashboard = tab(`${ORIGIN}/fr/merchant/dashboard`, 'hidden');
    const worker = runWorker(WORKER_URL, [dashboard]);
    const event = clickEvent({ FCM_MSG: MESSAGE });

    const { stopImmediatePropagation } = await fire(
      worker.listeners.get('notificationclick'),
      event,
    );

    expect(worker.openWindow).toHaveBeenCalledWith(NOTIFICATION.click_action);
    expect(dashboard.focus).not.toHaveBeenCalled();
    expect(event.notification.close).toHaveBeenCalled();
    // Firebase's own listener, which would only focus the dashboard, does not run.
    expect(stopImmediatePropagation).toHaveBeenCalled();
  });

  it('focuses the tab already on that page instead of opening another', async () => {
    const order = tab(NOTIFICATION.click_action, 'hidden');
    const worker = runWorker(WORKER_URL, [tab(`${ORIGIN}/fr/merchant/dashboard`), order]);

    await fire(worker.listeners.get('notificationclick'), clickEvent({ FCM_MSG: MESSAGE }));

    expect(order.focus).toHaveBeenCalled();
    expect(worker.openWindow).not.toHaveBeenCalled();
  });

  it('reads the link from fcmOptions too', async () => {
    const worker = runWorker();
    const link = `${ORIGIN}/ar/merchant/dashboard`;

    await fire(
      worker.listeners.get('notificationclick'),
      clickEvent({ FCM_MSG: { notification: { title: 't' }, fcmOptions: { link } } }),
    );

    expect(worker.openWindow).toHaveBeenCalledWith(link);
  });

  const linked = (link: string) => ({
    FCM_MSG: { notification: { title: 't', click_action: link } },
  });

  it('opens the same path, query and hash on its own origin when the link names the www host', async () => {
    const worker = runWorker();

    await fire(
      worker.listeners.get('notificationclick'),
      clickEvent(
        linked('https://www.toofreshtowaste.com/fr/merchant/orders/665f?from=alert#items'),
      ),
    );

    expect(worker.openWindow).toHaveBeenCalledWith(
      `${ORIGIN}/fr/merchant/orders/665f?from=alert#items`,
    );
  });

  it('focuses the tab already on that page when the link names the www host', async () => {
    const order = tab(`${ORIGIN}/fr/merchant/orders/665f`, 'hidden');
    const worker = runWorker(WORKER_URL, [order]);

    await fire(
      worker.listeners.get('notificationclick'),
      clickEvent(linked('https://www.toofreshtowaste.com/fr/merchant/orders/665f')),
    );

    expect(order.focus).toHaveBeenCalled();
    expect(worker.openWindow).not.toHaveBeenCalled();
  });

  it('never opens another origin: a link to one opens that path on the site', async () => {
    const worker = runWorker();

    await fire(
      worker.listeners.get('notificationclick'),
      clickEvent(linked('https://evil.example/x?y=1#z')),
    );

    expect(worker.openWindow).toHaveBeenCalledWith(`${ORIGIN}/x?y=1#z`);
  });

  it('a path that looks like another host stays a path on the site', async () => {
    const worker = runWorker();

    await fire(
      worker.listeners.get('notificationclick'),
      clickEvent(linked('https://www.toofreshtowaste.com//evil.example/x')),
    );

    const opened = (worker.openWindow.mock.calls as unknown as string[][])[0]?.[0] ?? '';
    expect(new URL(opened).origin).toBe(ORIGIN);
    expect(opened).toBe(`${ORIGIN}//evil.example/x`);
  });

  it('with no link, focuses an open tab of the site', async () => {
    const dashboard = tab(`${ORIGIN}/fr/merchant/dashboard`, 'hidden');
    const worker = runWorker(WORKER_URL, [dashboard]);

    await fire(
      worker.listeners.get('notificationclick'),
      clickEvent({ FCM_MSG: { notification: { title: 't' } } }),
    );

    expect(dashboard.focus).toHaveBeenCalled();
    expect(worker.openWindow).not.toHaveBeenCalled();
  });

  it('with no link and no tab of the site open, opens the dashboard', async () => {
    const worker = runWorker();

    await fire(
      worker.listeners.get('notificationclick'),
      clickEvent({ FCM_MSG: { notification: { title: 't' } } }),
    );

    expect(worker.openWindow).toHaveBeenCalledWith(`${ORIGIN}/merchant/dashboard`);
  });

  it.each([
    ['a script link', 'javascript:alert(1)'],
    ['a mail link', 'mailto:shop@example.com'],
    ['a link that is not an address', 'http://['],
  ])('takes %s as no link: opens the dashboard', async (_label, link) => {
    const worker = runWorker();

    await fire(worker.listeners.get('notificationclick'), clickEvent(linked(link)));

    expect(worker.openWindow).toHaveBeenCalledWith(`${ORIGIN}/merchant/dashboard`);
  });

  it.each([
    ['no link', { FCM_MSG: { notification: { title: 't' } } }],
    ['a link to another origin', linked('https://evil.example/x')],
    ['a script link', linked('javascript:alert(1)')],
    ['a link that is not an address', linked('http://[')],
  ])('never closes an alert without opening something: %s', async (_label, data) => {
    const worker = runWorker();
    const event = clickEvent(data);

    await fire(worker.listeners.get('notificationclick'), event);

    expect(event.notification.close).toHaveBeenCalled();
    expect(worker.openWindow).toHaveBeenCalledTimes(1);
    const opened = (worker.openWindow.mock.calls as unknown as string[][])[0]?.[0] ?? '';
    expect(new URL(opened).origin).toBe(ORIGIN);
  });

  it.each([
    ['a notification that is not from FCM', clickEvent({ other: true })],
    ['a notification with no data', clickEvent(undefined)],
    ['an action button', clickEvent({ FCM_MSG: MESSAGE }, 'later')],
  ])('leaves %s to the other listeners', async (_label, event) => {
    const worker = runWorker();

    const { stopImmediatePropagation, waited } = await fire(
      worker.listeners.get('notificationclick'),
      event,
    );

    expect(stopImmediatePropagation).not.toHaveBeenCalled();
    expect(waited).toBe(0);
    expect(worker.openWindow).not.toHaveBeenCalled();
    expect(event.notification.close).not.toHaveBeenCalled();
  });
});
