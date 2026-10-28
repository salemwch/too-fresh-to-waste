/**
 * `offerDetailQueryKey` is the key `useOffer` caches under. Checkout and the
 * payment loop refresh an offer through it (registration-chains: a key
 * declared in one file and resolved in another), so if `useOffer` moved to a
 * key of its own, every one of those refreshes would reach no cache - which is
 * what the old `['offer', id]` did for offer details.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react-native';
import React from 'react';

import { makeOffer } from '@/test-utils/fixtures/offer';

import { offerDetailQueryKey } from '../offerQueryRoots';
import { useOffer } from '../useOffers';

jest.mock('@/features/offers/services/offersService', () => ({
  offersService: { getOfferById: jest.fn(async () => mockOffer) },
}));

jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), debug: jest.fn(), info: jest.fn() },
}));

const mockOffer = makeOffer();

it('caches the offer under offerDetailQueryKey', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );

  const { result } = renderHook(() => useOffer('offer-1'), { wrapper });
  await waitFor(() => expect(result.current.data).toBeDefined());

  expect(client.getQueryData(offerDetailQueryKey('offer-1'))).toBe(result.current.data);
});
