/**
 * The marketing pages promise everyone below the grand prize "a discount of
 * 10% or more". Each season sets its own percent, so the only number that copy
 * may state is the floor every season is held to: `MIN_SEASON_DISCOUNT_PERCENT`,
 * which the backend enforces on create and update. The pages read these strings
 * with `t.raw()`, so the number cannot be interpolated; this test is what keeps
 * the copy and the rule from drifting apart. Owner decision 2026-10-25: no fixed
 * season percent in the apps, only the floor.
 */

import { MIN_SEASON_DISCOUNT_PERCENT } from '@foodwaste/shared';

import ar from '../../messages/ar.json';
import en from '../../messages/en.json';
import fr from '../../messages/fr.json';

const LOCALES = [
  ['en', en],
  ['fr', fr],
  ['ar', ar],
] as const;

/** "N% or more" in each locale's wording; N is the first group. */
const FLOOR_CLAIM: Record<(typeof LOCALES)[number][0], RegExp> = {
  en: /(\d+)\s?%\s+or more/i,
  fr: /(\d+)\s?%\s+ou plus/i,
  ar: /(\d+)\s?%\s+أو أكثر/,
};

function strings(node: unknown, path: string, out: Array<[string, string]>): void {
  if (typeof node === 'string') {
    out.push([path, node]);
  } else if (node !== null && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      strings(value, path === '' ? key : `${path}.${key}`, out);
    }
  }
}

describe.each(LOCALES)('season discount floor in %s copy', (locale, messages) => {
  const claims: Array<[string, number]> = [];
  const all: Array<[string, string]> = [];
  strings(messages, '', all);
  for (const [path, text] of all) {
    const match = FLOOR_CLAIM[locale].exec(text);
    if (match?.[1] !== undefined) claims.push([path, Number(match[1])]);
  }

  it('has the floor claims the marketing pages render', () => {
    const paths = claims.map(([path]) => path);
    expect(paths).toEqual(
      expect.arrayContaining(['howToCollect.steps.6.bullets.3', 'consumer.ticker.8']),
    );
  });

  it.each(claims)('%s states the enforced floor', (_path, percent) => {
    expect(percent).toBe(MIN_SEASON_DISCOUNT_PERCENT);
  });
});
