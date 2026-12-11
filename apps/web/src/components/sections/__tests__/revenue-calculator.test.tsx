/**
 * The merchant revenue calculator on /marketplace-surprise-bag (2026-10-21),
 * rendered from the real locale files: translated in all three locales, with
 * the backend's per-bag impact figures, plural units, and a formula that
 * multiplies to the revenue printed above it.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import fr from '../../../messages/fr.json';
import { rangeFill } from '@/lib/range-fill';
import RevenueCalculator from '../RevenueCalculator';

// The real helper, wrapped so the tests can see which direction each locale asks
// for: jsdom drops gradient styles, so the rendered fill itself is not readable.
jest.mock('@/lib/range-fill', () => {
  const actual = jest.requireActual<typeof import('@/lib/range-fill')>('@/lib/range-fill');
  return { rangeFill: jest.fn(actual.rangeFill) };
});

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

const renderIn = (locale: Locale) =>
  render(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      <RevenueCalculator />
    </NextIntlClientProvider>,
  );

const slider = (locale: Locale, key: 'bagsPerDay' | 'productValue' | 'discount' | 'daysOpen') =>
  screen.getByRole('slider', { name: MESSAGES[locale].revenueCalculator[key] });

const setSlider = (el: HTMLElement, value: number) =>
  fireEvent.change(el, { target: { value: String(value) } });

/**
 * The impact tiles are a projection (bags not sold yet, x the per-bag
 * estimate), not real orders: the footnote under them must say so in each
 * locale. Every figure about real orders reads the stored order lines instead.
 */
const ESTIMATE_WORD: Record<Locale, string> = { en: 'Estimates', fr: 'Estimations', ar: 'تقديرات' };

describe.each(['en', 'fr', 'ar'] as const)('revenue calculator (%s)', locale => {
  const t = MESSAGES[locale].revenueCalculator;

  it('says under its impact figures that they are estimates', () => {
    renderIn(locale);
    expect(screen.getByText(t.footnote).textContent).toContain(ESTIMATE_WORD[locale]);
  });

  it('renders every label from the messages, no raw key', () => {
    const { container } = renderIn(locale);
    expect(container.textContent).not.toMatch(/revenueCalculator\.|units\./);
    expect(screen.getByText(t.footnote)).toBeInTheDocument();
    expect(screen.getByText(t.monthly)).toBeInTheDocument();
  });

  it('asks for the slider fill in the reading direction', () => {
    jest.mocked(rangeFill).mockClear();
    renderIn(locale);
    const rtl = jest.mocked(rangeFill).mock.calls.map(([, isRtl]) => isRtl);
    expect(rtl).toHaveLength(4);
    expect(new Set(rtl)).toEqual(new Set([locale === 'ar']));
  });
});

describe('revenue calculator figures (en)', () => {
  it('starts at 10 bags of 20 TND at 60% off for 25 days: 2,000 TND a month', () => {
    renderIn('en');
    expect(screen.getByText('2,000')).toBeInTheDocument();
    expect(screen.getByText('10 bags × 8 TND × 25 days')).toBeInTheDocument();
    expect(screen.getByText('24,000')).toBeInTheDocument();
  });

  it('uses the methodology per-bag impact: 2.5 kg CO2e and 190 L of water', () => {
    renderIn('en');
    // 10 bags x 25 days x 12 months = 3,000 bags a year.
    expect(screen.getByText('3,000')).toBeInTheDocument();
    expect(screen.getByText('7.5 t')).toBeInTheDocument(); // 3,000 x 2.5 kg
    expect(screen.getByText('570K L')).toBeInTheDocument(); // 3,000 x 190 L
  });

  it('keeps the formula equal to the revenue when the bag price has cents', () => {
    // 1 TND at 45% off is 0.55 TND: rounding the price to one decimal used to
    // print "0.6" beside a revenue computed from 0.55.
    renderIn('en');
    setSlider(slider('en', 'productValue'), 1);
    setSlider(slider('en', 'discount'), 45);
    setSlider(slider('en', 'daysOpen'), 10);
    expect(screen.getByText('10 bags × 0.55 TND × 10 days')).toBeInTheDocument();
    expect(screen.getByText('55')).toBeInTheDocument();
  });

  it('says "1 bag", not "1 bags"', () => {
    renderIn('en');
    setSlider(slider('en', 'bagsPerDay'), 1);
    expect(screen.getByText('1 bag × 8 TND × 25 days')).toBeInTheDocument();
  });
});

describe('revenue calculator units in French and Arabic', () => {
  it('French sets a narrow no-break space before the percent sign', () => {
    const { container } = renderIn('fr');
    const units = Array.from(container.querySelectorAll('span'), el => el.textContent);
    // Built from its code point: a literal would be invisible in review.
    const narrowNoBreakSpace = String.fromCharCode(0x202f);
    expect(units).toContain(narrowNoBreakSpace + '%');
  });

  it('Arabic uses the plural each count takes', () => {
    renderIn('ar');
    setSlider(slider('ar', 'bagsPerDay'), 11);
    setSlider(slider('ar', 'daysOpen'), 10);
    // 3 to 10 takes أيام, 11 to 99 takes the singular accusative كيسًا.
    expect(screen.getByText(/11 كيسًا × .* × 10 أيام/)).toBeInTheDocument();
  });
});

describe('the slider fill', () => {
  // The real implementation (the mock above only wraps it).
  it('starts from the left, where a left-to-right range starts', () => {
    expect(rangeFill(25, false)).toMatch(
      /^linear-gradient\(to right, hsl\(var\(--secondary\)\) 0%, hsl\(var\(--secondary\)\) 25%/,
    );
  });

  it('starts from the right in Arabic, where the range starts', () => {
    expect(rangeFill(25, true)).toMatch(
      /^linear-gradient\(to left, hsl\(var\(--secondary\)\) 0%, hsl\(var\(--secondary\)\) 25%/,
    );
  });
});
