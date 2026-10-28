/**
 * `useOffer` retries the same way for every screen that reads the offer:
 * never a 404 / 410 (the offer is gone; asking again only delays saying so),
 * twice for anything that may pass. Offer details and checkout share this key,
 * so whichever fetched used to decide - offer details retried a 404 twice.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react-native';
import React from 'react';

import { offersService } from '@/features/offers/services/offersService';

import { useOffer } from '../useOffers';

jest.mock('@/features/offers/services/offersService', () => ({
  offersService: { getOfferById: jest.fn() },
}));

jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), debug: jest.fn(), info: jest.fn() },
}));

const getOfferById = jest.mocked(offersService.getOfferById);

const failWith = (httpStatus: number) => Object.assign(new Error('failed'), { httpStatus });

function renderUseOffer() {
  // No client-wide retry: what is measured is the hook's own policy.
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useOffer('offer-1'), { wrapper });
}

beforeEach(() => getOfferById.mockReset());

it.each([404, 410])('asks once for an offer the API answers %i for', async status => {
  getOfferById.mockRejectedValue(failWith(status));
  const { result } = renderUseOffer();

  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(getOfferById).toHaveBeenCalledTimes(1);
});

it.each([500, 503])('asks three times in all when the API answers %i', async status => {
  getOfferById.mockRejectedValue(failWith(status));
  const { result } = renderUseOffer();

  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(getOfferById).toHaveBeenCalledTimes(3);
});

it('asks three times in all when there is no answer at all', async () => {
  getOfferById.mockRejectedValue(new Error('Network Error'));
  const { result } = renderUseOffer();

  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(getOfferById).toHaveBeenCalledTimes(3);
});
