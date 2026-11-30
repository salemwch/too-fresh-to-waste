/**
 * DiscountClaimModal - choosing the partner business for the season discount.
 *
 * Each business row carries a small category badge. The API sends the raw
 * `EstablishmentType` ('fast_food', 'sushi_restaurant'), which is not copy:
 * the row maps it to its category's label, and anything it does not know
 * (a type added server-side first, or a wire value that names a member every
 * object has) reads as "Other". Asserted in Arabic, where a raw type would be
 * plainly visible.
 *
 * The seam is the HTTP client: the real query, unwrap and render all run.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render as renderUnthemed } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';

import { DiscountClaimModal } from '../DiscountClaimModal';

import type { GrandPrizeMiss, PrizeClaimResponse } from '@foodwaste/shared';

/** The Text atom reads the theme, so every render here gets the provider. */
const ThemeWrapper = ({ children }: { children: React.ReactNode }) => (
  <ThemeProvider defaultTheme='light'>{children}</ThemeProvider>
);
const render: typeof renderUnthemed = (ui, options) =>
  renderUnthemed(ui, { wrapper: ThemeWrapper, ...options });

const mockGet = jest.fn();
jest.mock('@/services/apiClient', () => ({
  apiClient: { get: (...a: unknown[]) => mockGet(...a) },
  unwrapBackendResponse: (r: { data: { data: unknown } }) => r.data.data,
}));

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<Record<string, unknown>>('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// The real Text atom: it is what sets each role's type.
jest.mock('@/design-system/components/atoms', () => ({
  Icon: () => null,
  Text: jest.requireActual<typeof import('@/design-system/components/atoms/Text')>(
    '@/design-system/components/atoms/Text',
  ).Text,
}));

interface Establishment {
  _id: string;
  name: string;
  type: string;
  images: string[];
  address?: { city?: string };
}

const est = (id: string, name: string, type: string): Establishment => ({
  _id: id,
  name,
  type,
  images: [],
  address: { city: 'Tunis' },
});

const respondWith = (establishments: Establishment[]) => {
  mockGet.mockResolvedValue({
    data: { status: 200, data: establishments, meta: { total: establishments.length } },
  });
};

const C = ar.establishmentCategories;

let queryClient: QueryClient;

const renderModal = (
  over: {
    hasClaimed?: boolean;
    claimData?: PrizeClaimResponse | null;
    discountPercent?: number | undefined;
    grandPrizeMiss?: GrandPrizeMiss | null | undefined;
    rank?: number;
  } = {},
) =>
  render(
    <QueryClientProvider client={queryClient}>
      <DiscountClaimModal
        visible
        onClose={jest.fn()}
        rank={over.rank ?? 8}
        hasClaimed={over.hasClaimed ?? false}
        claimData={over.claimData ?? null}
        onClaim={jest.fn()}
        isClaiming={false}
        error={null}
        firstName='Amine'
        discountPercent={over.discountPercent}
        grandPrizeMiss={over.grandPrizeMiss}
      />
    </QueryClientProvider>,
  );

beforeEach(async () => {
  mockGet.mockReset();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await i18n.changeLanguage('ar');
});

afterEach(async () => {
  queryClient.clear();
  await i18n.changeLanguage('en');
});

it.each([
  ['fast_food', C.fastFood],
  ['takeaway', C.fastFood],
  ['sushi_restaurant', C.restaurant],
  ['pastry_shop', C.pastry],
  ['wholesaler', C.wholesaler],
  // Re-homed on "Other" when the Grocery category was retired.
  ['butcher_shop', C.other],
])('labels a %s business with its category in Arabic', async (type, label) => {
  respondWith([est('e1', 'Chez Ali', type)]);

  const { findByText, queryByText } = renderModal();

  expect(await findByText('Chez Ali')).toBeTruthy();
  expect(queryByText(label)).not.toBeNull();
  expect(queryByText(type)).toBeNull();
});

it.each([
  ['a type added server-side first', 'space_station'],
  ['toString', 'toString'],
  ['constructor', 'constructor'],
  ['__proto__', '__proto__'],
])('labels %s as "Other", never the raw value', async (_label, type) => {
  respondWith([est('e1', 'Chez Ali', type)]);

  const { findByText, queryByText } = renderModal();

  expect(await findByText('Chez Ali')).toBeTruthy();
  expect(queryByText(C.other)).not.toBeNull();
  expect(queryByText(type)).toBeNull();
  expect(queryByText(/^establishmentCategories\./u)).toBeNull();
});

it('labels each row on its own', async () => {
  respondWith([
    est('e1', 'Chez Ali', 'cafe'),
    est('e2', 'Mystery', 'space_station'),
    est('e3', 'Hotel du Lac', 'hotel'),
  ]);

  const { findByText, getByText } = renderModal();

  expect(await findByText('Mystery')).toBeTruthy();
  expect(getByText(C.cafe)).toBeTruthy();
  expect(getByText(C.other)).toBeTruthy();
  expect(getByText(C.hotel)).toBeTruthy();
});

it('counts the businesses found in the Arabic dual', async () => {
  respondWith([est('e1', 'Chez Ali', 'cafe'), est('e2', 'Boulangerie', 'bakery')]);

  const { findByText } = renderModal();

  expect(await findByText(ar.leaderboard.businessesFound_two)).toBeTruthy();
});

/**
 * The percent on the voucher and on the claim button. It is the season's,
 * set by the admin; a claimed voucher shows the percent it was claimed at;
 * and an API older than the field sends none, which reads as 10.
 */
describe('the discount percent', () => {
  const L = ar.leaderboard;
  const off = (percent: number): string => L.prizeDiscount.replace('{{percent}}', String(percent));
  const claimAt = (percent: number, name: string): string =>
    L.claimAt.replace('{{percent}}', String(percent)).replace('{{name}}', name);

  const claim = (over: Partial<PrizeClaimResponse> = {}): PrizeClaimResponse =>
    ({
      id: 'c1',
      userId: 'u1',
      prizeType: 'discount',
      status: 'pending',
      rank: 8,
      totalPoints: 40,
      cycleNumber: 3,
      establishmentName: 'Chez Ali',
      voucherCode: 'TFW-ABC123',
      createdAt: '2026-10-01T00:00:00.000Z',
      ...over,
    }) as PrizeClaimResponse;

  it('shows the percent the voucher was claimed at, not the season percent now', async () => {
    respondWith([]);

    const { findByText, queryByText } = renderModal({
      hasClaimed: true,
      claimData: claim({ discountPercent: 20 }),
      discountPercent: 15,
    });

    expect(await findByText(off(20))).toBeTruthy();
    expect(queryByText(off(15))).toBeNull();
  });

  it.each([
    ['the season percent when the claim has none', undefined, 15, 15],
    ['10 when the API sends no percent at all', undefined, undefined, 10],
    ['10 for a malformed percent', 0, Number.NaN, 10],
  ])('shows %s on the voucher', async (_label, claimed, season, shown) => {
    respondWith([]);

    const { findByText } = renderModal({
      hasClaimed: true,
      claimData: claim(claimed === undefined ? {} : { discountPercent: claimed }),
      discountPercent: season,
    });

    expect(await findByText(off(shown))).toBeTruthy();
  });

  it.each([
    [15, 15],
    [undefined, 10],
  ])('names the season percent %s on the claim button (shows %i)', async (season, shown) => {
    respondWith([est('e1', 'Chez Ali', 'cafe')]);

    const { findByText, getByText } = renderModal({ discountPercent: season });
    fireEvent.press(await findByText('Chez Ali'));

    expect(getByText(claimAt(shown, 'Chez Ali'))).toBeTruthy();
  });
});

describe('why the discount and not the grand prize (grandPrizeMiss)', () => {
  const A = ar.leaderboard;
  // The first half of 2027: 00:00 Tunis on 1 January to 00:00 Tunis on 1 July,
  // the end excluded, so its days are 1 January to 30 June on the Tunis
  // calendar, whatever zone the phone is set to.
  const START = '2026-12-31T23:00:00.000Z';
  const END = '2027-06-30T23:00:00.000Z';
  /** Arabic digits as this ICU writes them (Latin in Node, Arabic-Indic on some phones). */
  const arDigits = (n: number): string => n.toLocaleString('ar');
  // Written out, not formatted.
  const FIRST_DAY = `${arDigits(1)} يناير`;
  const LAST_DAY = `${arDigits(30)} يونيو`;
  // Arabic, with every count in the "few" form (3 to 10): a wrong plural pick,
  // or a count bound to the wrong number, prints another sentence.
  const MISS: GrandPrizeMiss = {
    bagsSaved: 7,
    minimumBags: 10,
    seasonStartsAt: START,
    seasonEndsAt: END,
  };
  const fill = (template: string, values: Record<string, string | number>): string =>
    Object.entries(values).reduce((s, [k, v]) => s.split(`{{${k}}}`).join(String(v)), template);

  it('states the rank, the minimum, the season and the bags saved, then what to do next', async () => {
    respondWith([]);

    const { findByTestId, getByText } = renderModal({ grandPrizeMiss: MISS });

    expect(await findByTestId('discount-bags-short')).toBeTruthy();
    expect(getByText(A.grandPrizeMissTitle)).toBeTruthy();
    expect(
      getByText(
        fill(A.grandPrizeMissBody_few, {
          rank: 8,
          count: 10,
          start: FIRST_DAY,
          end: LAST_DAY,
          saved: 7,
        }),
      ),
    ).toBeTruthy();
    expect(getByText(fill(A.grandPrizeMissProgress_few, { saved: 7, count: 10 }))).toBeTruthy();
    expect(getByText(fill(A.grandPrizeMissShort_few, { count: 3 }))).toBeTruthy();
    expect(getByText(fill(A.grandPrizeMissNext_few, { count: 10 }))).toBeTruthy();
  });

  // On a Tunis phone the end itself reads 1 July: the last day is 30 June.
  describe('on a phone set to Africa/Tunis', () => {
    const before = process.env['TZ'];
    beforeAll(() => {
      process.env['TZ'] = 'Africa/Tunis';
    });
    afterAll(() => {
      process.env['TZ'] = before;
    });

    it('still names the season 1 January to 30 June', async () => {
      respondWith([]);

      const { findByTestId, getByText } = renderModal({ grandPrizeMiss: MISS });

      expect(await findByTestId('discount-bags-short')).toBeTruthy();
      expect(
        getByText(
          fill(A.grandPrizeMissBody_few, {
            rank: 8,
            count: 10,
            start: FIRST_DAY,
            end: LAST_DAY,
            saved: 7,
          }),
        ),
      ).toBeTruthy();
    });
  });

  it('fills the meter by the share of the minimum saved', () => {
    respondWith([]);

    const { getByTestId } = renderModal({ grandPrizeMiss: MISS });

    expect(getByTestId('discount-bags-meter-fill')).toHaveStyle({ width: '70%' });
  });

  it('still says it once the voucher is claimed', () => {
    const { getByTestId } = renderModal({ grandPrizeMiss: MISS, hasClaimed: true });

    expect(getByTestId('discount-bags-short')).toBeTruthy();
  });

  it.each([
    ['null (the bags were not the reason)', { grandPrizeMiss: null }],
    ['absent (an older API)', { grandPrizeMiss: undefined }],
    ['the minimum was met', { grandPrizeMiss: { ...MISS, bagsSaved: 10 } }],
    ['more than the minimum was saved', { grandPrizeMiss: { ...MISS, bagsSaved: 12 } }],
    [
      'the start date does not parse',
      { grandPrizeMiss: { ...MISS, seasonStartsAt: 'not-a-date' } },
    ],
    ['the end date does not parse', { grandPrizeMiss: { ...MISS, seasonEndsAt: 'not-a-date' } }],
    ['the rank is not known yet (0)', { grandPrizeMiss: MISS, rank: 0 }],
  ])('says nothing when %s', (_label, over) => {
    respondWith([]);

    const { queryByTestId } = renderModal(over);

    expect(queryByTestId('discount-bags-short')).toBeNull();
  });
});

describe('"Show more"', () => {
  /** A directory of `total` businesses, answered `limit` at a time as the server does. */
  const directoryOf = (total: number) => {
    const all = Array.from({ length: total }, (_, i) => est(`e${i}`, `Shop ${i}`, 'bakery'));
    mockGet.mockImplementation((_url: string, config: { params: { limit: number } }) =>
      Promise.resolve({
        data: { status: 200, data: all.slice(0, config.params.limit), meta: { total } },
      }),
    );
  };
  const limitsRequested = () =>
    mockGet.mock.calls.map(([, config]) => (config as { params: { limit: number } }).params.limit);

  it('reads the next rows while this page is on screen, so the tap needs no request', async () => {
    directoryOf(12);
    const { findByText, getByText, queryByText } = renderModal();

    expect(await findByText('Shop 4')).toBeTruthy();
    await act(async () => {});
    expect(limitsRequested()).toEqual([5, 10]);
    expect(queryByText('Shop 5')).toBeNull();

    fireEvent.press(getByText(ar.leaderboard.showMore));

    // On screen in the same pass: the rows came from the cache.
    expect(getByText('Shop 9')).toBeTruthy();
    await act(async () => {});
    expect(limitsRequested()).toEqual([5, 10, 15]);
  });

  it('reads nothing ahead when every business is already shown', async () => {
    directoryOf(4);
    const { findByText, queryByText } = renderModal();

    expect(await findByText('Shop 3')).toBeTruthy();
    await act(async () => {});
    expect(limitsRequested()).toEqual([5]);
    expect(queryByText(ar.leaderboard.showMore)).toBeNull();
  });
});
