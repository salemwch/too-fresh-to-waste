import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { ProGate } from '../pro-gate';

/**
 * ProGate shows Pro pages only to a Pro establishment. The video-recording
 * bypass that let everyone through is gone, so every branch is pinned here:
 * Pro, not Pro, still loading, failed, and no establishment at all.
 */

const mockUseMyEstablishment = jest.fn();
jest.mock('@/hooks/use-merchant-dashboard', () => ({
  useMyEstablishment: (...args: unknown[]) => mockUseMyEstablishment(...args),
}));

// The modal pulls in the subscription service; only whether it mounts matters.
jest.mock('../subscription-modal', () => ({
  SubscriptionModal: ({ open, establishmentId }: { open: boolean; establishmentId: string }) =>
    open ? <div data-testid='subscription-modal'>{establishmentId}</div> : null,
}));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
  mockUseMyEstablishment.mockReset();
});
afterEach(() => {
  // A missing message renders a key path and reports here; none may.
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

const refetch = jest.fn();
const query = (state: { data?: unknown; isPending?: boolean; isError?: boolean }) => ({
  data: undefined,
  isPending: false,
  isError: false,
  refetch,
  ...state,
});

function renderGate(locale: Locale = 'en') {
  return render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      <ProGate>
        <p>pro content</p>
      </ProGate>
    </NextIntlClientProvider>,
  );
}

describe.each(['en', 'fr', 'ar'] as const)('ProGate (%s)', locale => {
  const s = MESSAGES[locale].subscription;

  it('shows the page to a Pro establishment, and no upsell', () => {
    mockUseMyEstablishment.mockReturnValue(
      query({ data: { _id: 'est-1', subscriptionTier: 'pro' } }),
    );
    renderGate(locale);

    expect(screen.getByText('pro content')).toBeInTheDocument();
    expect(screen.queryByText(s.proOnly)).not.toBeInTheDocument();
  });

  it.each([['standard'], [undefined]])(
    'locks the page for tier %s and opens the plans from the upsell',
    tier => {
      mockUseMyEstablishment.mockReturnValue(
        query({ data: { _id: 'est-1', ...(tier ? { subscriptionTier: tier } : {}) } }),
      );
      renderGate(locale);

      expect(screen.queryByText('pro content')).not.toBeInTheDocument();
      expect(screen.getByText(s.proOnly)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: s.upgradeToPro }));
      expect(screen.getByTestId('subscription-modal')).toHaveTextContent('est-1');
    },
  );

  it('shows only the skeleton while the establishment loads: no page, no upsell', () => {
    mockUseMyEstablishment.mockReturnValue(query({ isPending: true }));
    renderGate(locale);

    expect(screen.getByTestId('pro-gate-loading')).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByText('pro content')).not.toBeInTheDocument();
    expect(screen.queryByText(s.proOnly)).not.toBeInTheDocument();
  });

  it('says the plan could not be checked when the lookup fails, and retries', () => {
    mockUseMyEstablishment.mockReturnValue(query({ isError: true }));
    refetch.mockClear();
    renderGate(locale);

    expect(screen.getByRole('alert')).toHaveTextContent(s.proCheckFailed);
    expect(screen.queryByText('pro content')).not.toBeInTheDocument();
    expect(screen.queryByText(s.proOnly)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: MESSAGES[locale].common.retry }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('locks the page with no upgrade button when there is no establishment', () => {
    mockUseMyEstablishment.mockReturnValue(query({ data: null }));
    renderGate(locale);

    expect(screen.queryByText('pro content')).not.toBeInTheDocument();
    expect(screen.getByText(s.proOnly)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: s.upgradeToPro })).not.toBeInTheDocument();
  });
});

/**
 * TanStack Query v5 keeps the last data when a background refetch fails and
 * sets `isError` beside it. A merchant already on a Pro page must keep it: the
 * plan is still known, from that data. The error and its retry are for a
 * lookup that never produced an answer.
 */
describe('a failed refetch with the establishment already loaded', () => {
  const s = MESSAGES.en.subscription;

  it.each<[string, unknown]>([
    ['Pro', { _id: 'est-1', subscriptionTier: 'pro' }],
    ['standard', { _id: 'est-1', subscriptionTier: 'standard' }],
    ['no establishment', null],
  ])('%s: rendered by the data, no error block', (tier, data) => {
    mockUseMyEstablishment.mockReturnValue(query({ data, isError: true }));
    renderGate();

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    if (tier === 'Pro') {
      expect(screen.getByText('pro content')).toBeInTheDocument();
      expect(screen.queryByText(s.proOnly)).not.toBeInTheDocument();
    } else {
      expect(screen.queryByText('pro content')).not.toBeInTheDocument();
      expect(screen.getByText(s.proOnly)).toBeInTheDocument();
    }
  });

  it('with the real query: a Pro page stays on screen when the refetch fails', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    const fetchEstablishment = jest
      .fn<Promise<unknown>, []>()
      .mockResolvedValueOnce({ _id: 'est-1', subscriptionTier: 'pro' })
      .mockRejectedValueOnce(new Error('network'));
    // What ProGate last rendered with, so the test waits for the render that
    // saw the failed refetch instead of asserting before it.
    let seen: { isError: boolean; data: unknown } = { isError: false, data: undefined };
    mockUseMyEstablishment.mockImplementation(() => {
      const result = useQuery({ queryKey: ['my-establishment'], queryFn: fetchEstablishment });
      seen = { isError: result.isError, data: result.data };
      return result;
    });

    render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider
          locale='en'
          messages={MESSAGES.en}
          timeZone='Africa/Tunis'
          onError={error => intlErrors.push(error)}
        >
          <ProGate>
            <p>pro content</p>
          </ProGate>
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('pro content')).toBeInTheDocument();

    await act(async () => {
      await client.refetchQueries({ queryKey: ['my-establishment'] });
    });

    // The premise: ProGate rendered with the query in error and still holding
    // the Pro data.
    await waitFor(() => expect(seen.isError).toBe(true));
    expect(seen.data).toEqual({ _id: 'est-1', subscriptionTier: 'pro' });
    expect(fetchEstablishment).toHaveBeenCalledTimes(2);

    expect(screen.getByText('pro content')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    client.clear();
  });
});
