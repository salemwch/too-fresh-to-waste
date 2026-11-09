/**
 * The phone on a business's Google listing, read for the merchant sign-up.
 * Each read is a billed Places call, so a place is read once while the page
 * is open, and nothing is read before a place is picked.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';

import { usePlacePhone } from '../use-place-phone';

import type { ReactNode } from 'react';

const mockGetPlacePhone = jest.fn();

jest.mock('@/services/geolocation.service', () => ({
  geolocationService: { getPlacePhone: (placeId: string) => mockGetPlacePhone(placeId) },
}));

const listing = (phoneNumber: string | null) => ({ data: { data: { phoneNumber } } });

function renderPhone(initialPlaceId: string) {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(({ placeId }) => usePlacePhone(placeId), {
    wrapper,
    initialProps: { placeId: initialPlaceId },
  });
}

beforeEach(() => mockGetPlacePhone.mockReset());

it('reads nothing before a place is picked, and is not loading', () => {
  const { result } = renderPhone('');
  expect(result.current).toEqual({ digits: null, loading: false });
  expect(mockGetPlacePhone).not.toHaveBeenCalled();
});

it('is loading while the listing is read, then gives the national digits', async () => {
  mockGetPlacePhone.mockResolvedValue(listing('+21671123456'));
  const { result } = renderPhone('place-1');
  expect(result.current).toEqual({ digits: null, loading: true });
  await waitFor(() => expect(result.current).toEqual({ digits: '71123456', loading: false }));
});

it.each([
  ['shows no phone', listing(null)],
  ['shows a number outside Tunisia', listing('+33612345678')],
])('gives no digits when the listing %s', async (_label, answer) => {
  mockGetPlacePhone.mockResolvedValue(answer);
  const { result } = renderPhone('place-1');
  await waitFor(() => expect(result.current).toEqual({ digits: null, loading: false }));
});

it('a failed read gives no digits, once (no retry): the form asks for the number', async () => {
  mockGetPlacePhone.mockRejectedValue(new Error('Network Error'));
  const { result } = renderPhone('place-1');
  await waitFor(() => expect(result.current).toEqual({ digits: null, loading: false }));
  expect(mockGetPlacePhone).toHaveBeenCalledTimes(1);
});

it('a place picked again is not read again, even after another one', async () => {
  mockGetPlacePhone.mockImplementation((placeId: string) =>
    Promise.resolve(listing(placeId === 'place-1' ? '+21671123456' : '+21672000000')),
  );
  const { result, rerender } = renderPhone('place-1');
  await waitFor(() => expect(result.current.digits).toBe('71123456'));

  rerender({ placeId: 'place-2' });
  await waitFor(() => expect(result.current.digits).toBe('72000000'));

  rerender({ placeId: 'place-1' });
  expect(result.current).toEqual({ digits: '71123456', loading: false });
  expect(mockGetPlacePhone.mock.calls).toEqual([['place-1'], ['place-2']]);
});
