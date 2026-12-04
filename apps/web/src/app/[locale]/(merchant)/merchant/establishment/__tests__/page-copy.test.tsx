import { fireEvent, render, screen } from '@testing-library/react';
import { createTranslator, NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { formatDecimal } from '@/lib/format';
import { establishmentService } from '@/services/establishment.service';
import { apiResponse } from '@/test-support/api-response';
import { myEstablishment } from '@/test-support/my-establishment-fixtures';
import type { MyEstablishment } from '@/types/dashboard';

import MerchantEstablishmentPage from '../page';

/**
 * The establishment page in each language. Its header, stat cards, tabs and
 * section titles were English literals, so a merchant reading French or
 * Arabic saw "Preview", "Rating" or "Basic information" in the middle of the
 * page. Every label now comes from `dashboard.merchantEstablishment`.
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
  totalReviews: 12,
  completedOrders: 3,
  address: { street: 'Rue du Lac Biwa', city: 'Tunis', postalCode: '1053' },
  legalDocuments: {},
});

/** The literals the page used to render, whatever the language. */
const ENGLISH_LITERALS = [
  'Preview',
  'Rating',
  'No reviews yet',
  'Last 30 days',
  'Location',
  'Basic information',
  'How your venue appears to customers',
  'Contact & location',
  'How customers reach you',
  'Up to 280 characters',
];

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

const renderPage = (locale: Locale) =>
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

const translator = (locale: Locale) =>
  createTranslator({
    locale,
    messages: MESSAGES[locale],
    namespace: 'dashboard.merchantEstablishment',
  });

describe.each(['en', 'fr', 'ar'] as const)('the establishment page in %s', locale => {
  it('labels the header, stat cards, tabs and profile sections in the language', async () => {
    getMine.mockResolvedValue(apiResponse([SHOP]));
    renderPage(locale);
    await screen.findByDisplayValue(SHOP.name);
    const t = translator(locale);

    expect(screen.getByRole('button', { name: t('preview') })).toBeInTheDocument();
    for (const tab of ['tabProfile', 'tabHours', 'tabDocuments'] as const) {
      expect(screen.getByRole('button', { name: t(tab) })).toBeInTheDocument();
    }
    for (const label of [
      'statRating',
      'statOrders',
      'statLocation',
      'statProfileCompletion',
      'ordersAllTime',
      'basicInfo',
      'basicInfoHint',
      'contactLocation',
      'contactHint',
    ] as const) {
      expect(screen.getByText(t(label))).toBeInTheDocument();
    }
    expect(screen.getByText(t('descriptionLimit', { max: 280 }))).toBeInTheDocument();
    // The count is said once: "12 reviews", never "12 12 reviews".
    expect(screen.getByText(t('reviews', { count: 12 }))).toBeInTheDocument();
    expect(screen.queryByText(`12 ${t('reviews', { count: 12 })}`)).toBeNull();

    if (locale !== 'en') {
      for (const literal of ENGLISH_LITERALS) expect(screen.queryByText(literal)).toBeNull();
    }
  });

  it('says there are no reviews yet in the language', async () => {
    getMine.mockResolvedValue(apiResponse([{ ...SHOP, totalReviews: 0 }]));
    renderPage(locale);
    await screen.findByDisplayValue(SHOP.name);

    expect(screen.getByText(translator(locale)('noReviewsYet'))).toBeInTheDocument();
  });

  it('names a cuisine tag in the language on its remove button', async () => {
    getMine.mockResolvedValue(apiResponse([{ ...SHOP, cuisineTypes: ['pastry'] }]));
    renderPage(locale);
    await screen.findByDisplayValue(SHOP.name);

    expect(
      screen.getByRole('button', {
        name: translator(locale)('removeCuisineTag', { tag: 'pastry' }),
      }),
    ).toBeInTheDocument();
  });

  it("writes the rating in the language's number format", async () => {
    getMine.mockResolvedValue(apiResponse([{ ...SHOP, averageRating: 4.5 }]));
    renderPage(locale);
    await screen.findByDisplayValue(SHOP.name);

    // The shared web number format: "4.5" in English, "4,5" in French.
    expect(screen.getByText(formatDecimal(locale, 4.5, 1))).toBeInTheDocument();
    if (locale === 'fr') expect(screen.queryByText('4.5')).toBeNull();
  });

  it('titles the documents tab in the language', async () => {
    getMine.mockResolvedValue(apiResponse([SHOP]));
    renderPage(locale);
    await screen.findByDisplayValue(SHOP.name);
    const t = translator(locale);

    fireEvent.click(screen.getByRole('button', { name: t('tabDocuments') }));

    expect(screen.getByRole('heading', { name: t('documentsTitle') })).toBeInTheDocument();
    expect(screen.getByText(t('documentsHint'))).toBeInTheDocument();
  });
});
