/**
 * RecentActivityList - the last points transactions on the loyalty screen.
 *
 * Each row's label was the backend's English `reason`, so French and Arabic
 * readers read English. A row with a known `reasonCode` now shows a label in
 * the reader's language, built from its `reasonParams`. A row with no code
 * (stored before codes existed), a code this build does not know (a newer
 * backend), or free text a person typed (admin points, a donor's message)
 * shows `reason` as stored.
 *
 * Bag counts are plurals. Arabic has separate forms for one, two, 3-10 and
 * 11-99, and the one and two forms carry no number at all, so a count that
 * never reaches `t()` cannot produce them. Each case picks a count whose form
 * differs from its neighbours.
 */
import { render } from '@testing-library/react-native';
import React from 'react';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';

import { REASON_LABELS, RecentActivityList } from '../RecentActivityList';

import type { PointTransaction } from '../../types/loyalty.types';

jest.mock('@/design-system/components/atoms', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Text: ({ children }: { children?: unknown }) =>
      mockReact.createElement(mockRN.Text, null, children as React.ReactNode),
    Card: ({ children }: { children?: unknown }) =>
      mockReact.createElement(mockRN.View, null, children as React.ReactNode),
    Icon: () => null,
  };
});

const LOCALES = { en, fr, ar } as const;
type Locale = keyof typeof LOCALES;
type Activity = Record<string, string>;

const RAW_KEY = /^loyalty\.[A-Za-z_.]+$/u;

const activity = (locale: Locale): Activity =>
  (LOCALES[locale].loyalty as unknown as { activity: Activity }).activity;

/** `{{name}}` replaced by its value, as i18next interpolates. */
const fill = (template: string | undefined, values: Record<string, number> = {}): string => {
  if (template === undefined) throw new Error('missing translation in the locale file');
  return template.replace(/\{\{(\w+)\}\}/gu, (_whole, name: string) => String(values[name]));
};

const tx = (fields: Partial<PointTransaction>): PointTransaction => ({
  amount: 10,
  type: 'earned',
  reason: 'Order pickup completed - 1 bag(s)',
  createdAt: new Date().toISOString(),
  ...fields,
});

const renderRow = (row: PointTransaction) => render(<RecentActivityList transactions={[row]} />);

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe.each(['en', 'fr', 'ar'] as const)('in %s', locale => {
  const A = activity(locale);

  beforeEach(async () => {
    await i18n.changeLanguage(locale);
  });

  // The stored text differs from every label on purpose, so English proves the
  // label came from the key too (the backend's English and en.json can match).
  it.each([
    ['WELCOME_BONUS', 'welcomeBonus'],
    ['REFERRAL_BONUS', 'referralBonus'],
    ['REVIEW_SUBMITTED', 'reviewSubmitted'],
    ['SOCIAL_VIDEO', 'socialVideo'],
    ['SOCIAL_PHOTO', 'socialPhoto'],
    ['DONATION', 'donation'],
  ])('labels %s from its key', (reasonCode, key) => {
    const reason = `stored English for ${reasonCode}`;

    const { getByText, queryByText } = renderRow(tx({ reasonCode, reason }));

    expect(getByText(fill(A[key]))).toBeTruthy();
    expect(queryByText(reason)).toBeNull();
    expect(queryByText(RAW_KEY)).toBeNull();
  });

  it('labels the login streak with the day reached', () => {
    const { getByText, queryByText } = renderRow(
      tx({
        reasonCode: 'DAILY_LOGIN_STREAK',
        reason: 'Daily login streak - Day 5',
        reasonParams: { day: 5 },
      }),
    );

    expect(getByText(fill(A['dailyLoginStreak'], { day: 5 }))).toBeTruthy();
    expect(queryByText('Daily login streak - Day 5')).toBeNull();
  });

  it.each([
    ['FRIEND_REFERRAL', 'friendReferral'],
    ['BUSINESS_REFERRAL', 'businessReferral'],
    ['PURCHASE_STREAK', 'purchaseStreak'],
    ['ORDER_PICKUP', 'orderPickup'],
    ['ORDER_DELIVERY', 'orderDelivery'],
  ])('labels %s with its bag count, never the stored English', (reasonCode, key) => {
    const form = new Intl.PluralRules(locale).select(3);
    const reason = `stored English for ${reasonCode}`;

    const { getByText, queryByText } = renderRow(
      tx({ reasonCode, reason, reasonParams: { bags: 3, days: 15 } }),
    );

    expect(getByText(fill(A[`${key}_${form}`], { count: 3 }))).toBeTruthy();
    expect(queryByText(reason)).toBeNull();
    expect(queryByText(RAW_KEY)).toBeNull();
  });

  it.each([
    ['FRIEND_FIRST_ORDERS', 'friendFirstOrders'],
    ['INVITE_FIRST_ORDERS', 'inviteFirstOrders'],
    ['SHOP_FIRST_SALES', 'shopFirstSales'],
  ])('labels the referral payout %s with its order count', (reasonCode, key) => {
    const orders = reasonCode === 'SHOP_FIRST_SALES' ? 5 : 2;
    const form = new Intl.PluralRules(locale).select(orders);
    const reason = `stored English for ${reasonCode}`;

    const { getByText, queryByText } = renderRow(
      tx({ reasonCode, reason, reasonParams: { orders } }),
    );

    expect(getByText(fill(A[`${key}_${form}`], { count: orders }))).toBeTruthy();
    expect(queryByText(reason)).toBeNull();
    expect(queryByText(RAW_KEY)).toBeNull();
  });

  it('shows a referral payout without its order count as stored', () => {
    const reason = 'A friend you invited completed 2 orders';

    const { getByText } = renderRow(
      tx({ reasonCode: 'FRIEND_FIRST_ORDERS', reason, reasonParams: { bags: 2 } }),
    );

    expect(getByText(reason)).toBeTruthy();
  });

  it('shows a row stored before codes existed as stored', () => {
    const { getByText } = renderRow(tx({ reason: 'Order pickup completed - 2 bag(s)' }));

    expect(getByText('Order pickup completed - 2 bag(s)')).toBeTruthy();
  });

  it('shows a code this build does not know as stored', () => {
    const { getByText, queryByText } = renderRow(
      tx({ reasonCode: 'SEASON_PRIZE', reason: 'Season prize', reasonParams: { bags: 3 } }),
    );

    expect(getByText('Season prize')).toBeTruthy();
    expect(queryByText(RAW_KEY)).toBeNull();
  });

  it.each([
    ['admin points', 'ADMIN_ADJUSTMENT', 'earned', 'Geste commercial - retrait en retard'],
    ["a donor's message", 'DONATION_MESSAGE', 'donated', 'Pour les familles de Sfax'],
  ] as const)('shows %s as typed', (_label, reasonCode, type, reason) => {
    const { getByText } = renderRow(tx({ reasonCode, type, reason }));

    expect(getByText(reason)).toBeTruthy();
  });

  it.each([
    ['a pickup without its bag count', 'ORDER_PICKUP', {}],
    ['a login streak without its day', 'DAILY_LOGIN_STREAK', undefined],
  ])('shows %s as stored rather than a hole in the label', (_label, reasonCode, reasonParams) => {
    const reason = 'stored English, params lost';

    const { getByText, queryByText } = renderRow(
      tx({ reasonCode, reason, ...(reasonParams ? { reasonParams } : {}) }),
    );

    expect(getByText(reason)).toBeTruthy();
    expect(queryByText(/undefined|NaN|\{\{/u)).toBeNull();
  });
});

describe.each([
  ['pickup', 'ORDER_PICKUP', 'orderPickup', 'Order pickup completed'],
  ['delivery', 'ORDER_DELIVERY', 'orderDelivery', 'Order delivered'],
] as const)('%s bag counts take their own plural form', (_label, reasonCode, key, english) => {
  it.each([
    ['en', 1, 'one'],
    ['en', 3, 'other'],
    ['fr', 1, 'one'],
    ['fr', 3, 'other'],
    ['ar', 1, 'one'],
    ['ar', 2, 'two'],
    ['ar', 3, 'few'],
    ['ar', 11, 'many'],
  ] as const)('in %s, %i bag(s) read the %s form', async (locale, bags, form) => {
    await i18n.changeLanguage(locale);
    const label = fill(activity(locale)[`${key}_${form}`], { count: bags });

    const { getByText } = renderRow(
      tx({ reasonCode, reason: `${english} - ${bags} bag(s)`, reasonParams: { bags } }),
    );

    expect(getByText(label)).toBeTruthy();
  });

  it('gives Arabic one and two bags their own words, with no number', () => {
    const A = activity('ar');

    expect(A[`${key}_one`]).not.toMatch(/\{\{count\}\}/u);
    expect(A[`${key}_two`]).not.toMatch(/\{\{count\}\}/u);
    expect(
      new Set([1, 2, 3, 11].map(n => A[`${key}_${new Intl.PluralRules('ar').select(n)}`])).size,
    ).toBe(4);
  });
});

/**
 * The checks above read keys by name, so a code added later with a label
 * missing a plural form, or written as one plain string, would pass them. This
 * walks the label table itself: every count label needs each form its locale's
 * CLDR rules can pick, every other label one plain string.
 */
describe('every reason label is complete in every locale', () => {
  /** Between them these reach every CLDR plural category of en, fr and ar. */
  const PLURAL_SAMPLES = [0, 1, 2, 3, 11, 100, 1_000_000];
  const PREFIX = 'loyalty.activity.';

  const labels = Object.entries(REASON_LABELS).flatMap(([code, { labelKey, param }]) =>
    labelKey === null ? [] : [{ code, labelKey, param }],
  );
  // `bags` and `orders` are plural counts; `day` is interpolated into one plain string.
  const counted = labels.filter(label => label.param === 'bags' || label.param === 'orders');
  const plain = labels.filter(label => label.param === undefined || label.param === 'day');

  it('lives where these checks read', () => {
    expect(labels.filter(label => !label.labelKey.startsWith(PREFIX))).toEqual([]);
    expect(counted.length).toBeGreaterThan(0);
    expect(plain.length).toBeGreaterThan(0);
  });

  describe.each(['en', 'fr', 'ar'] as const)('in %s', locale => {
    const A = activity(locale);
    const forms = [...new Set(PLURAL_SAMPLES.map(n => new Intl.PluralRules(locale).select(n)))];

    it.each(counted)('$code has every plural form a count can pick', ({ labelKey }) => {
      const leaf = labelKey.slice(PREFIX.length);

      expect(forms.filter(form => typeof A[`${leaf}_${form}`] !== 'string')).toEqual([]);
    });

    it.each(plain)('$code has its label', ({ labelKey }) => {
      expect(typeof A[labelKey.slice(PREFIX.length)]).toBe('string');
    });
  });
});
