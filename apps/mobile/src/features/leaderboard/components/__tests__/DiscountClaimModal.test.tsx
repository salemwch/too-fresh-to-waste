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
import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';

import { DiscountClaimModal } from '../DiscountClaimModal';

import type { PrizeClaimResponse } from '@foodwaste/shared';

const mockGet = jest.fn();
jest.mock('@/services/apiClient', () => ({
  apiClient: { get: (...a: unknown[]) => mockGet(...a) },
  unwrapBackendResponse: (r: { data: { data: unknown } }) => r.data.data,
}));

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<Record<string, unknown>>('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

jest.mock('@/design-system/components/atoms', () => ({ Icon: () => null }));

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
    bagsShort?: number | null | undefined;
  } = {},
) =>
  render(
    <QueryClientProvider client={queryClient}>
      <DiscountClaimModal
        visible
        onClose={jest.fn()}
        rank={8}
        hasClaimed={over.hasClaimed ?? false}
        claimData={over.claimData ?? null}
        onClaim={jest.fn()}
        isClaiming={false}
        error={null}
        firstName='Amine'
        discountPercent={over.discountPercent}
        bagsShort={over.bagsShort}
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

describe('why the discount and not the grand prize (bagsShort)', () => {
  // Arabic: 3 is the "few" form, so a wrong plural pick would print another sentence.
  it('says how many bags kept the player from the grand prize, and what to do next', async () => {
    respondWith([]);

    const { findByTestId, getByText } = renderModal({ bagsShort: 3 });

    expect(await findByTestId('discount-bags-short')).toBeTruthy();
    expect(getByText(ar.leaderboard.bagsShortResult_few.replace('{{count}}', '3'))).toBeTruthy();
    expect(getByText(ar.leaderboard.bagsShortHint)).toBeTruthy();
  });

  it('still says it once the voucher is claimed', () => {
    const { getByTestId } = renderModal({ bagsShort: 1, hasClaimed: true });

    expect(getByTestId('discount-bags-short')).toBeTruthy();
  });

  it.each([
    ['0 (points, not bags, decided it)', 0],
    ['null (the bags were not the reason)', null],
    ['absent (an older API)', undefined],
  ])('says nothing when bagsShort is %s', (_label, bagsShort) => {
    respondWith([]);

    const { queryByTestId } = renderModal({ bagsShort });

    expect(queryByTestId('discount-bags-short')).toBeNull();
  });
});
