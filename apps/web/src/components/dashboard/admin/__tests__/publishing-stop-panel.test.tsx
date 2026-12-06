import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createTranslator, NextIntlClientProvider, type IntlError } from 'next-intl';
import { toast } from 'sonner';

import { apiClient } from '@/lib/api-client';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { PublishingStopPanel } from '../publishing-stop-panel';

import type { AdminPublishingStop, PublishingStopLift } from '@/types/admin';

/**
 * Today's stop of an establishment's publications on its admin detail: what
 * stopped it, and the way to lift it. Driven from the HTTP seam: only the API
 * client is mocked, so the lift goes through the real service and hook, and
 * its answer is typed as the generated `PublishingStopLiftDto`.
 */

jest.mock('@/lib/api-client', () => ({
  apiClient: { delete: jest.fn() },
}));

jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn(), dismiss: jest.fn() },
}));

const mockDelete = apiClient.delete as jest.MockedFunction<typeof apiClient.delete>;
const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;
const SHOP = '66a1b2c3d4e5f6789012ab01';

const STOP: AdminPublishingStop = {
  at: '2026-12-02T17:00:00.000Z',
  cancelledOfferId: '66a1b2c3d4e5f6789012cd01',
  cancelledOfferTitle: 'Panier du soir',
  stoppedByEmail: 'ops@toofreshtowaste.com',
};

/** The envelope `DELETE /admin/establishments/:id/publishing-stop` answers with. */
const answer = (data: PublishingStopLift) => ({
  data: { status: 200, message: 'OK', data, timestamp: '2026-12-02T17:05:00.000Z' },
});

let intlErrors: IntlError[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  intlErrors = [];
});

afterEach(() => {
  // A missing message renders its key path and reports here; none may.
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderPanel(stop: AdminPublishingStop = STOP, locale: Locale = 'en') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale={locale}
        messages={MESSAGES[locale]}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        <PublishingStopPanel establishmentId={SHOP} stop={stop} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

const copyIn = (locale: Locale) =>
  createTranslator({
    locale,
    messages: MESSAGES[locale],
    namespace: 'dashboard.admin.establishments.publishingStop',
  });

describe.each(Object.keys(MESSAGES) as Locale[])('in %s', locale => {
  const t = copyIn(locale);

  it('says the establishment is stopped, for which offer, and by whom', () => {
    renderPanel(STOP, locale);

    const panel = screen.getByRole('region', { name: t('title') });
    expect(panel).toHaveTextContent(t('body'));
    expect(panel).toHaveTextContent(t('cancelledOffer', { title: 'Panier du soir' }));
    expect(panel).toHaveTextContent('ops@toofreshtowaste.com');
    expect(within(panel).getByRole('button', { name: t('lift') })).toBeInTheDocument();
  });
});

it('without the offer or the administrator, it still says what it knows', () => {
  const t = copyIn('en');
  renderPanel({ ...STOP, cancelledOfferTitle: null, stoppedByEmail: null });

  const panel = screen.getByRole('region', { name: t('title') });
  expect(panel).toHaveTextContent(t('cancelledOfferGone'));
  expect(panel).not.toHaveTextContent('@');
});

it('lifting asks first; nothing is sent until confirmed', () => {
  const t = copyIn('en');
  renderPanel();

  fireEvent.click(screen.getByRole('button', { name: t('lift') }));

  const dialog = screen.getByRole('dialog');
  expect(dialog).toHaveTextContent(t('confirmTitle'));
  fireEvent.click(within(dialog).getByRole('button', { name: /cancel/i }));
  expect(mockDelete).not.toHaveBeenCalled();
});

it('a confirmed lift goes to the API for this establishment and says it can publish', async () => {
  const t = copyIn('en');
  mockDelete.mockResolvedValue(answer({ lifted: true }));
  renderPanel();

  fireEvent.click(screen.getByRole('button', { name: t('lift') }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: t('lift') }));

  await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t('lifted')));
  expect(mockDelete).toHaveBeenCalledTimes(1);
  expect(mockDelete).toHaveBeenCalledWith(`/admin/establishments/${SHOP}/publishing-stop`);
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
});

it('when nothing stopped it any more (another admin lifted it), it says so', async () => {
  const t = copyIn('en');
  mockDelete.mockResolvedValue(answer({ lifted: false }));
  renderPanel();

  fireEvent.click(screen.getByRole('button', { name: t('lift') }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: t('lift') }));

  await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t('alreadyLifted')));
});

it('a refused lift shows the API’s reason and keeps the dialog open', async () => {
  const t = copyIn('en');
  mockDelete.mockRejectedValue({
    response: { data: { status: 404, code: 'ESTABLISHMENT_NOT_FOUND', message: 'Gone.' } },
  });
  renderPanel();

  fireEvent.click(screen.getByRole('button', { name: t('lift') }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: t('lift') }));

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith('Gone.', expect.objectContaining({})),
  );
  expect(toast.success).not.toHaveBeenCalled();
  expect(screen.getByRole('dialog')).toBeInTheDocument();
});

it('a lift with no answer shows the translated fallback', async () => {
  const t = copyIn('en');
  mockDelete.mockRejectedValue(new Error('Network Error'));
  renderPanel();

  fireEvent.click(screen.getByRole('button', { name: t('lift') }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: t('lift') }));

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(t('liftFailed'), expect.objectContaining({})),
  );
});
