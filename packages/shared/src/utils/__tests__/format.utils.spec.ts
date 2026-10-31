import { formatCurrency, formatOfferPrice } from '../format.utils';
import { OFFER_PRICE_CASES } from '../offer-price-cases';

/**
 * Intl output is ICU-versioned: separators are non-breaking or narrow
 * non-breaking spaces, Arabic output carries invisible bidi marks, and older
 * ICU builds render Arabic with Arabic-Indic digits. `normalise` folds those
 * away so the assertions test the contract (currency, minor digits, sign,
 * grouping) rather than one ICU build's glyphs.
 */
const normalise = (s: string): string =>
  s
    .replace(/[  ]/g, ' ')
    .replace(/[‎‏؜]/g, '')
    .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
    .replace(/٫/g, '.')
    .replace(/٬/g, ',')
    .replace(/−/g, '-')
    .trim();

const fmt = (...args: Parameters<typeof formatCurrency>): string =>
  normalise(formatCurrency(...args));

describe('formatCurrency', () => {
  describe('currency', () => {
    it('defaults to TND', () => {
      expect(formatCurrency(12.5, undefined, 'en')).toBe(formatCurrency(12.5, 'TND', 'en'));
      expect(fmt(12.5, undefined, 'en')).toBe('TND 12.500');
    });

    it('shows TND to the millime (three decimals)', () => {
      expect(fmt(12.5, 'TND', 'en')).toBe('TND 12.500');
      expect(fmt(1234567.8915, 'TND', 'en')).toBe('TND 1,234,567.892');
    });

    it('rounds below a millime half-up', () => {
      expect(fmt(0.0005, 'TND', 'en')).toBe('TND 0.001');
      expect(fmt(0.0004, 'TND', 'en')).toBe('TND 0.000');
    });

    it('takes the minor digits from the explicit currency, not from TND', () => {
      expect(fmt(12.5, 'EUR', 'fr-FR')).toBe('12,50 €');
      expect(fmt(12.5, 'USD', 'en')).toBe('$12.50');
    });

    it('accepts a lower-case currency code', () => {
      expect(formatCurrency(12.5, 'tnd', 'en')).toBe(formatCurrency(12.5, 'TND', 'en'));
    });

    it('throws a RangeError for an invalid currency code, so callers must pass a real one', () => {
      expect(() => formatCurrency(1, 'XX', 'en')).toThrow(RangeError);
    });
  });

  describe('locale', () => {
    it('en puts the code before the amount with a dot decimal', () => {
      expect(fmt(12.5, 'TND', 'en')).toBe('TND 12.500');
    });

    it('fr puts the code after the amount with a comma decimal and space grouping', () => {
      expect(fmt(12.5, 'TND', 'fr')).toBe('12,500 TND');
      expect(fmt(1234567.8915, 'TND', 'fr')).toBe('1 234 567,892 TND');
    });

    it('ar renders the Arabic dinar symbol and all three millime digits', () => {
      const out = fmt(12.5, 'TND', 'ar');
      expect(out).toContain('د.ت');
      expect(out).toMatch(/12[.,]500/);
      expect(out).not.toContain('TND');
    });

    it('ar-TN renders the same amount with the Arabic dinar symbol', () => {
      const out = fmt(12.5, 'TND', 'ar-TN');
      expect(out).toContain('د.ت');
      expect(out).toMatch(/12[.,]500/);
    });

    it('uses the runtime default locale when none is given', () => {
      const runtimeLocale = new Intl.NumberFormat().resolvedOptions().locale;
      expect(formatCurrency(12.5)).toBe(formatCurrency(12.5, 'TND', runtimeLocale));
    });

    it('throws a RangeError for a malformed locale tag', () => {
      expect(() => formatCurrency(1, 'TND', 'zz-invalid-!!')).toThrow(RangeError);
    });
  });

  describe('amount', () => {
    it.each(['en', 'fr', 'ar'])('formats zero without a sign (%s)', locale => {
      const out = fmt(0, 'TND', locale);
      expect(out).toMatch(/0[.,]000/);
      expect(out).not.toContain('-');
    });

    it.each(['en', 'fr', 'ar'])('marks a negative amount with a minus sign (%s)', locale => {
      const out = fmt(-12.5, 'TND', locale);
      expect(out).toContain('-');
      expect(out).toMatch(/12[.,]500/);
    });

    it('en places the minus before the currency code', () => {
      expect(fmt(-12.5, 'TND', 'en')).toBe('-TND 12.500');
    });

    it('renders negative zero with a minus sign', () => {
      // Current behaviour (Intl signDisplay "auto"): a computed -0, e.g. from
      // a refund subtraction, shows as "-TND 0.000". No guard in this helper.
      expect(fmt(-0, 'TND', 'en')).toBe('-TND 0.000');
    });

    it('passes NaN and Infinity straight through to the output', () => {
      // Current behaviour: no guard, so a NaN amount reaches the user as text.
      expect(fmt(Number.NaN, 'TND', 'en')).toContain('NaN');
      expect(fmt(Number.POSITIVE_INFINITY, 'TND', 'en')).toContain('∞');
    });
  });
});

describe('formatOfferPrice', () => {
  it.each(OFFER_PRICE_CASES)(
    'prints $amount $currency as the push and OfferDetails do: $printed',
    ({ amount, currency, printed }) => {
      expect(formatOfferPrice(amount, currency)).toBe(printed);
    },
  );

  it.each([
    [1000, 'TND', '1000.00 TND'],
    [3.1, 'EUR', '3.10 EUR'],
  ])('prints %p %s as OfferDetails does: %s', (amount, currency, printed) => {
    expect(formatOfferPrice(amount, currency)).toBe(printed);
  });
});
