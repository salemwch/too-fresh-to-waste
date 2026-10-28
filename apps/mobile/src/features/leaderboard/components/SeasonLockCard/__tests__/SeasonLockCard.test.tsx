/**
 * SeasonLockCard - "Lock in your spot" (concept D).
 *
 * Every number on the card is the server's: the season's bag minimum, the bags
 * saved, the rank. The card only picks the sentence, so each of its five states
 * is driven here from a progress the endpoint can send, plus the three states
 * with no progress at all (loading, failed, no season).
 */
import { fireEvent, render as renderUnthemed } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';

import { SeasonLockCard } from '../SeasonLockCard';

import type { SeasonProgress } from '../../../services/seasonProgressService';

/** The Text atom reads the theme, so every render here gets the provider. */
const ThemeWrapper = ({ children }: { children: React.ReactNode }) => (
  <ThemeProvider defaultTheme='light'>{children}</ThemeProvider>
);
const render: typeof renderUnthemed = (ui, options) =>
  renderUnthemed(ui, { wrapper: ThemeWrapper, ...options });

// The real Text atom: it is what sets each role's type.
jest.mock('@/design-system/components/atoms', () => ({
  Icon: () => null,
  Text: jest.requireActual<typeof import('@/design-system/components/atoms/Text')>(
    '@/design-system/components/atoms/Text',
  ).Text,
}));

const L = en.leaderboard;
const fill = (template: string, values: Record<string, string | number>): string =>
  Object.entries(values).reduce(
    (out, [key, value]) => out.replace(`{{${key}}}`, String(value)),
    template,
  );

const DAY_MS = 86_400_000;

const progress = (over: Partial<SeasonProgress> = {}): SeasonProgress => ({
  cycleId: 'c1',
  startsAt: new Date(Date.now() - 20 * DAY_MS).toISOString(),
  // Half a day past 10 days, so the rounding is never on a boundary.
  endsAt: new Date(Date.now() + 10.5 * DAY_MS).toISOString(),
  minimumBags: 18,
  recipientCount: 3,
  discountPercent: 10,
  bagsThisSeason: 12,
  bagsToQualify: 6,
  qualified: false,
  rank: 2,
  prizeNow: false,
  winsOnceQualified: true,
  lockedInSeen: false,
  ...over,
});

const renderCard = (
  value: SeasonProgress | null | undefined,
  state: { isLoading?: boolean; isError?: boolean } = {},
) => {
  const onRetry = jest.fn();
  const onFindBag = jest.fn();
  const screen = render(
    <SeasonLockCard
      progress={value}
      isLoading={state.isLoading ?? false}
      isError={state.isError ?? false}
      onRetry={onRetry}
      onFindBag={onFindBag}
    />,
  );
  return { ...screen, onRetry, onFindBag };
};

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('SeasonLockCard - with no progress', () => {
  it('draws a placeholder while loading', () => {
    expect(
      renderCard(undefined, { isLoading: true }).getByTestId('season-lock-loading'),
    ).toBeTruthy();
  });

  it('offers a retry after a failure, and retries on a tap', () => {
    const { getByText, onRetry } = renderCard(undefined, { isError: true });

    fireEvent.press(getByText(L.lockLoadError));

    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('renders nothing with no season in play (null), even after a failed refetch', () => {
    expect(renderCard(null, { isError: true }).toJSON()).toBeNull();
  });

  it('renders nothing when the query is idle (disabled, nothing loaded)', () => {
    expect(renderCard(undefined).toJSON()).toBeNull();
  });
});

describe('SeasonLockCard - the five states', () => {
  it.each<[string, Partial<SeasonProgress>, string, string]>([
    [
      'firstBag',
      { bagsThisSeason: 0, bagsToQualify: 18, rank: null, winsOnceQualified: null },
      L.lockTitleFirstBag,
      fill(L.lockBodyFirstBag_other, { count: 18 }),
    ],
    [
      'locked',
      { bagsThisSeason: 20, bagsToQualify: 0, qualified: true, prizeNow: true },
      L.lockTitleLocked,
      fill(L.lockBodyLocked, { rank: 2 }),
    ],
    [
      'qualified',
      { bagsThisSeason: 18, bagsToQualify: 0, qualified: true, rank: 9, winsOnceQualified: false },
      L.lockTitleQualified,
      fill(L.lockBodyQualified_other, { count: 3 }),
    ],
    [
      'inZone',
      {},
      fill(L.lockTitleInZone, { rank: 2 }),
      fill(L.lockBodyInZone_other, { count: 6 }),
    ],
    [
      'qualify',
      { rank: 14, winsOnceQualified: false },
      L.lockTitleQualify,
      fill(L.lockBodyQualify_other, { count: 6 }),
    ],
  ])('%s says its title and its body', (state, over, title, body) => {
    const { getByTestId, getByText } = renderCard(progress(over));

    expect(getByTestId(`season-lock-${state}`)).toBeTruthy();
    expect(getByText(title)).toBeTruthy();
    expect(getByText(body)).toBeTruthy();
  });

  it('uses the singular for the last bag', () => {
    const { getByText } = renderCard(progress({ bagsThisSeason: 17, bagsToQualify: 1 }));

    expect(getByText(fill(L.lockBodyInZone_one, { count: 1 }))).toBeTruthy();
  });

  it('never claims the prize zone while it is not known yet', () => {
    const { getByTestId, queryByText } = renderCard(progress({ winsOnceQualified: null }));

    expect(getByTestId('season-lock-qualify')).toBeTruthy();
    expect(queryByText(fill(L.lockTitleInZone, { rank: 2 }))).toBeNull();
  });
});

describe('SeasonLockCard - the meter, the days and the action', () => {
  it('reads the bags against the season minimum, to a screen reader too', () => {
    const { getByText, getByRole } = renderCard(progress());

    expect(getByText(fill(L.lockMeter_other, { bags: 12, count: 18 }))).toBeTruthy();
    expect(getByRole('progressbar').props['accessibilityValue']).toMatchObject({
      min: 0,
      max: 18,
      now: 12,
    });
  });

  it('caps the meter at the minimum once past it', () => {
    const { getByRole } = renderCard(
      progress({ bagsThisSeason: 30, bagsToQualify: 0, qualified: true, prizeNow: true }),
    );

    expect(getByRole('progressbar').props['accessibilityValue']).toMatchObject({
      max: 18,
      now: 18,
    });
  });

  it('counts the days left, rounded up', () => {
    expect(
      renderCard(progress()).getByText(fill(L.lockDaysLeft_other, { count: 11 })),
    ).toBeTruthy();
  });

  it('says it is the last day once the end has passed', () => {
    const { getByText } = renderCard(
      progress({ endsAt: new Date(Date.now() - DAY_MS).toISOString() }),
    );

    expect(getByText(L.lockEndsToday)).toBeTruthy();
  });

  it('prints no day count for an end date that does not parse', () => {
    const { queryByText } = renderCard(progress({ endsAt: 'not a date' }));

    expect(queryByText(/days? left/)).toBeNull();
    expect(queryByText(L.lockEndsToday)).toBeNull();
  });

  it('sends an unqualified player to find a bag', () => {
    const { getByText, onFindBag } = renderCard(progress());

    fireEvent.press(getByText(L.lockCta));

    expect(onFindBag).toHaveBeenCalledTimes(1);
  });

  it('drops the action once qualified', () => {
    const { queryByTestId } = renderCard(
      progress({ bagsThisSeason: 18, bagsToQualify: 0, qualified: true }),
    );

    expect(queryByTestId('season-lock-cta')).toBeNull();
  });
});

describe('SeasonLockCard - Arabic (RTL)', () => {
  it('prints the Arabic sentence with the plural form CLDR picks for the count', async () => {
    await i18n.changeLanguage('ar');
    const form = new Intl.PluralRules('ar').select(6);
    const body = (ar.leaderboard as Record<string, string>)[`lockBodyInZone_${form}`] ?? '';

    const { getByText } = renderCard(progress());

    expect(getByText(fill(ar.leaderboard.lockTitleInZone, { rank: 2 }))).toBeTruthy();
    expect(getByText(fill(body, { count: 6 }))).toBeTruthy();
  });
});
