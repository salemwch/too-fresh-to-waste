import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider, createTranslator, type IntlError } from 'next-intl';
import { Toaster } from 'sonner';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import type { BagSuggestion, DailyBag } from '@/services/availability.service';
import { OPEN_ORDERS_STATE, myEstablishment } from '@/test-support/my-establishment-fixtures';

import { TodayBagsCard } from '../today-bags-card';

/**
 * The daily bag suggestion in Today's Surprise Bags: an offer the shop put on
 * sale several days running (`GET .../bag-listings/suggestions`) is offered
 * as a daily bag, inline. Yes opens the bag form filled from the offer, so the
 * merchant only sets the sale time, the days and the promise; Not now hides
 * it at once (`POST .../suggestions/dismiss`). A suggestion is an extra: when
 * it cannot be read, today's bags show as usual.
 */

jest.mock('@/services/availability.service', () => ({
  availabilityService: {
    todayBags: jest.fn(),
    listSuggestions: jest.fn(),
    dismissSuggestion: jest.fn(),
    createBagListing: jest.fn(),
  },
}));
jest.mock('@/services/dashboard.service', () => ({
  dashboardService: { getMyEstablishment: jest.fn() },
}));

type Mocks = Record<string, jest.Mock>;
const mockBags = (
  jest.requireMock('@/services/availability.service') as { availabilityService: Mocks }
).availabilityService;
const mockDashboard = (
  jest.requireMock('@/services/dashboard.service') as { dashboardService: Mocks }
).dashboardService;

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;
const copy = en.dashboard.dailyBags;
const form = en.dashboard.bagListings.form;

const envelope = <T,>(data: T) => ({ data: { status: 200, data, timestamp: '' } });
const refused = (status: number, code: string, message: string) => ({
  isAxiosError: true,
  message: `Request failed with status code ${status}`,
  response: { status, data: { status, code, message, errorId: 'ERR-SUG-1' } },
});

const BAG: DailyBag = {
  listingId: 'listing-1',
  name: 'Panier du soir',
  date: '2026-12-03',
  state: 'planned',
  actions: ['publish', 'quantity', 'pause'],
  quantity: 5,
  autoPublish: false,
  saleTime: '18:30',
  pickupWindow: { start: '19:00', end: '21:00' },
};

const days = (count: number) =>
  Array.from({ length: count }, (_, n) => `2026-11-${String(n + 1).padStart(2, '0')}`);

const suggestion = (name: string, dayCount = 3, key = `offer:${name}`): BagSuggestion => ({
  key,
  days: days(dayCount),
  offerId: 'offer-9',
  items: [{ id: 'croissant' }],
  listing: {
    name,
    description: 'Croissants et pains au chocolat du jour.',
    categories: ['bakery'],
    pricing: { originalPrice: 30, discountedPrice: 12 },
    pickupWindow: { start: '17:00', end: '19:00' },
    quantity: 6,
  },
});
const VIENNOISERIE = suggestion('Panier viennoiserie');

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
  for (const fn of [...Object.values(mockBags), ...Object.values(mockDashboard)]) fn.mockReset();
  mockDashboard.getMyEstablishment.mockResolvedValue(
    envelope([myEstablishment({ ordersState: OPEN_ORDERS_STATE })]),
  );
  mockBags.todayBags.mockResolvedValue(envelope([BAG]));
});
afterEach(() => {
  expect(intlErrors).toEqual([]);
});

function renderCard(suggestions: BagSuggestion[] | object, locale: Locale = 'en') {
  if (suggestions instanceof Array)
    mockBags.listSuggestions.mockResolvedValue(envelope(suggestions));
  else mockBags.listSuggestions.mockRejectedValue(suggestions);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      <QueryClientProvider client={client}>
        <TodayBagsCard />
        <Toaster />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
  return createTranslator({
    locale,
    messages: MESSAGES[locale],
    namespace: 'dashboard.dailyBags.suggestion',
  });
}

const lineOf = (name: string, count: number) =>
  `You put ${name} on sale ${count} days running. Make it a daily bag?`;

describe.each(Object.keys(MESSAGES) as Locale[])('the suggestion in %s', locale => {
  it.each([3, 11, 100])('says the offer and its %i days in the language', async count => {
    const t = renderCard([suggestion('Panier viennoiserie', count)], locale);

    expect(
      await screen.findByText(t('line', { name: 'Panier viennoiserie', count })),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: t('yes') })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: t('notNow') })).toBeInTheDocument();
  });
});

describe('the daily bag suggestion', () => {
  it('reads the suggestions of the shop the card shows', async () => {
    renderCard([VIENNOISERIE]);

    expect(await screen.findByText(lineOf('Panier viennoiserie', 3))).toBeInTheDocument();
    expect(mockBags.listSuggestions).toHaveBeenCalledWith('shop-1');
    expect(screen.getByText('Panier du soir')).toBeInTheDocument();
  });

  it('shows one suggestion at a time, the most recent first', async () => {
    renderCard([VIENNOISERIE, suggestion('Panier pâtisserie')]);

    await screen.findByText(lineOf('Panier viennoiserie', 3));
    expect(screen.queryByText(lineOf('Panier pâtisserie', 3))).toBeNull();
  });

  it('shows beside the empty state when the shop has no bag yet', async () => {
    mockBags.todayBags.mockResolvedValue(envelope([]));
    renderCard([VIENNOISERIE]);

    expect(await screen.findByText(lineOf('Panier viennoiserie', 3))).toBeInTheDocument();
    expect(screen.getByText(copy.empty)).toBeInTheDocument();
  });

  it('no suggestion: nothing is offered', async () => {
    renderCard([]);

    await screen.findByText('Panier du soir');
    await waitFor(() => expect(mockBags.listSuggestions).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: copy.suggestion.yes })).toBeNull();
  });

  it.each([
    ['a failed read', refused(500, 'INTERNAL_ERROR', 'Le serveur ne répond pas.')],
    ['the feature switched off', refused(403, 'DAILY_BAGS_UNAVAILABLE', 'Indisponible.')],
  ])('%s offers nothing and leaves the bags as they are', async (_case, failure) => {
    renderCard(failure);

    await screen.findByText('Panier du soir');
    await waitFor(() => expect(mockBags.listSuggestions).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: copy.suggestion.yes })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Le serveur ne répond pas.')).toBeNull();
  });

  it('Not now sends its key and hides it before the answer', async () => {
    mockBags.dismissSuggestion.mockReturnValue(new Promise(() => undefined));
    renderCard([VIENNOISERIE]);

    fireEvent.click(await screen.findByRole('button', { name: copy.suggestion.notNow }));

    // The answer never comes: hidden on the tap alone.
    await waitFor(() => expect(screen.queryByText(lineOf('Panier viennoiserie', 3))).toBeNull());
    expect(mockBags.dismissSuggestion).toHaveBeenCalledWith('shop-1', VIENNOISERIE.key);
    expect(screen.getByText('Panier du soir')).toBeInTheDocument();
  });

  it('after Not now, the next suggestion the API answers is offered', async () => {
    const next = suggestion('Panier pâtisserie');
    mockBags.dismissSuggestion.mockResolvedValue(envelope([next]));
    renderCard([VIENNOISERIE, next]);

    fireEvent.click(await screen.findByRole('button', { name: copy.suggestion.notNow }));

    expect(await screen.findByText(lineOf('Panier pâtisserie', 3))).toBeInTheDocument();
    expect(mockBags.dismissSuggestion).toHaveBeenCalledTimes(1);
  });

  it('the list the API answers is the one offered, not the one on screen before', async () => {
    // Meanwhile another offer ran a fourth day, and the second one ended.
    const fresh = suggestion('Panier salé', 4);
    mockBags.dismissSuggestion.mockResolvedValue(envelope([fresh]));
    renderCard([VIENNOISERIE, suggestion('Panier pâtisserie')]);

    fireEvent.click(await screen.findByRole('button', { name: copy.suggestion.notNow }));

    expect(await screen.findByText(lineOf('Panier salé', 4))).toBeInTheDocument();
    expect(screen.queryByText(lineOf('Panier pâtisserie', 3))).toBeNull();
  });

  it('a refused Not now brings the suggestion back as the API has it, with no error shown', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockBags.dismissSuggestion.mockRejectedValue(refused(500, 'INTERNAL_ERROR', 'Raté.'));
    renderCard([VIENNOISERIE]);

    fireEvent.click(await screen.findByRole('button', { name: copy.suggestion.notNow }));

    await waitFor(() => expect(mockBags.listSuggestions).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(lineOf('Panier viennoiserie', 3))).toBeInTheDocument();
    expect(screen.queryByText('Raté.')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    // Only logged, with the code and nothing the merchant typed.
    expect(warn).toHaveBeenCalledWith(expect.any(String), 'INTERNAL_ERROR');
    warn.mockRestore();
  });

  it('Yes opens the bag form filled from the offer, sale time and promise left to the merchant', async () => {
    renderCard([VIENNOISERIE]);

    fireEvent.click(await screen.findByRole('button', { name: copy.suggestion.yes }));

    const dialog = await screen.findByRole('dialog', { name: form.titleNew });
    expect(within(dialog).getByLabelText(form.name)).toHaveValue('Panier viennoiserie');
    expect(within(dialog).getByLabelText(form.description)).toHaveValue(
      'Croissants et pains au chocolat du jour.',
    );
    expect(within(dialog).getByLabelText(form.originalPrice)).toHaveValue('30');
    // 30 -> 12 is the -60% chip, and what the customer pays shows worked out.
    expect(within(dialog).getByRole('button', { name: '-60%' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(within(dialog).getByLabelText(form.pickupStart)).toHaveValue('17:00');
    expect(within(dialog).getByLabelText(form.pickupEnd)).toHaveValue('19:00');
    expect(within(dialog).getByLabelText(form.saleTime)).toHaveValue('');
    // Six every day: one stepper for the week, every day ticked.
    expect(within(dialog).getByLabelText(form.sameEach)).toHaveValue('6');
    for (const day of Object.values(form.days)) {
      expect(within(dialog).getByRole('checkbox', { name: day })).toBeChecked();
    }
    expect(within(dialog).getByRole('checkbox', { name: /I promise every bag/ })).not.toBeChecked();
    expect(within(dialog).getByRole('switch', { name: form.automatic })).toHaveAttribute(
      'aria-checked',
      'false',
    );
  });

  it('the form sends nothing until the merchant sets the sale time', async () => {
    renderCard([VIENNOISERIE]);
    fireEvent.click(await screen.findByRole('button', { name: copy.suggestion.yes }));
    const dialog = await screen.findByRole('dialog', { name: form.titleNew });

    fireEvent.click(within(dialog).getByRole('checkbox', { name: /I promise every bag/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: form.save }));

    expect(within(dialog).getByRole('alert')).toHaveTextContent(form.errors.time);
    expect(mockBags.createBagListing).not.toHaveBeenCalled();
  });

  it("confirmed, the bag is created with the offer's categories and the suggestions are read again", async () => {
    mockBags.createBagListing.mockResolvedValue(envelope({ id: 'listing-3' }));
    renderCard([VIENNOISERIE]);
    fireEvent.click(await screen.findByRole('button', { name: copy.suggestion.yes }));
    const dialog = await screen.findByRole('dialog', { name: form.titleNew });

    fireEvent.change(within(dialog).getByLabelText(form.saleTime), { target: { value: '16:00' } });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: form.days.sunday }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /I promise every bag/ }));
    mockBags.listSuggestions.mockResolvedValue(envelope([]));
    fireEvent.click(within(dialog).getByRole('button', { name: form.save }));

    await waitFor(() => expect(mockBags.createBagListing).toHaveBeenCalledTimes(1));
    const [shopId, body] = mockBags.createBagListing.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(shopId).toBe('shop-1');
    expect(body).toEqual({
      name: 'Panier viennoiserie',
      description: 'Croissants et pains au chocolat du jour.',
      categories: ['bakery'],
      pricing: { originalPrice: 30, discountedPrice: 12 },
      acceptValuePromise: true,
      pickupWindow: { start: '17:00', end: '19:00' },
      saleTime: '16:00',
      weekly: {
        monday: { enabled: true, quantity: 6 },
        tuesday: { enabled: true, quantity: 6 },
        wednesday: { enabled: true, quantity: 6 },
        thursday: { enabled: true, quantity: 6 },
        friday: { enabled: true, quantity: 6 },
        saturday: { enabled: true, quantity: 6 },
        sunday: { enabled: false, quantity: 6 },
      },
      autoPublish: false,
      // A suggested bag starts with dynamic pricing off, at the suggested deepest discount.
      dynamicPricing: { enabled: false, deepestDiscount: 70 },
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(mockBags.listSuggestions).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(lineOf('Panier viennoiserie', 3))).toBeNull());
  });

  it('Cancel closes the form and keeps the suggestion', async () => {
    renderCard([VIENNOISERIE]);
    fireEvent.click(await screen.findByRole('button', { name: copy.suggestion.yes }));
    const dialog = await screen.findByRole('dialog', { name: form.titleNew });

    fireEvent.click(within(dialog).getByRole('button', { name: form.cancel }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText(lineOf('Panier viennoiserie', 3))).toBeInTheDocument();
    expect(mockBags.createBagListing).not.toHaveBeenCalled();
    expect(mockBags.dismissSuggestion).not.toHaveBeenCalled();
  });
});
