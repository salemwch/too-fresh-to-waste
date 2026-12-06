import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';

import en from '@/messages/en.json';
import { adminService } from '@/services/admin.service';
import { notificationEngineService } from '@/services/notification-engine.service';

import AdminNotificationsPage from '../page';

/**
 * The page's engine tabs. Rules keeps its draft across a visit to another tab
 * (DESIGN.md §13.8: a tab switch never loses form state). The tabs are links
 * that change `?tab=`, so the page re-renders with a new search param, as here.
 */

let tab = 'rules';
jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(`tab=${tab}`),
}));
jest.mock('@/i18n/routing', () => ({
  Link: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
  usePathname: () => '/admin/notifications',
}));
// The engine tabs are chunks of their own (next/dynamic), resolved here as the app router does.
jest.mock('next/dynamic', () => jest.requireActual('next/dist/shared/lib/app-dynamic'));

/** How many times each tab's module was loaded: the chunk download, in the browser. */
let mockRulesLoads = 0;
let mockPerformanceLoads = 0;
jest.mock('@/components/dashboard/admin/notification-engine/engine-rules-tab', () => {
  mockRulesLoads += 1;
  return jest.requireActual('@/components/dashboard/admin/notification-engine/engine-rules-tab');
});
jest.mock('@/components/dashboard/admin/notification-engine/engine-performance-tab', () => {
  mockPerformanceLoads += 1;
  return jest.requireActual(
    '@/components/dashboard/admin/notification-engine/engine-performance-tab',
  );
});

jest.mock('@/services/admin.service', () => ({
  adminService: { getNotificationStats: jest.fn(), sendBroadcast: jest.fn() },
}));
jest.mock('@/services/notification-engine.service', () => ({
  notificationEngineService: {
    getSettings: jest.fn(),
    getCopy: jest.fn(),
    getStats: jest.fn(),
  },
}));

const ok = <T,>(data: T) => ({ data: { status: 200, data, timestamp: '' } }) as never;

beforeEach(() => {
  (adminService.getNotificationStats as jest.Mock).mockResolvedValue(
    ok({
      totalSent: 0,
      deliveredCount: 0,
      failedCount: 0,
      pendingCount: 0,
      deliveryRate: 0,
      channelBreakdown: [],
    }),
  );
  (notificationEngineService.getSettings as jest.Mock).mockResolvedValue(
    ok({
      version: 1,
      settings: {
        types: { favorite_back: { enabled: true } },
        quietHours: { start: '22:00', end: '08:00' },
        maxPromotionalPerDay: 3,
        peoplePerBag: 3,
        waveIntervalMinutes: 10,
        maxWaves: 3,
        settleMinutes: 2,
        minMinutesBeforePickupEnds: 30,
        scarcityMaxLeft: 5,
      },
      createdBy: null,
      reason: null,
      createdAt: null,
      restoredFrom: null,
    }),
  );
  (notificationEngineService.getCopy as jest.Mock).mockResolvedValue(
    ok({
      version: 1,
      defaults: {},
      override: {},
      slots: [],
      limits: { title: 50, body: 120, lead: 60 },
    }),
  );
  (notificationEngineService.getStats as jest.Mock).mockResolvedValue(
    ok({
      from: 'a',
      to: 'b',
      total: { counts: { sent: 0, skipped: {}, failed: {}, unknown: {} }, rates: {} },
      rows: [],
    }),
  );
});

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const page = () => (
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale='en' messages={en} timeZone='Africa/Tunis'>
        <AdminNotificationsPage />
      </NextIntlClientProvider>
    </QueryClientProvider>
  );
  const { rerender } = render(page());
  return { rerender: () => rerender(page()) };
}

const navLink = (name: string) =>
  within(screen.getByRole('navigation')).getByRole('link', { name });

/**
 * Lets a started dynamic import resolve, inside `act`. A tab's first render
 * suspends on its chunk; inside `act` React commits the resolved chunk at
 * once. Left to a `findBy` wait (which runs outside `act`), React 19 holds that
 * Suspense retry back up to 300 ms (FALLBACK_THROTTLE_MS) on a real timer, and
 * two such holds plus the queries ran past `findBy`'s one second under
 * full-suite load.
 */
const flush = () => act(() => new Promise<void>(resolve => setTimeout(resolve, 0)));

// First in the file: the module registry keeps a loaded tab for the tests after it.
it('loads a tab’s code only once the pointer or focus reaches its link', async () => {
  tab = 'overview';
  renderPage();
  await flush();
  expect(mockRulesLoads).toBe(0);
  expect(mockPerformanceLoads).toBe(0);

  fireEvent.pointerOver(navLink(en.adminNotifications.tabs.rules));
  await flush();
  expect(mockRulesLoads).toBe(1);
  expect(mockPerformanceLoads).toBe(0);

  fireEvent.focus(navLink(en.adminNotifications.tabs.performance));
  await flush();
  expect(mockPerformanceLoads).toBe(1);
});

it('lists Rules and Performance in the tab nav, each linking to its tab', () => {
  tab = 'overview';
  renderPage();
  expect(navLink(en.adminNotifications.tabs.rules)).toHaveAttribute(
    'href',
    '/admin/notifications?tab=rules',
  );
  expect(navLink(en.adminNotifications.tabs.performance)).toHaveAttribute(
    'href',
    '/admin/notifications?tab=performance',
  );
});

it('keeps an unsaved Rules change after a visit to Performance', async () => {
  const label = en.adminNotifications.engine.rules.fields.maxWaves.label;

  tab = 'rules';
  const { rerender } = renderPage();
  await flush(); // the Rules chunk; `findBy` then waits on the settings query alone
  fireEvent.change(await screen.findByLabelText(label), { target: { value: '2' } });

  tab = 'performance';
  rerender();
  await flush(); // the Performance chunk
  expect(
    await screen.findByText(en.adminNotifications.engine.performance.empty.title),
  ).toBeVisible();
  expect(screen.getByLabelText(label)).not.toBeVisible();

  tab = 'rules';
  rerender();
  expect(screen.getByLabelText(label)).toBeVisible();
  expect(screen.getByLabelText(label)).toHaveValue(2);
});
