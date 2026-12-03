import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { establishmentService } from '@/services/establishment.service';
import { myEstablishment } from '@/test-support/my-establishment-fixtures';
import type { MyEstablishment } from '@/types/dashboard';

import MerchantEstablishmentPage from '../page';

/**
 * Loading the merchant's establishment (`GET /establishments/my`). A failed
 * load used to read "No establishment found ... contact support": a merchant
 * offline was told their shop was gone. Now a failed load says it failed
 * (the server's reason, its reference, Retry), and only the API saying there
 * is none (an empty list, or a 404) reads as not found.
 */

jest.mock('@/services/establishment.service', () => ({
  establishmentService: { getMyEstablishment: jest.fn() },
}));

const getMine = jest.mocked(establishmentService.getMyEstablishment);
const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

const SHOP: MyEstablishment = myEstablishment({
  _id: '507f1f77bcf86cd799439011',
  name: 'Boulangerie du Lac',
  legalDocuments: {},
});
const envelope = (data: unknown) => ({ data: { status: 200, message: 'ok', data } }) as never;

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

const renderPage = (locale: Locale = 'en') =>
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      <MerchantEstablishmentPage />
    </NextIntlClientProvider>,
  );

describe('loading the establishment', () => {
  it("a failed load shows the server's reason and reference, not 'not found'", async () => {
    getMine.mockRejectedValue({
      response: {
        status: 503,
        data: { code: 'UNAVAILABLE', message: 'Try again in a minute.', errorId: 'ERR-61' },
      },
    });
    renderPage('en');
    const t = en.dashboard.merchantEstablishment;

    expect(await screen.findByText(t.loadFailed)).toBeInTheDocument();
    expect(screen.getByText('Try again in a minute.')).toBeInTheDocument();
    expect(screen.getByText('Reference: ERR-61')).toBeInTheDocument();
    expect(screen.queryByText(t.notFound)).toBeNull();
  });

  it.each(['en', 'fr', 'ar'] as const)(
    'no answer: says the load failed, and Retry loads again (%s)',
    async locale => {
      getMine
        .mockRejectedValueOnce(new Error('Network Error'))
        .mockResolvedValueOnce(envelope([SHOP]));
      renderPage(locale);
      const t = MESSAGES[locale].dashboard.merchantEstablishment;

      expect(await screen.findByText(t.loadFailedBody)).toBeInTheDocument();
      expect(screen.queryByText(t.notFound)).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: MESSAGES[locale].common.retry }));

      expect(await screen.findByDisplayValue(SHOP.name)).toBeInTheDocument();
      expect(getMine).toHaveBeenCalledTimes(2);
    },
  );

  it('a 404 reads as not found, with no Retry', async () => {
    getMine.mockRejectedValue({
      response: { status: 404, data: { code: 'NOT_FOUND', errorId: 'ERR-62' } },
    });
    renderPage('en');
    const t = en.dashboard.merchantEstablishment;

    expect(await screen.findByText(t.notFound)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: en.common.retry })).toBeNull();
  });

  it('an account with no establishment reads as not found', async () => {
    getMine.mockResolvedValue(envelope([]));
    renderPage('en');
    const t = en.dashboard.merchantEstablishment;

    expect(await screen.findByText(t.notFound)).toBeInTheDocument();
    expect(screen.getByText(t.notFoundDescription)).toBeInTheDocument();
  });
});
