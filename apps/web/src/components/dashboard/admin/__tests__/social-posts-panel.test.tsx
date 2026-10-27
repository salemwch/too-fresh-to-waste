import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';
import { toast } from 'sonner';
import { SocialPostRefusalReason } from '@foodwaste/shared';

import { apiClient } from '@/lib/api-client';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { SocialPostsPanel } from '../social-posts-panel';

import type { SocialPostQueue, SocialPostQueueItem } from '@/types/admin';

/**
 * The social post moderation panel, driven from the HTTP seam: only the API
 * client is mocked, so the request goes through the real service and hook,
 * and the answers are typed as the generated `SocialPostQueueDto` /
 * `SocialPostClaimViewDto`. A field the backend renames fails type-check here;
 * a hook that unwraps the wrong level renders no rows and fails the run.
 */

jest.mock('@/lib/api-client', () => ({
  apiClient: { get: jest.fn(), post: jest.fn() },
}));

jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn(), dismiss: jest.fn() },
}));

const mockGet = apiClient.get as jest.MockedFunction<typeof apiClient.get>;
const mockPost = apiClient.post as jest.MockedFunction<typeof apiClient.post>;

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;
const t = en.adminSocialPosts;

const POINTS = { video: 30, photo: 15, review: 10 };

const item = (over: Partial<SocialPostQueueItem> = {}): SocialPostQueueItem => ({
  id: '66a1b2c3d4e5f6789012ab01',
  kind: 'video',
  url: 'https://www.tiktok.com/@amira.t/video/7431234567890',
  status: 'pending',
  approvedKind: null,
  pointsAwarded: null,
  refusalReason: null,
  createdAt: '2026-10-25T09:00:00.000Z',
  decidedAt: null,
  userId: '66a1b2c3d4e5f6789012cd01',
  customerName: 'Amira T.',
  orderId: '66a1b2c3d4e5f6789012ef01',
  orderNumber: 'ORD-1042',
  establishmentName: 'Boulangerie Ennasr',
  receivedAt: '2026-10-25T08:00:00.000Z',
  platform: 'tiktok',
  ...over,
});

/** The envelope `GET /social-posts/moderation` answers with. */
const page = (
  items: SocialPostQueueItem[],
  total = items.length,
  at: { page: number; totalPages: number } = { page: 1, totalPages: 1 },
) => ({
  data: {
    status: 200,
    message: 'Social posts retrieved',
    data: { items, points: POINTS } satisfies SocialPostQueue,
    meta: {
      page: at.page,
      limit: 20,
      total,
      totalPages: at.totalPages,
      hasNext: at.page < at.totalPages,
      hasPrev: at.page > 1,
    },
    timestamp: '2026-10-26T10:00:00.000Z',
  },
});

const decided = (over: Partial<SocialPostQueueItem>) => ({
  data: { status: 200, message: 'ok', data: item(over), timestamp: '2026-10-26T10:00:00.000Z' },
});

/** What axios rejects with for a 409 carrying the API's own message. */
const conflict = (message: string) =>
  Object.assign(new Error('Request failed with status code 409'), {
    response: { status: 409, data: { status: 409, code: 'SOCIAL_POST_ALREADY_DECIDED', message } },
  });

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
});
afterEach(() => {
  // A missing message renders a key path and reports here; none may.
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderPanel(locale: Locale = 'en') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale={locale}
        messages={MESSAGES[locale]}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        <SocialPostsPanel />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

const queueCalls = () =>
  mockGet.mock.calls.filter(([url]) => url === '/social-posts/moderation').map(([, opts]) => opts);

describe('SocialPostsPanel', () => {
  it('shows skeleton rows while the queue loads, and no empty or error state', () => {
    mockGet.mockReturnValue(new Promise(() => undefined));

    const { container } = renderPanel();

    expect(container.querySelectorAll('.animate-pulse').length).toBeGreaterThan(0);
    expect(screen.queryByText(t.empty.pendingTitle)).toBeNull();
    expect(screen.queryByText(t.error.title)).toBeNull();
  });

  it('asks for the first page of the waiting links', async () => {
    mockGet.mockResolvedValue(page([]));

    renderPanel();

    await screen.findByText(t.empty.pendingTitle);
    expect(queueCalls()).toEqual([{ params: { status: 'pending', page: 1, limit: 20 } }]);
  });

  it('counts the whole list on the active tab, not the rows on this page', async () => {
    mockGet.mockResolvedValue(page([item()], 27));

    renderPanel();

    const tab = await screen.findByRole('button', { name: `${t.tabs.pending} 27` });
    expect(tab).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows the error state, and retrying loads the queue', async () => {
    mockGet.mockRejectedValueOnce(new Error('Network Error')).mockResolvedValue(page([item()]));

    renderPanel();

    fireEvent.click(await screen.findByRole('button', { name: t.error.retry }));
    expect(await screen.findByText('Amira T.')).toBeInTheDocument();
    expect(screen.queryByText(t.error.title)).toBeNull();
  });

  it('shows the empty state for a queue with nothing waiting', async () => {
    mockGet.mockResolvedValue(page([]));

    renderPanel();

    expect(await screen.findByText(t.empty.pendingTitle)).toBeInTheDocument();
    expect(screen.getByText(t.empty.pendingBody)).toBeInTheDocument();
  });

  it('lists who sent which post for which bag, with the post opening in a new tab', async () => {
    mockGet.mockResolvedValue(page([item()]));

    renderPanel();

    const link = await screen.findByRole('link', { name: 'Open on TikTok' });
    expect(link).toHaveAttribute('href', 'https://www.tiktok.com/@amira.t/video/7431234567890');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByText(t.kind.video)).toBeInTheDocument();
    expect(screen.getByText('Amira T.')).toBeInTheDocument();
    expect(screen.getByText('Boulangerie Ennasr')).toBeInTheDocument();
    expect(screen.getByText(/Order ORD-1042/)).toBeInTheDocument();
  });

  it('never renders a link that is not https as a link', async () => {
    mockGet.mockResolvedValue(page([item({ url: 'javascript:alert(1)' })]));

    renderPanel();

    expect(await screen.findByText(t.unsafeLink)).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('approves as the kind the customer sent by default, and says the points', async () => {
    mockGet.mockResolvedValue(page([item()]));
    mockPost.mockResolvedValue(
      decided({ status: 'approved', approvedKind: 'video', pointsAwarded: 30 }),
    );

    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: t.approve }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('radio', { name: /Video · \+30 points/ })).toBeChecked();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve · +30 points' }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Approved. 30 points added.'));
    expect(mockPost).toHaveBeenCalledWith(
      '/social-posts/moderation/66a1b2c3d4e5f6789012ab01/approve',
      {
        kind: 'video',
      },
    );
    // The queue is read again, so the approved row leaves the waiting list.
    await waitFor(() => expect(queueCalls().length).toBe(2));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('approves a video as a photo for the photo points', async () => {
    mockGet.mockResolvedValue(page([item()]));
    mockPost.mockResolvedValue(
      decided({ status: 'approved', approvedKind: 'photo', pointsAwarded: 15 }),
    );

    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: t.approve }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: /Photo · \+15 points/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve · +15 points' }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Approved. 15 points added.'));
    expect(mockPost).toHaveBeenCalledWith(expect.stringMatching(/\/approve$/), { kind: 'photo' });
  });

  it('offers a photo claim only as a photo: a photo is never paid as a video', async () => {
    mockGet.mockResolvedValue(page([item({ kind: 'photo' })]));

    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: t.approve }));
    const dialog = await screen.findByRole('dialog');

    expect(
      within(dialog)
        .getAllByRole('radio')
        .map(r => r.getAttribute('value')),
    ).toEqual(['photo']);
    expect(within(dialog).getByRole('radio', { name: /Photo · \+15 points/ })).toBeChecked();
    expect(within(dialog).queryByRole('radio', { name: /Video/ })).toBeNull();
  });

  it('offers a video claim as a video or a photo', async () => {
    mockGet.mockResolvedValue(page([item({ kind: 'video' })]));

    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: t.approve }));
    const dialog = await screen.findByRole('dialog');

    expect(
      within(dialog)
        .getAllByRole('radio')
        .map(r => r.getAttribute('value')),
    ).toEqual(['video', 'photo']);
  });

  it('refuses only once a reason is chosen, and sends that reason', async () => {
    mockGet.mockResolvedValue(page([item()]));
    mockPost.mockResolvedValue(decided({ status: 'refused', refusalReason: 'shop_not_tagged' }));

    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: t.refuse }));
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: t.refuseDialog.confirm });

    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(mockPost).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('radio', { name: t.reason.shop_not_tagged }));
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t.toast.refused));
    expect(mockPost).toHaveBeenCalledWith(
      '/social-posts/moderation/66a1b2c3d4e5f6789012ab01/refuse',
      {
        reason: 'shop_not_tagged',
      },
    );
  });

  it.each<Locale>(['en', 'fr', 'ar'])(
    'offers every refusal reason the customer can be told, in %s',
    async locale => {
      mockGet.mockResolvedValue(page([item()]));

      renderPanel(locale);
      fireEvent.click(
        await screen.findByRole('button', { name: MESSAGES[locale].adminSocialPosts.refuse }),
      );
      const dialog = await screen.findByRole('dialog');

      // Every reason the server accepts, each with its label (a missing one fails afterEach).
      const values = within(dialog)
        .getAllByRole('radio')
        .map(r => r.getAttribute('value'));
      expect(values).toEqual(Object.values(SocialPostRefusalReason));
      expect(values).toEqual(Object.keys(MESSAGES[locale].adminSocialPosts.reason));
      expect(
        within(dialog).getByRole('radio', {
          name: MESSAGES[locale].adminSocialPosts.reason.order_cancelled,
        }),
      ).toBeInTheDocument();
    },
  );

  it("shows the API's own message when another moderator decided first, and reloads the queue", async () => {
    mockGet.mockResolvedValue(page([item()]));
    mockPost.mockRejectedValue(conflict('This post was already checked.'));

    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: t.approve }));
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Approve · +30 points',
      }),
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'This post was already checked.',
        expect.objectContaining({
          id: expect.stringContaining('admin-social-post-decision-error'),
        }),
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    await waitFor(() => expect(queueCalls().length).toBe(2));
  });

  it('falls back to its own message when the request got no answer', async () => {
    mockGet.mockResolvedValue(page([item()]));
    mockPost.mockRejectedValue(new Error('Network Error'));

    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: t.refuse }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: t.reason.not_public }));
    fireEvent.click(within(dialog).getByRole('button', { name: t.refuseDialog.confirm }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(t.toast.failed, expect.anything()),
    );
  });

  it('shows decided links with their decision and no actions, from page 1 of that list', async () => {
    mockGet.mockImplementation(async (_url, opts) => {
      const status = (opts as { params: { status: string } }).params.status;
      const r =
        status === 'approved'
          ? page([
              item({
                status: 'approved',
                approvedKind: 'photo',
                pointsAwarded: 15,
                decidedAt: '2026-10-25T12:00:00.000Z',
              }),
            ])
          : status === 'refused'
            ? page([item({ status: 'refused', refusalReason: 'not_this_bag' })])
            : page([item()]);
      return r;
    });

    renderPanel();
    await screen.findByText('Amira T.');

    fireEvent.click(screen.getByRole('button', { name: t.tabs.approved }));
    expect(await screen.findByText('Photo · +15 points')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: t.approve })).toBeNull();
    expect(screen.queryByRole('button', { name: t.refuse })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: t.tabs.refused }));
    expect(await screen.findByText(t.reason.not_this_bag)).toBeInTheDocument();

    expect(queueCalls().map(o => (o as { params: unknown }).params)).toEqual([
      { status: 'pending', page: 1, limit: 20 },
      { status: 'approved', page: 1, limit: 20 },
      { status: 'refused', page: 1, limit: 20 },
    ]);
  });

  it("never shows another list's rows under the waiting tab while it loads", async () => {
    // The waiting list never answers; the approved list does.
    mockGet.mockImplementation((_url, opts) => {
      const status = (opts as { params: { status: string } }).params.status;
      return status === 'approved'
        ? Promise.resolve(
            page([item({ status: 'approved', approvedKind: 'video', pointsAwarded: 30 })]),
          )
        : new Promise(() => undefined);
    });

    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: t.tabs.approved }));
    await screen.findByText('Amira T.');

    fireEvent.click(screen.getByRole('button', { name: t.tabs.pending }));

    expect(screen.queryByText('Amira T.')).toBeNull();
    expect(screen.queryByRole('button', { name: t.approve })).toBeNull();
  });

  it('reads the second page of the waiting links', async () => {
    mockGet.mockImplementation(async (_url, opts) => {
      const at = (opts as { params: { page: number } }).params.page;
      const r =
        at === 2
          ? page([item({ id: '66a1b2c3d4e5f6789012ab02', customerName: 'Sami B.' })], 21, {
              page: 2,
              totalPages: 2,
            })
          : page([item()], 21, { page: 1, totalPages: 2 });
      return r;
    });

    renderPanel();
    await screen.findByText('Amira T.');
    fireEvent.click(screen.getByRole('button', { name: en.common.table.nextPage }));

    expect(await screen.findByText('Sami B.')).toBeInTheDocument();
    expect(queueCalls().map(o => (o as { params: unknown }).params)).toEqual([
      { status: 'pending', page: 1, limit: 20 },
      { status: 'pending', page: 2, limit: 20 },
    ]);
  });

  it('goes back to the last page when deciding empties the page it was on', async () => {
    let lastOneLeft = true;
    mockGet.mockImplementation(async (_url, opts) => {
      const at = (opts as { params: { page: number } }).params.page;
      if (!lastOneLeft) {
        // Approved: 20 links left, one page.
        const r =
          at === 1
            ? page([item()], 20, { page: 1, totalPages: 1 })
            : page([], 20, { page: at, totalPages: 1 });
        return r;
      }
      const r =
        at === 2
          ? page([item({ id: '66a1b2c3d4e5f6789012ab02', customerName: 'Sami B.' })], 21, {
              page: 2,
              totalPages: 2,
            })
          : page([item()], 21, { page: 1, totalPages: 2 });
      return r;
    });
    mockPost.mockImplementation(async () => {
      lastOneLeft = false;
      return decided({ status: 'approved', approvedKind: 'video', pointsAwarded: 30 });
    });

    renderPanel();
    await screen.findByText('Amira T.');
    fireEvent.click(screen.getByRole('button', { name: en.common.table.nextPage }));
    await screen.findByText('Sami B.');
    fireEvent.click(screen.getByRole('button', { name: t.approve }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve · +30 points' }));

    expect(await screen.findByText('Amira T.')).toBeInTheDocument();
    expect(screen.queryByText(t.empty.pendingTitle)).toBeNull();
    expect(queueCalls().at(-1)).toEqual({ params: { status: 'pending', page: 1, limit: 20 } });
  });

  it.each<[Locale, string]>([
    ['fr', 'Ouvrir sur TikTok'],
    ['ar', 'افتح على TikTok'],
  ])('renders every label in %s', async (locale, open) => {
    mockGet.mockResolvedValue(page([item()]));

    renderPanel(locale);

    expect(await screen.findByRole('link', { name: open })).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: MESSAGES[locale].adminSocialPosts.approve }),
    );
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });
});
