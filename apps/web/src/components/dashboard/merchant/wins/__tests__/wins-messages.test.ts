import { createTranslator, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

/**
 * Every My wins string formats in en, fr and ar for each plural form the
 * page can hit (Arabic has zero / one / two / few / many / other), so a
 * broken `#` or plural block fails here instead of on one merchant's screen.
 * The used-keys checks prove the keys exist; they do not parse ICU.
 */

const LOCALES = { en, fr, ar } as const;
const COUNTS = [0, 1, 2, 3, 11, 100];

function leafKeys(node: unknown, prefix = ''): string[] {
  if (typeof node === 'string') {
    return [prefix];
  }
  return Object.entries(node as Record<string, unknown>).flatMap(([key, value]) =>
    leafKeys(value, prefix ? `${prefix}.${key}` : key),
  );
}

describe.each(Object.keys(LOCALES) as Array<keyof typeof LOCALES>)('My wins copy in %s', locale => {
  const messages = LOCALES[locale];
  const errors: IntlError[] = [];
  const t = createTranslator({
    locale,
    messages,
    namespace: 'dashboard.merchantWins',
    onError: error => errors.push(error),
  });
  const keys = leafKeys(messages.dashboard.merchantWins);

  it('has the same keys as English', () => {
    expect(keys.sort()).toEqual(leafKeys(en.dashboard.merchantWins).sort());
  });

  it.each(COUNTS)('formats every string with count %i, leaving no placeholder', count => {
    for (const key of keys) {
      const text = (t as unknown as (k: string, v: Record<string, unknown>) => string)(key, {
        count,
        bags: count,
        percent: count,
        name: 'Boulangerie',
        tier: 'Legend',
        item: 'shirt',
        zero: 'TND 0.000',
        average: '4.5',
      });

      expect({ key, text }).toEqual({ key, text: expect.not.stringMatching(/[{}]/) });
    }
    expect(errors).toEqual([]);
  });
});
