import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createTranslator, NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { useAuthStore } from '@/lib/auth';
import type { InboxNotification } from '@/services/notifications.service';
import { UserRole } from '@foodwaste/shared';

import { NotificationsBell } from '../notifications-bell';
import { ORDERS_HREF, TODAY_BAGS_HREF, notificationHref } from '../notification-target';

/**
 * The bell in the dashboard header: the unread count on it, and the newest
 * notifications in place under it (owner: no new page). Tapping one marks it
 * read and goes where it points (an order, today's bags); "Mark all as read"
 * clears the count. It was a button that did nothing, with a dot fed only by
 * orders arriving while the page was open.
 */

jest.mock('@/services/notifications.service', () => ({
  notificationsService: {
    latest: jest.fn(),
    unreadCount: jest.fn(),
    markRead: jest.fn(),
    markAllRead: jest.fn(),
  },
}));
const mockPush = jest.fn();
jest.mock('@/i18n/routing', () => ({
  useRouter: () => ({ push: mockPush }),
}));

type Mocks = Record<'latest' | 'unreadCount' | 'markRead' | 'markAllRead', jest.Mock>;
const service = (
  jest.requireMock('@/services/notifications.service') as { notificationsService: Mocks }
).notificationsService;

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;
const envelope = <T,>(data: T) => ({ data: { status: 200, message: 'ok', data } });

function notification(overrides: Partial<InboxNotification>): InboxNotification {
  return {
    id: 'n-1',
    type: 'push',
    channel: 'order_updates',
    trigger: 'order_confirmed',
    title: 'Title',
    body: 'Body',
    status: 'sent',
    priority: 'medium',
    isRead: false,
    createdAt: '2026-12-04T09:00:00.000Z',
    updatedAt: '2026-12-04T09:00:00.000Z',
    ...overrides,
  };
}

const ORDER = notification({
  id: 'n-order',
  title: 'Commande confirmee',
  body: 'Commande #1042 a retirer avant 14:00.',
  data: { orderId: '507f1f77bcf86cd799439011' },
});
const BAGS = notification({
  id: 'n-bags',
  trigger: 'daily_bag_publish_prompt',
  channel: 'admin',
  title: 'Vos paniers du jour',
  body: 'Publier les 5 paniers de 18:00 ?',
});
const NEWS = notification({
  id: 'n-news',
  trigger: 'admin_broadcast',
  channel: 'admin',
  title: 'Nouveautes',
  body: 'La page de votre commerce a change.',
  isRead: true,
});
const LIST = [ORDER, BAGS, NEWS];

const list = (items: InboxNotification[]) =>
  envelope({
    notifications: items,
    total: items.length,
    count: items.length,
    offset: 0,
    limit: 10,
    hasMore: false,
  });

let intlErrors: IntlError[] = [];

/** What the server holds: the read marks change it, as the API does. */
let stored: InboxNotification[] = [];
const serve = (items: InboxNotification[]) => {
  stored = items.map(item => ({ ...item }));
};
const readWhere = (which: (item: InboxNotification) => boolean) => {
  stored = stored.map(item => (which(item) ? { ...item, isRead: true } : item));
  return envelope({ success: true });
};

beforeEach(() => {
  intlErrors = [];
  useAuthStore.setState({ user: { role: UserRole.MERCHANT } } as never);
  for (const fn of Object.values(service)) fn.mockReset();
  mockPush.mockReset();
  serve(LIST);
  service.unreadCount.mockImplementation(async () =>
    envelope({ count: stored.filter(item => !item.isRead).length }),
  );
  service.latest.mockImplementation(async () => list(stored));
  service.markRead.mockImplementation(async (id: string) => readWhere(item => item.id === id));
  service.markAllRead.mockImplementation(async () => readWhere(() => true));
});
afterEach(() => {
  useAuthStore.setState({ user: null } as never);
  expect(intlErrors).toEqual([]);
});

function renderBell(locale: Locale = 'en') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      <QueryClientProvider client={client}>
        <NotificationsBell />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
  return createTranslator({
    locale,
    messages: MESSAGES[locale],
    namespace: 'dashboard.notificationsBell',
  });
}

async function openBell(t: ReturnType<typeof renderBell>, count = 2) {
  const bell = await screen.findByRole('button', { name: t('buttonLabelUnread', { count }) });
  fireEvent.click(bell);
  return bell;
}

const panel = () => screen.getByRole('region', { name: /./u });

describe.each(['en', 'fr', 'ar'] as const)('the notifications bell in %s', locale => {
  it('says how many are unread, on the button and its badge', async () => {
    const t = renderBell(locale);

    const bell = await screen.findByRole('button', { name: t('buttonLabelUnread', { count: 2 }) });
    expect(within(bell).getByText('2')).toBeInTheDocument();
    expect(bell).toHaveAttribute('aria-expanded', 'false');
  });

  it('lists the newest ten, the unread ones marked', async () => {
    const t = renderBell(locale);
    const bell = await openBell(t);

    expect(bell).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByText(ORDER.title)).toBeInTheDocument();
    expect(screen.getByText(ORDER.body)).toBeInTheDocument();
    expect(screen.getByText(NEWS.title)).toBeInTheDocument();
    expect(service.latest).toHaveBeenCalledWith(10);
    expect(screen.getAllByText(t('unread'))).toHaveLength(2);
  });

  it('shows an empty list in the language', async () => {
    serve([]);
    const t = renderBell(locale);

    fireEvent.click(await screen.findByRole('button', { name: t('title') }));

    expect(await screen.findByText(t('emptyTitle'))).toBeInTheDocument();
    expect(screen.getByText(t('emptyHint'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: t('markAllRead') })).toBeNull();
  });

  it('says the list did not load, and loads it again on Retry', async () => {
    service.latest.mockRejectedValueOnce(new Error('offline'));
    const t = renderBell(locale);
    await openBell(t);

    expect(await screen.findByRole('alert')).toHaveTextContent(t('loadFailed'));
    fireEvent.click(screen.getByRole('button', { name: MESSAGES[locale].common.retry }));

    expect(await screen.findByText(ORDER.title)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('tapping a notification', () => {
  it('an order marks it read, closes the list and opens the orders', async () => {
    // The server holds its answer back: the count must drop before it comes.
    let answer: () => void = () => undefined;
    service.markRead.mockImplementation(
      (id: string) =>
        new Promise(resolve => {
          answer = () => resolve(readWhere(item => item.id === id));
        }),
    );
    const t = renderBell();
    const bell = await openBell(t);

    fireEvent.click(await screen.findByRole('button', { name: new RegExp(ORDER.title, 'u') }));

    expect(mockPush).toHaveBeenCalledWith(`${ORDERS_HREF}/507f1f77bcf86cd799439011`);
    expect(bell).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() => expect(service.markRead).toHaveBeenCalledWith(ORDER.id));
    expect(await screen.findByRole('button', { name: t('buttonLabelUnread', { count: 1 }) })).toBe(
      bell,
    );
    await act(async () => answer());
  });

  it("a daily bag alert opens today's bags", async () => {
    const t = renderBell();
    await openBell(t);

    fireEvent.click(await screen.findByRole('button', { name: new RegExp(BAGS.title, 'u') }));

    expect(mockPush).toHaveBeenCalledWith(TODAY_BAGS_HREF);
    await waitFor(() => expect(service.markRead).toHaveBeenCalledWith(BAGS.id));
  });

  it('one that points nowhere is marked read and stays in the open list', async () => {
    const unreadNews = { ...NEWS, isRead: false };
    serve([unreadNews]);
    const t = renderBell();
    const bell = await openBell(t, 1);

    const item = await screen.findByRole('button', { name: new RegExp(NEWS.title, 'u') });
    expect(within(item).getByText(t('unread'))).toBeInTheDocument();
    fireEvent.click(item);

    await waitFor(() => expect(within(item).queryByText(t('unread'))).toBeNull());
    expect(service.markRead).toHaveBeenCalledWith(NEWS.id);
    expect(mockPush).not.toHaveBeenCalled();
    expect(bell).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: t('title') })).toBe(bell);
  });

  it('a read mark the server refuses puts the notification back as unread', async () => {
    let refuse: () => void = () => undefined;
    service.markRead.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          refuse = () => reject(new Error('offline'));
        }),
    );
    serve([ORDER, BAGS, { ...NEWS, isRead: false }]);
    const t = renderBell();
    const bell = await openBell(t, 3);

    fireEvent.click(await screen.findByRole('button', { name: new RegExp(NEWS.title, 'u') }));
    // Shown read at once...
    expect(await screen.findByRole('button', { name: t('buttonLabelUnread', { count: 2 }) })).toBe(
      bell,
    );
    expect(screen.getAllByText(t('unread'))).toHaveLength(2);
    // ...and put back by the refusal itself, not by the next read (held back here).
    service.unreadCount.mockImplementation(() => new Promise(() => undefined));
    service.latest.mockImplementation(() => new Promise(() => undefined));
    await act(async () => refuse());

    expect(await screen.findByRole('button', { name: t('buttonLabelUnread', { count: 3 }) })).toBe(
      bell,
    );
    expect(service.markRead).toHaveBeenCalledWith(NEWS.id);
    expect(screen.getAllByText(t('unread'))).toHaveLength(3);
  });
});

describe('the rest of the list', () => {
  it('"Mark all as read" clears the count and every unread mark', async () => {
    const t = renderBell();
    const bell = await openBell(t);
    await screen.findByText(ORDER.title);

    fireEvent.click(screen.getByRole('button', { name: t('markAllRead') }));

    await waitFor(() => expect(screen.queryAllByText(t('unread'))).toHaveLength(0));
    expect(service.markAllRead).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: t('title') })).toBe(bell);
    expect(within(bell).queryByText(/\d/u)).toBeNull();
  });

  it('shows nothing for a short wait, then a skeleton, never a spinner', async () => {
    jest.useFakeTimers();
    try {
      let answer: (value: unknown) => void = () => undefined;
      service.latest.mockReturnValue(
        new Promise(resolve => {
          answer = resolve;
        }),
      );
      const t = renderBell();
      await openBell(t);

      const skeleton = screen.getByTestId('notifications-skeleton');
      expect(skeleton).toHaveAttribute('aria-hidden', 'true');
      expect(skeleton).toHaveClass('opacity-0');
      act(() => jest.advanceTimersByTime(300));
      expect(skeleton).toHaveAttribute('aria-hidden', 'false');
      expect(skeleton).not.toHaveClass('opacity-0');
      expect(panel()).toHaveAttribute('aria-busy', 'true');

      await act(async () => {
        answer(list(LIST));
        await jest.advanceTimersByTimeAsync(10);
      });
      expect(screen.getByText(ORDER.title)).toBeInTheDocument();
      expect(screen.queryByTestId('notifications-skeleton')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('Escape closes the list and gives the focus back to the bell', async () => {
    const t = renderBell();
    const bell = await openBell(t);
    await screen.findByText(ORDER.title);

    fireEvent.keyDown(panel(), { key: 'Escape' });

    expect(bell).toHaveAttribute('aria-expanded', 'false');
    expect(bell).toHaveFocus();
  });

  it('a tap outside closes it', async () => {
    const t = renderBell();
    const bell = await openBell(t);
    await screen.findByText(ORDER.title);

    fireEvent.mouseDown(document.body);

    expect(bell).toHaveAttribute('aria-expanded', 'false');
  });
});

/** The shops' roles: the merchant shell lets in these two. */
const SHOP_ROLES = [UserRole.MERCHANT, UserRole.LOCATION_MANAGER] as const;
/** The bell sits in the admin shell too; its routes are not the shop's. */
const OTHER_ROLES = [UserRole.ADMIN, UserRole.MODERATOR, undefined] as const;

describe.each(SHOP_ROLES)('notificationHref for %s', role => {
  it.each([
    ['daily_bag_publish_prompt', undefined, TODAY_BAGS_HREF],
    ['daily_bag_auto_notice', undefined, TODAY_BAGS_HREF],
    [
      'order_confirmed',
      { orderId: '507f1f77bcf86cd799439011' },
      `${ORDERS_HREF}/507f1f77bcf86cd799439011`,
    ],
    [
      'order_cancelled',
      { orderId: '507f1f77bcf86cd799439011' },
      `${ORDERS_HREF}/507f1f77bcf86cd799439011`,
    ],
    [
      'merchant_new_order',
      { orderId: '507f1f77bcf86cd799439011' },
      `${ORDERS_HREF}/507f1f77bcf86cd799439011`,
    ],
    ['order_confirmed', { orderId: '' }, null],
    ['order_confirmed', { orderId: '../admin' }, null],
    ['order_confirmed', { orderId: 42 }, null],
    ['order_confirmed', undefined, null],
    ['new_review', undefined, null],
    ['admin_broadcast', { anything: 'x' }, null],
  ] as const)('%s with %j goes to %s', (trigger, data, href) => {
    expect(notificationHref({ trigger, ...(data ? { data } : {}) }, role)).toBe(href);
  });
});

describe.each(OTHER_ROLES)('notificationHref for %s', role => {
  it.each([
    ['daily_bag_publish_prompt', undefined],
    ['daily_bag_auto_notice', undefined],
    ['order_confirmed', { orderId: '507f1f77bcf86cd799439011' }],
  ] as const)('%s with %j goes nowhere: the shop pages are not theirs', (trigger, data) => {
    expect(notificationHref({ trigger, ...(data ? { data } : {}) }, role)).toBeNull();
  });
});

/**
 * Nothing is sent to an administrator's or a moderator's inbox yet, so a bell
 * in the admin shell would be a control that does nothing (owner: no feature
 * that does not work). It shows only for the roles an inbox exists for, and
 * reads nothing for the others.
 */
describe('who has a bell', () => {
  it.each([UserRole.ADMIN, UserRole.MODERATOR, undefined])(
    'no bell for %s, and nothing is read',
    async role => {
      useAuthStore.setState({ user: role === undefined ? null : { role } } as never);
      const { container } = render(
        <NextIntlClientProvider locale='en' messages={en} timeZone='Africa/Tunis'>
          <QueryClientProvider client={new QueryClient()}>
            <NotificationsBell />
          </QueryClientProvider>
        </NextIntlClientProvider>,
      );

      expect(container).toBeEmptyDOMElement();
      expect(screen.queryByRole('button')).toBeNull();
      expect(service.unreadCount).not.toHaveBeenCalled();
    },
  );

  it.each(SHOP_ROLES)('%s has the bell, with its unread count', async role => {
    useAuthStore.setState({ user: { role } } as never);
    const t = renderBell();

    expect(
      await screen.findByRole('button', { name: t('buttonLabelUnread', { count: 2 }) }),
    ).toBeInTheDocument();
    expect(service.unreadCount).toHaveBeenCalled();
  });
});
