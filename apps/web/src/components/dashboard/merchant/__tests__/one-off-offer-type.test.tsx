import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import { useState } from 'react';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import type { CreateSurpriseBagPayload } from '@/types/dashboard';

import { OneOffOfferPanel } from '../one-off-offer-panel';

/**
 * The one-off create form makes a specific item or a meal deal (owner,
 * 2026-12-04, C16). Daily Surprise Bags have their own section with a weekly
 * plan, so the form no longer offers a Surprise Bag, opens on a specific item,
 * and its prefilled title and description, published to customers as they
 * stand, no longer promise a surprise.
 */

const mockCreate = jest.fn();
jest.mock('@/hooks/use-merchant-dashboard', () => ({
  useMyEstablishment: () => ({
    data: { _id: 'est-1', name: 'Boulangerie A', status: 'active', subscriptionStatus: 'paid' },
    isLoading: false,
  }),
  useCreateSurpriseBag: () => ({ mutateAsync: mockCreate, isPending: false }),
}));
jest.mock('../price-guidance', () => ({ PriceGuidance: () => null }));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;
/** How each language names a surprise bag; none of it may reach the one-off form. */
const SURPRISE = { en: /surprise/iu, fr: /surprise/iu, ar: /مفاجأة/u } as const;

beforeEach(() => {
  mockCreate.mockReset();
  mockCreate.mockResolvedValue({});
  // Morning in Tunis, so the default lunch preset is still ahead.
  jest.useFakeTimers({ now: new Date('2026-03-10T08:00:00.000Z'), advanceTimers: true });
});
afterEach(() => {
  jest.useRealTimers();
});

/** The panel with a toggle, so a test can close and open it again. */
function Harness() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type='button' onClick={() => setOpen(v => !v)}>
        toggle
      </button>
      <OneOffOfferPanel open={open} onClose={() => setOpen(false)} />
    </>
  );
}

function renderPanel(locale: Locale) {
  render(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]} timeZone='Africa/Tunis'>
      <Harness />
    </NextIntlClientProvider>,
  );
  return createTranslator({
    locale,
    messages: MESSAGES[locale],
    namespace: 'dashboard.surpriseBag',
  });
}

type Translator = ReturnType<typeof renderPanel>;
const offerType = (bag: Translator) => screen.getByLabelText<HTMLSelectElement>(bag('offerType'));

describe.each(['en', 'fr', 'ar'] as const)('the one-off create form in %s', locale => {
  it('offers a specific item or a meal deal, and opens on a specific item', () => {
    const bag = renderPanel(locale);

    const select = offerType(bag);
    expect([...select.options].map(o => o.value)).toEqual(['specific_items', 'meal_deal']);
    expect([...select.options].map(o => o.textContent)).toEqual([
      bag('types.specific_items'),
      bag('types.meal_deal'),
    ]);
    expect(select).toHaveValue('specific_items');
  });

  it('prefills a title and description that promise no surprise', () => {
    const bag = renderPanel(locale);

    const title = bag('defaultTitle');
    expect(title).not.toMatch(SURPRISE[locale]);
    const titleBox = screen.getByDisplayValue(title);
    expect(titleBox.getAttribute('placeholder')).toBe(bag('itemNamePlaceholder'));
    expect(bag('itemNamePlaceholder')).not.toMatch(SURPRISE[locale]);
    const description = bag('autoDescription.specific_items', { title, qty: 1 });
    expect(description).not.toMatch(SURPRISE[locale]);
    expect(screen.getByDisplayValue(description)).toBeInTheDocument();
  });

  it('opens on a specific item again after a meal deal was chosen', () => {
    const bag = renderPanel(locale);
    fireEvent.change(offerType(bag), { target: { value: 'meal_deal' } });
    expect(offerType(bag)).toHaveValue('meal_deal');

    fireEvent.click(screen.getByRole('button', { name: 'toggle' }));
    fireEvent.click(screen.getByRole('button', { name: 'toggle' }));

    expect(offerType(bag)).toHaveValue('specific_items');
    const title = bag('defaultTitle');
    expect(
      screen.getByDisplayValue(bag('autoDescription.specific_items', { title, qty: 1 })),
    ).toBeInTheDocument();
  });
});

describe('what the one-off form sends', () => {
  it.each(['specific_items', 'meal_deal'] as const)('sends the chosen type, %s', async type => {
    const bag = renderPanel('en');
    fireEvent.change(offerType(bag), { target: { value: type } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: bag('publishNow') }));
    });

    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    const sent = mockCreate.mock.calls[0]?.[0] as { payload: CreateSurpriseBagPayload };
    expect(sent.payload.type).toBe(type);
  });
});
