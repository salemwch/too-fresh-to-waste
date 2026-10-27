import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import { apiClient } from '@/lib/api-client';
import en from '@/messages/en.json';

import AdminModerationPage from '../page';

/**
 * The Moderation page holds two queues: content reports, and the post links
 * customers send for points. Only the API client is mocked, so each view reads
 * through its real hooks; the social posts queue is fetched only once its view
 * is opened.
 */

jest.mock('@/lib/api-client', () => ({
  apiClient: { get: jest.fn(), post: jest.fn(), patch: jest.fn() },
}));

jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn(), dismiss: jest.fn() },
}));

const mockGet = apiClient.get as jest.MockedFunction<typeof apiClient.get>;
const t = en.dashboard.admin.moderation;

const envelope = (data: unknown) => ({
  data: { status: 200, message: 'ok', data, timestamp: '2026-10-26T10:00:00.000Z' },
});

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
  mockGet.mockImplementation(async url => {
    const r =
      url === '/social-posts/moderation'
        ? envelope({ items: [], points: { video: 30, photo: 15, review: 10 } })
        : envelope(String(url).includes('stats') ? {} : []);
    return r;
  });
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

const socialCalls = () => mockGet.mock.calls.filter(([url]) => url === '/social-posts/moderation');

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale='en'
        messages={en}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        <AdminModerationPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

describe('AdminModerationPage views', () => {
  it('opens on the reports, without reading the social posts queue', async () => {
    renderPage();

    expect(await screen.findByText(t.stats.totalReports)).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: t.views.reports })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(socialCalls()).toHaveLength(0);
  });

  it('switches to the social posts queue', async () => {
    renderPage();

    fireEvent.mouseDown(screen.getByRole('tab', { name: t.views.socialPosts }), { button: 0 });

    expect(await screen.findByText(en.adminSocialPosts.empty.pendingTitle)).toBeInTheDocument();
    expect(screen.queryByText(t.stats.totalReports)).toBeNull();
    expect(socialCalls()).toHaveLength(1);
  });
});
