/**
 * DiscountClaimModal - choosing the partner business for a 10% discount.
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
import { render } from '@testing-library/react-native';
import React from 'react';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';

import { DiscountClaimModal } from '../DiscountClaimModal';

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

const renderModal = () =>
  render(
    <QueryClientProvider client={queryClient}>
      <DiscountClaimModal
        visible
        onClose={jest.fn()}
        rank={8}
        hasClaimed={false}
        claimData={null}
        onClaim={jest.fn()}
        isClaiming={false}
        error={null}
        firstName='Amine'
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
