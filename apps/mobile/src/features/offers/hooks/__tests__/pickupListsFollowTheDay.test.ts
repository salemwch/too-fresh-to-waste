/**
 * Pickup Today and Pickup Tomorrow are cached per Tunis day, and the day is
 * read from useTunisToday, so Home left open across midnight fetches both
 * lists again: yesterday's "tomorrow" offers are today's now, and the Pickup
 * Tomorrow list is a new day's. The key always had the date in it; nothing
 * re-rendered at midnight to read a new one until the day clock did.
 */

import { act, renderHook, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';

jest.mock('@/utils/logger', () => ({
  Logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../services/offersService', () => ({
  offersService: {
    getPickupTodayOffers: jest.fn(),
    getPickupTomorrowOffers: jest.fn(),
  },
}));

import { offersService } from '../../services/offersService';
import { usePickupTodayOffers, usePickupTomorrowOffers } from '../useOffers';

const mockService = offersService as jest.Mocked<typeof offersService>;

const DAY_ONE = [{ id: 'listed-on-the-28th' }];
const DAY_TWO = [{ id: 'listed-on-the-29th' }];

let client: QueryClient;

const wrapper = ({ children }: { children: React.ReactNode }) =>
  React.createElement(QueryClientProvider, { client }, children);

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-10-28T22:59:30.000Z') }); // 23:59:30 in Tunis
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  for (const fetch of [mockService.getPickupTodayOffers, mockService.getPickupTomorrowOffers]) {
    fetch.mockReset();
    fetch.mockResolvedValueOnce(DAY_ONE as never).mockResolvedValueOnce(DAY_TWO as never);
  }
});

afterEach(() => {
  client.clear();
  jest.useRealTimers();
});

describe.each([
  ['Pickup Today', usePickupTodayOffers, () => mockService.getPickupTodayOffers],
  ['Pickup Tomorrow', usePickupTomorrowOffers, () => mockService.getPickupTomorrowOffers],
] as const)('%s on a Home left open across midnight', (_name, useList, service) => {
  it('is fetched again at Tunis midnight, with no refresh', async () => {
    const { result, unmount } = renderHook(() => useList(20), { wrapper });
    await waitFor(() => {
      expect(result.current.data).toEqual(DAY_ONE);
    });

    act(() => {
      jest.advanceTimersByTime(60_000);
    });

    await waitFor(() => {
      expect(result.current.data).toEqual(DAY_TWO);
    });
    expect(service()).toHaveBeenCalledTimes(2);
    unmount();
  });

  it('is not fetched again within the day', async () => {
    const { result, unmount } = renderHook(() => useList(20), { wrapper });
    await waitFor(() => {
      expect(result.current.data).toEqual(DAY_ONE);
    });

    act(() => {
      jest.advanceTimersByTime(20_000); // 23:59:50, still the 28th
    });

    expect(service()).toHaveBeenCalledTimes(1);
    unmount();
  });
});
