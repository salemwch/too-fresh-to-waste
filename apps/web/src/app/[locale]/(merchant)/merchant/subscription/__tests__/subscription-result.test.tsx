import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { subscriptionService } from '@/services/subscription.service';

import SubscriptionFailedPage from '../failed/page';
import SubscriptionSuccessPage from '../success/page';

/**
 * The page the payment provider sends the merchant back to. It verifies the
 * payment (`GET /subscriptions/verify`) and says what happened. A verify that
 * failed used to show "Subscription activated": a merchant who was not
 * subscribed was told they were. Now only a confirmed payment reads as
 * success; a refusal says the payment was not confirmed; a failed check shows
 * the server's reason, its reference and a way to check again.
 */

let mockSearch = 'payment_ref=PAY-1';
jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(mockSearch),
}));
const push = jest.fn();
jest.mock('@/i18n/routing', () => ({
  useRouter: () => ({ push }),
}));
jest.mock('@/services/subscription.service', () => ({
  subscriptionService: { verifyPayment: jest.fn() },
}));

const verify = jest.mocked(subscriptionService.verifyPayment);
const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
  mockSearch = 'payment_ref=PAY-1';
  jest.clearAllMocks();
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

const renderIn = (locale: Locale, page: React.ReactElement = <SubscriptionSuccessPage />) =>
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      {page}
    </NextIntlClientProvider>,
  );

const verified = (success: boolean) => ({ data: { data: { success } } }) as never;

describe('the subscription return page', () => {
  it.each(['en', 'fr', 'ar'] as const)(
    'a confirmed payment reads as activated (%s)',
    async locale => {
      verify.mockResolvedValue(verified(true));
      renderIn(locale);
      const t = MESSAGES[locale].subscription.result;

      expect(screen.getByText(t.verifying)).toBeInTheDocument();
      expect(await screen.findByText(t.activatedTitle)).toBeInTheDocument();
      expect(verify).toHaveBeenCalledWith('PAY-1');
    },
  );

  it('a payment the API did not confirm never reads as activated', async () => {
    verify.mockResolvedValue(verified(false));
    renderIn('en');
    const t = en.subscription.result;

    expect(await screen.findByText(t.notConfirmedTitle)).toBeInTheDocument();
    expect(screen.queryByText(t.activatedTitle)).toBeNull();
  });

  it("a failed check shows the server's reason and reference, never success", async () => {
    verify.mockRejectedValue({
      response: {
        data: {
          code: 'PAYMENT_PROVIDER_DOWN',
          message: 'The bank is not answering.',
          errorId: 'ERR-51',
        },
      },
    });
    renderIn('en');
    const t = en.subscription.result;

    expect(await screen.findByText(t.verifyFailedTitle)).toBeInTheDocument();
    expect(screen.getByText('The bank is not answering.')).toBeInTheDocument();
    expect(screen.getByText('Reference: ERR-51')).toBeInTheDocument();
    expect(screen.queryByText(t.activatedTitle)).toBeNull();
  });

  it.each(['fr', 'ar'] as const)(
    'a check with no answer says so, and Check again verifies again (%s)',
    async locale => {
      verify
        .mockRejectedValueOnce(new Error('Network Error'))
        .mockResolvedValueOnce(verified(true));
      renderIn(locale);
      const t = MESSAGES[locale].subscription.result;

      expect(await screen.findByText(t.verifyFailedBody)).toBeInTheDocument();
      expect(screen.queryByText(t.activatedTitle)).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: t.checkAgain }));

      expect(await screen.findByText(t.activatedTitle)).toBeInTheDocument();
      await waitFor(() => expect(verify).toHaveBeenCalledTimes(2));
    },
  );

  it('with no payment reference there is nothing to check', () => {
    mockSearch = '';
    renderIn('en');

    expect(screen.getByText(en.subscription.result.activatedTitle)).toBeInTheDocument();
    expect(verify).not.toHaveBeenCalled();
  });

  it.each(['en', 'fr', 'ar'] as const)(
    'the failed page reads in the page language (%s)',
    locale => {
      renderIn(locale, <SubscriptionFailedPage />);
      const t = MESSAGES[locale].subscription.result;

      expect(screen.getByText(t.failedTitle)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: t.goToDashboard }));
      expect(push).toHaveBeenCalledWith('/merchant/dashboard');
    },
  );
});
