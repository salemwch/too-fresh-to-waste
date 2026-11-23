/**
 * /esg carried three kinds of defect that no type-check or build could see, and
 * each one has a guard here because each one is a string in a file.
 *
 *  1. A claim that contradicted our own code. This page said a rescued bag
 *     avoids ~2.5 kg CO₂ while /companies said 5.25 kg. Two pages, one bag,
 *     two numbers, and nothing anywhere objected. Since 2026-11-23 every page
 *     states `IMPACT_PER_BAG` (packages/shared, FAO 2013: 1 kg x 2.5 kg
 *     CO₂e/kg), checked across the site in `i18n/impact-methodology-copy.test.ts`.
 *
 *  2. Regulatory dates that Omnibus I falsified in March 2026 while the page
 *     sat unchanged. These cannot be asserted as "correct" by a test, so what
 *     is pinned is that the specific falsified strings do not come back.
 *
 *  3. Tailwind classes that render nothing. The opacity scale runs in steps of
 *     five, so `bg-white/8` emits no rule at all and the element has no
 *     background. There were 23 on this page. The build stays green because a
 *     missing utility is not an error - it is silence.
 *
 * The copy has since moved into `messages/{en,fr,ar}.json`, so the claim checks
 * now run against all three locales rather than the component. That is strictly
 * better: a figure can now drift in the French page alone, which is exactly the
 * failure a single-language check would miss.
 *
 * These are source-text assertions, which normally prove very little. They are
 * the right tool for exactly this: the defect *is* the text, and there is no
 * behaviour to execute. Nothing here is claimed to test rendering.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { IMPACT_PER_BAG } from '@foodwaste/shared';

import ar from '../../messages/ar.json';
import en from '../../messages/en.json';
import fr from '../../messages/fr.json';

const PAGE = join(process.cwd(), 'src/app/[locale]/(marketing)/esg/page.tsx');
const src = readFileSync(PAGE, 'utf8');

const LOCALES = [
  ['en', en],
  ['fr', fr],
  ['ar', ar],
] as const;

/** Everything the page renders in a given locale, flattened for text sweeps. */
const esgTextOf = (messages: unknown) => JSON.stringify((messages as { esg: unknown }).esg);

describe.each(LOCALES)('per-bag impact agrees with the methodology - %s', (_l, messages) => {
  // French writes 2,5 - the decimal comma is a locale convention, not a
  // different number, so both spellings are accepted and nothing else is.
  const figure = String(IMPACT_PER_BAG.co2Kg).replace('.', '[.,]');

  it('states the figure the methodology produces', () => {
    expect(esgTextOf(messages)).toMatch(new RegExp(`(^|[^.,\\d])${figure} (kg|كغ) CO₂e`));
  });

  it('no longer states the 1.5 kg x 3.5 figure', () => {
    expect(esgTextOf(messages)).not.toMatch(/5[.,]25|3[.,]5 (kg|كغ) CO₂e/);
  });
});

describe.each(LOCALES)('claims falsified by Omnibus I do not return - %s', (_l, messages) => {
  it.each([
    ['CSDDD transposition, moved to 2028', 'Transposition by 2026'],
    ['the CSRD population, cut by roughly 90%', 'Over 50,000 EU companies'],
    ['the unsupported CBAM cost figure', '€50B'],
  ])('does not claim %s', (_what, phrase) => {
    expect(esgTextOf(messages)).not.toContain(phrase);
  });

  it('gives CSDDD its post-Omnibus application date', () => {
    expect(esgTextOf(messages)).toMatch(/2029/);
  });

  it('states the CBAM de minimis, which exempts most smaller exporters', () => {
    expect(esgTextOf(messages)).toMatch(/50/);
    expect(esgTextOf(messages)).toMatch(/minimis|طنًا/);
  });
});

describe.each(LOCALES)('unsupported figures removed rather than reworded - %s', (_l, messages) => {
  it.each([
    ['the 73% export share, which is about 70%', /73\s*%/],
    ['an operating-cost saving range with no source', /10.20% within three years/],
    ['SFDR moving trillions by itself', /pushing trillions/],
  ])('does not carry %s', (_what, pattern) => {
    expect(esgTextOf(messages)).not.toMatch(pattern);
  });
});

describe('Tailwind classes that would render nothing', () => {
  /**
   * Resolved from tailwindcss/defaultConfig, not assumed:
   * 0 5 10 15 20 25 30 35 40 45 50 55 60 65 70 75 80 85 90 95 100.
   * A modifier off that scale and not bracketed produces no CSS rule.
   */
  const OPACITY_STEP = 5;

  const modifiers = [...src.matchAll(/\b[a-z-]+-[a-zA-Z0-9-]+\/(\d+)\b/g)].map(m => ({
    cls: m[0],
    value: Number(m[1]),
  }));

  it('finds opacity modifiers to check, so this suite is not vacuous', () => {
    expect(modifiers.length).toBeGreaterThan(20);
  });

  it('uses only modifiers Tailwind will emit a rule for', () => {
    const dead = modifiers.filter(m => m.value % OPACITY_STEP !== 0).map(m => m.cls);
    expect(dead).toEqual([]);
  });
});

describe('contrast: accents stay on the ground they were measured for', () => {
  /**
   * brand-green is 5.11 on white and 4.65 on cream, and 2.08 on the dark teal -
   * invisible. secondary-light is 6.33 on the dark teal. Coral fails every
   * light surface (2.55 / 2.32) and is reserved for destructive states, of
   * which this page has none.
   */
  it('uses no coral anywhere on the page', () => {
    expect(src).not.toContain('brand-coral');
  });

  it('puts no brand-green inside the two dark-ground sections', () => {
    const darkSections = [...src.matchAll(/<section[^>]*bg-primary-500[^>]*>/g)].map(m => m.index);
    expect(darkSections.length).toBeGreaterThan(0);

    for (const start of darkSections) {
      const end = src.indexOf('</section>', start ?? 0);
      const body = src.slice(start ?? 0, end);
      expect(body).not.toContain('text-brand-green');
    }
  });

  it.each([
    ['text-primary-500/45', 2.39],
    ['text-primary-500/55', 3.03],
    ['text-primary-500/60', 3.42],
    ['text-white/55', 4.46],
  ])('does not use %s, which measures %s against its ground', (cls, _ratio) => {
    expect(src).not.toContain(cls);
  });
});

describe('house rules', () => {
  it('uses no raw hex values', () => {
    expect(src.match(/#[0-9a-fA-F]{6}\b/g) ?? []).toEqual([]);
  });

  it.each(LOCALES)('uses no em dash in the %s copy', (_l, messages) => {
    expect(esgTextOf(messages)).not.toMatch(/—/);
  });
});
