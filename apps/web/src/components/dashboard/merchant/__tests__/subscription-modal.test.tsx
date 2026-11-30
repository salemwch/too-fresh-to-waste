import { fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '../../../../messages/ar.json';
import en from '../../../../messages/en.json';
import fr from '../../../../messages/fr.json';
import { formatMoney, formatPercent } from '@/lib/format';
import { subscriptionService } from '@/services/subscription.service';
import { SubscriptionModal } from '../subscription-modal';

/**
 * The plan dialog shows the price the server charges. It kept its own copy of
 * the old prices (15.500 / 30.500 TND a month, x12 a year) beside the server's,
 * and the owner's grid of 2026-11-05 had to move both. Both now read the one
 * table in `@foodwaste/shared`; this pins what the merchant reads.
 *
 * As the owner set it (2026-11-05): the price per day, large, then what one
 * payment bills, both before tax (HT), then what is paid with TVA 19%. The
 * amounts are literals from the grid, in dinars; only their formatting comes
 * from the app's formatter, so a wrong table fails here.
 */

jest.mock('@/services/subscription.service', () => ({
  subscriptionService: { initiatePayment: jest.fn() },
}));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

/** Per day HT, billed HT, paid TTC - in dinars. */
const GRID = {
  monthly: {
    standard: { perDay: 0.663, billed: 19.9, paid: 23.681 },
    pro: { perDay: 0.997, billed: 29.9, paid: 35.581 },
  },
  yearly: {
    standard: { perDay: 0.652, billed: 238, paid: 283.22 },
    pro: { perDay: 0.981, billed: 358, paid: 426.02 },
  },
} as const;

function renderIn(locale: Locale) {
  return render(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      <SubscriptionModal open onOpenChange={() => undefined} establishmentId='est-1' />
    </NextIntlClientProvider>,
  );
}

/**
 * Testing Library collapses every whitespace run in the page's text to one
 * space before it matches, including the no-break space Intl puts in an
 * amount, so a text to look for gets the same treatment.
 */
const asMatched = (text: string): string => text.replace(/\s+/g, ' ');

/** The plan's card: the heading sits in the card's title block. */
const cardOf = (plan: string): HTMLElement => {
  const card = screen.getByRole('heading', { name: plan }).parentElement?.parentElement;
  if (!card) throw new Error(`no card for ${plan}`);
  return card;
};

describe.each(['en', 'fr', 'ar'] as const)('the plan dialog in %s', locale => {
  const m = MESSAGES[locale].subscription;
  const money = (dinars: number) => formatMoney(locale, dinars);

  describe.each(['monthly', 'yearly'] as const)('%s', cycle => {
    it.each(['standard', 'pro'] as const)(
      '%s: the price per day HT, large, then the billed HT price and the TTC paid',
      tier => {
        renderIn(locale);
        if (cycle === 'yearly') fireEvent.click(screen.getByRole('button', { name: m.yearly }));

        const card = within(cardOf(tier === 'standard' ? m.standardPlan : m.proPlan));
        const figures = GRID[cycle][tier];

        const perDay = card.getByText(asMatched(money(figures.perDay)));
        expect(perDay).toHaveClass('text-3xl', 'tabular-nums');
        expect(card.getByText(m.perDayExclVat)).toBeInTheDocument();

        const billedKey = cycle === 'monthly' ? 'billedMonthlyExclVat' : 'billedYearlyExclVat';
        const billed = card.getByText(asMatched(money(figures.billed)), { exact: false });
        expect(billed.textContent).toBe(m[billedKey].replace('{amount}', money(figures.billed)));

        const paid = card.getByText(asMatched(money(figures.paid)), { exact: false });
        expect(paid.textContent).toBe(
          m.paidWithVat
            .replace('{amount}', money(figures.paid))
            .replace('{vat}', formatPercent(locale, 0.19)),
        );
      },
    );
  });

  it('no longer shows the old prices', () => {
    renderIn(locale);
    const dialog = screen.getByRole('dialog');
    // The old dialog printed `toFixed(3)` beside the currency, in every locale.
    for (const old of [15.5, 30.5, 15.5 * 12, 30.5 * 12]) {
      expect(dialog.textContent).not.toContain(old.toFixed(3));
      expect(dialog.textContent).not.toContain(money(old));
    }
  });
});

describe('subscribing', () => {
  it.each([
    ['standard', 'monthly'],
    ['pro', 'yearly'],
  ] as const)('asks the server to start %s / %s for this point', (tier, cycle) => {
    jest.mocked(subscriptionService.initiatePayment).mockReturnValue(new Promise(() => undefined));
    renderIn('en');
    if (cycle === 'yearly')
      fireEvent.click(screen.getByRole('button', { name: en.subscription.yearly }));

    const card = within(cardOf(tier === 'standard' ? 'Standard' : 'Pro'));
    fireEvent.click(card.getByRole('button', { name: en.subscription.subscribe }));

    expect(subscriptionService.initiatePayment).toHaveBeenCalledWith(tier, cycle, 'est-1');
  });
});
