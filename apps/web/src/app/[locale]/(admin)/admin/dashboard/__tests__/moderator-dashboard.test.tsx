import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import { adminNavGroups, isNavPathAllowedForRole } from '@/config/navigation.config';
import { apiClient } from '@/lib/api-client';
import { useAuthStore } from '@/lib/auth';
import { MISSING_VALUE } from '@/lib/format';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { UserRole } from '@foodwaste/shared';

import AdminDashboardPage from '../page';

/**
 * A moderator's dashboard: the five queues their role works, read through the
 * real hooks with only the API client mocked. Every request it makes must be
 * one the API opens to a moderator; the admin overview asked for analytics,
 * orders and establishments, which answer a moderator 403, so half the page
 * said "Couldn't load" forever.
 *
 * The list routes answer with the envelope's `meta.total`, as
 * `ReviewsService.findAll` and `SocialPostsService.moderationQueue` do; the
 * dashboard asks for one row and reads only the total.
 */

jest.mock('@/lib/api-client', () => ({
  apiClient: { get: jest.fn(), post: jest.fn(), patch: jest.fn() },
}));

const mockGet = apiClient.get as jest.MockedFunction<typeof apiClient.get>;
const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;
const q = en.adminDashboard.queue;

const meta = (total: number) => ({
  page: 1,
  limit: 1,
  total,
  totalPages: total,
  hasNextPage: total > 1,
  hasPrevPage: false,
});

const envelope = (data: unknown, total?: number) => ({
  data: {
    status: 200,
    message: 'ok',
    data,
    ...(total === undefined ? {} : { meta: meta(total) }),
    timestamp: '2026-12-02T10:00:00.000Z',
  },
});

const MODERATION = {
  total: 6,
  pending: 4,
  inReview: 1,
  resolved: 1,
  byPriority: {},
  byType: {},
  assignedToMe: 0,
};
const TICKETS = { byCategory: {}, byPriority: {}, byStatus: {}, open: 2, resolved: 0, total: 2 };
const POINTS = { video: 30, photo: 15, review: 10 };

/** The five routes a moderator may read, as the backend answers them. */
const MODERATOR_ROUTES = {
  '/moderation/reports/dashboard/stats': () => envelope(MODERATION),
  '/reviews/moderation/pending': () => envelope([], 7),
  '/reviews/moderation/flagged': () => envelope([], 3),
  '/social-posts/moderation': () => envelope({ items: [], points: POINTS }, 5),
  '/admin/support-tickets/stats': () => envelope(TICKETS),
} as const;
type Route = keyof typeof MODERATOR_ROUTES;

/** Serves the moderator routes, with `overrides` answering instead; anything else fails. */
function serve(overrides: Partial<Record<Route, () => unknown>> = {}) {
  mockGet.mockImplementation(async url => {
    const answer = { ...MODERATOR_ROUTES, ...overrides }[String(url) as Route];
    if (!answer) {
      throw new Error(`a moderator was sent to ${String(url)}`);
    }
    const r = answer();
    return r as never;
  });
}

const fail = () => {
  throw new Error('503');
};

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
  useAuthStore.setState({ user: { role: 'moderator' } as never });
});
afterEach(() => {
  // A missing message renders a key path and reports here; none may.
  expect(intlErrors.map(e => e.message)).toEqual([]);
  act(() => useAuthStore.setState({ user: null }));
});

function renderPage(locale: Locale = 'en') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale={locale}
        messages={MESSAGES[locale]}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        <AdminDashboardPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  return client;
}

/** The tile linking to `path` (locale-prefixed), once it shows `value`. */
function tile(path: string, value: string, locale: Locale = 'en'): Promise<HTMLElement> {
  return waitFor(() => {
    const found = screen
      .getAllByRole('link')
      .find(a => a.getAttribute('href') === `/${locale}${path}`);
    if (!found) {
      throw new Error(`no tile links to /${locale}${path}`);
    }
    within(found).getByText(value);
    return found;
  });
}

describe("A moderator's dashboard", () => {
  it('shows each queue the moderator works, with its count, opening that queue', async () => {
    serve();
    renderPage();

    for (const [path, count, label, hint] of [
      ['/admin/moderation', '4', q.reports, q.reportsHint],
      ['/admin/reviews', '7', q.reviews, q.reviewsHint],
      ['/admin/reviews?tab=flagged', '3', q.flaggedReviews, q.flaggedReviewsHint],
      ['/admin/moderation?view=socialPosts', '5', q.socialPosts, q.socialPostsHint],
      ['/admin/support-tickets', '2', q.tickets, q.ticketsHint],
    ] as const) {
      const found = await tile(path, count);
      expect(within(found).getByText(label)).toBeInTheDocument();
      expect(within(found).getByText(hint)).toBeInTheDocument();
    }
    expect(screen.getByText(en.adminDashboard.moderatorSubtitle)).toBeInTheDocument();
  });

  it('links each tile to a page the sidebar gives a moderator', async () => {
    serve();
    renderPage();
    await tile('/admin/support-tickets', '2');

    const navHrefs = adminNavGroups.flatMap(group => group.items.map(item => item.href));
    const paths = screen
      .getAllByRole('link')
      .map(a => new URL(a.getAttribute('href') ?? '', 'https://x').pathname.replace(/^\/en/, ''));
    expect(paths).toHaveLength(5);
    for (const path of paths) {
      // Listed, so the check below is not passing on a path the nav does not know.
      expect(navHrefs).toContain(path);
      expect(isNavPathAllowedForRole(adminNavGroups, path, UserRole.MODERATOR)).toBe(true);
    }
  });

  it('asks only for the routes a moderator may read, one row from each list', async () => {
    serve();
    renderPage();
    await tile('/admin/support-tickets', '2');

    const urls = mockGet.mock.calls.map(([url]) => String(url));
    expect([...new Set(urls)].sort()).toEqual(Object.keys(MODERATOR_ROUTES).sort());
    // The admin overview's figures are never requested.
    expect(screen.queryByText(en.adminDashboard.metrics.orders)).toBeNull();
    expect(screen.queryByRole('region', { name: en.adminDashboard.impact.title })).toBeNull();
    // The lists are counted, not read: one row each.
    for (const [url, config] of mockGet.mock.calls) {
      if (url !== '/moderation/reports/dashboard/stats' && url !== '/admin/support-tickets/stats') {
        expect(config?.params).toEqual(expect.objectContaining({ page: 1, limit: 1 }));
      }
    }
    expect(mockGet).toHaveBeenCalledWith('/social-posts/moderation', {
      params: { status: 'pending', page: 1, limit: 1 },
    });
  });

  it.each([
    [1, 'en', '1 assigned to you'],
    [3, 'en', '3 assigned to you'],
    [3, 'fr', '3 vous sont attribués'],
    [3, 'ar', '3 بلاغات مسندة إليك'],
  ] as const)(
    'says how many reports are assigned to them (%i, %s)',
    async (assignedToMe, locale, text) => {
      serve({
        '/moderation/reports/dashboard/stats': () => envelope({ ...MODERATION, assignedToMe }),
      });
      renderPage(locale);

      const found = await tile('/admin/moderation', '4', locale);
      expect(within(found).getByText(text)).toBeInTheDocument();
    },
  );

  it('says a queue is empty when it is, never a skeleton', async () => {
    serve({
      '/reviews/moderation/flagged': () => envelope([], 0),
      '/social-posts/moderation': () => envelope({ items: [], points: POINTS }, 0),
    });
    renderPage();

    for (const path of ['/admin/reviews?tab=flagged', '/admin/moderation?view=socialPosts']) {
      const found = await tile(path, '0');
      expect(within(found).getByText(q.nothing)).toBeInTheDocument();
      expect(found.querySelector('.animate-pulse')).toBeNull();
    }
  });

  it.each([
    ['a refused request', fail],
    // A list without its total would otherwise read as an empty queue.
    ['a list without its total', () => envelope([])],
  ])('says the review queue could not load after %s', async (_, answer) => {
    serve({ '/reviews/moderation/pending': answer });
    renderPage();

    const failed = await tile('/admin/reviews', MISSING_VALUE);
    expect(within(failed).getByText(q.unavailable)).toBeInTheDocument();
    // The others still answer.
    await tile('/admin/reviews?tab=flagged', '3');
  });

  it('shows the error state when no queue loads, and retrying asks again', async () => {
    serve({
      '/moderation/reports/dashboard/stats': fail,
      '/reviews/moderation/pending': fail,
      '/reviews/moderation/flagged': fail,
      '/social-posts/moderation': fail,
      '/admin/support-tickets/stats': fail,
    });
    renderPage();

    expect(await screen.findByText(en.adminDashboard.errors.queueTitle)).toBeInTheDocument();
    serve();
    fireEvent.click(screen.getByRole('button', { name: en.adminDashboard.errors.retry }));

    await tile('/admin/reviews', '7');
    expect(screen.queryByText(en.adminDashboard.errors.queueTitle)).toBeNull();
  });

  it('keeps the last count, marked stale, when a refresh fails', async () => {
    serve();
    const client = renderPage();
    await tile('/admin/moderation?view=socialPosts', '5');

    serve({ '/social-posts/moderation': fail });
    await act(() => client.refetchQueries());

    const found = await tile('/admin/moderation?view=socialPosts', '5');
    await waitFor(() =>
      expect(within(found).getByText(en.adminDashboard.stale)).toBeInTheDocument(),
    );
    expect(screen.getAllByText(en.adminDashboard.stale)).toHaveLength(1);
  });
});
