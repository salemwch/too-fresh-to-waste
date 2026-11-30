/**
 * ImpactStatsRow - bags saved, CO2 avoided and water saved.
 *
 * The unit under each number is a plural of that number: "bags" and "saved"
 * agree with the bag count, "liters" with the litres. Arabic has separate forms
 * for two, 3-10 and 11-99, so a count that never reaches `t()` (or the wrong
 * count) shows the wrong word under the right number. Each case picks a count
 * whose Arabic form differs from its neighbours.
 *
 * Litres are bags x the shared factor (`IMPACT_PER_BAG`, 190 L), so their
 * plural follows n % 100 of that product: 9 bags -> 1710 L (few), 1 bag ->
 * 190 L (many).
 */
import { IMPACT_PER_BAG } from '@foodwaste/shared';
import { render } from '@testing-library/react-native';
import React from 'react';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import fr from '@/i18n/locales/fr.json';

import { ImpactStatsRow } from '../ImpactStatsRow';

jest.mock('@/design-system/components/atoms', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Text: ({ children }: { children?: unknown }) =>
      mockReact.createElement(mockRN.Text, null, children as React.ReactNode),
  };
});

const I = ar.loyalty.impact;
const RAW_KEY = /^loyalty\.[A-Za-z_.]+$/u;

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('in ar, the bags card', () => {
  it.each([
    [2, I.bags_two, I.bagsSaved_two],
    [3, I.bags_few, I.bagsSaved_few],
    [11, I.bags_many, I.bagsSaved_many],
  ])('labels %i bags in their own form', async (bags, label, sublabel) => {
    await i18n.changeLanguage('ar');

    const { getByText, queryByText } = render(<ImpactStatsRow totalBagsSaved={bags} />);

    expect(getByText(String(bags))).toBeTruthy();
    expect(getByText(label)).toBeTruthy();
    expect(getByText(sublabel)).toBeTruthy();
    expect(queryByText(RAW_KEY)).toBeNull();
  });
});

describe('in ar, the water card', () => {
  it.each([
    [9, 1710, I.liters_few],
    [1, 190, I.liters_many],
  ])('labels the litres from %i bags (%i L) in their own form', async (bags, _litres, label) => {
    await i18n.changeLanguage('ar');

    const { getByText, queryByText } = render(<ImpactStatsRow totalBagsSaved={bags} />);

    expect(getByText(label)).toBeTruthy();
    expect(getByText(I.water)).toBeTruthy();
    expect(queryByText(RAW_KEY)).toBeNull();
  });
});

// Written out rather than computed with Intl, which is what the card uses.
describe('the water figure', () => {
  it.each([
    ['en', '1.7K'],
    ['fr', '1,7 k'],
    ['ar', '1.7 ألف'],
  ])('is written the %s way', async (language, figure) => {
    await i18n.changeLanguage(language);

    const { getByText } = render(<ImpactStatsRow totalBagsSaved={9} />);

    expect(getByText(figure)).toBeTruthy();
  });

  it('stays a plain number under a thousand', () => {
    const { getByText } = render(<ImpactStatsRow totalBagsSaved={1} />);

    expect(getByText('190')).toBeTruthy();
  });

  it('uses the factors the website and the store reports use', () => {
    const { getByText } = render(<ImpactStatsRow totalBagsSaved={2} />);

    expect(getByText(String(Math.round(2 * IMPACT_PER_BAG.waterLitres)))).toBeTruthy();
    expect(getByText(String(Math.round(2 * IMPACT_PER_BAG.co2Kg)))).toBeTruthy();
  });
});

// One bag is singular in French and every other count plural; the bag count
// and the litre count (190) fall on different sides of that line.
it('in fr, agrees each unit with its own number', async () => {
  await i18n.changeLanguage('fr');

  const { getByText } = render(<ImpactStatsRow totalBagsSaved={1} />);

  expect(getByText(fr.loyalty.impact.bags_one)).toBeTruthy();
  expect(getByText(fr.loyalty.impact.bagsSaved_one)).toBeTruthy();
  expect(getByText(fr.loyalty.impact.liters_other)).toBeTruthy();
});

// The account's own impact (`GET /loyalty/account` `impact`): the stored
// impact of the lines of their fulfilled orders. 4 average bags would read
// 10 kg and 760 L; these are what the orders recorded.
describe("with the account's impact", () => {
  const impact = { foodKg: 3.4, co2Kg: 8.4, waterLitres: 646 };

  it('shows the CO2 and water of the stored order lines, not bags x the average bag', () => {
    const { getByText, queryByText } = render(
      <ImpactStatsRow totalBagsSaved={4} impact={impact} />,
    );

    expect(getByText('4')).toBeTruthy();
    expect(getByText('8')).toBeTruthy();
    expect(getByText('646')).toBeTruthy();
    expect(queryByText('10')).toBeNull();
    expect(queryByText('760')).toBeNull();
  });

  it('shows zero for an account whose orders recorded no food yet', () => {
    const { getAllByText } = render(
      <ImpactStatsRow totalBagsSaved={0} impact={{ foodKg: 0, co2Kg: 0, waterLitres: 0 }} />,
    );

    expect(getAllByText('0')).toHaveLength(3);
  });

  it.each<[string, unknown, unknown]>([
    ['missing', undefined, undefined],
    ['text', '8.4', '646'],
    ['NaN', Number.NaN, Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY, null],
  ])(
    'falls back to the per-bag estimate for a figure that is %s, and never shows NaN',
    (_l, co2, water) => {
      const broken = { foodKg: 3.4, co2Kg: co2, waterLitres: water } as unknown as typeof impact;
      const { getByText, queryByText } = render(
        <ImpactStatsRow totalBagsSaved={4} impact={broken} />,
      );

      expect(getByText(String(4 * IMPACT_PER_BAG.co2Kg))).toBeTruthy();
      expect(getByText(String(4 * IMPACT_PER_BAG.waterLitres))).toBeTruthy();
      expect(queryByText(/NaN|∞/u)).toBeNull();
    },
  );

  it('falls back for one figure only, keeping the other', () => {
    const partial = { foodKg: 3.4, co2Kg: 8.4 } as unknown as typeof impact;
    const { getByText } = render(<ImpactStatsRow totalBagsSaved={4} impact={partial} />);

    expect(getByText('8')).toBeTruthy();
    expect(getByText(String(4 * IMPACT_PER_BAG.waterLitres))).toBeTruthy();
  });
});
