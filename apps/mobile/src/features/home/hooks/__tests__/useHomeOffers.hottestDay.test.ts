/**
 * useHomeOffers - Hottest Deals holds back offers that start after today
 * (they belong to Pickup Tomorrow), and lets them in once their day comes.
 * "Today" is the Tunis day from useTunisToday, so with Home left open the
 * held-back offer appears at midnight instead of after the next refresh.
 */

import { act, renderHook } from '@testing-library/react-native';

import { HOME_UI_CONFIG } from '../../constants/homeConstants';

jest.mock('@/utils/logger', () => ({
  Logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const mockHottest = {
  data: [
    { id: 'today', availableFrom: '2026-10-28T08:00:00.000Z' },
    { id: 'tomorrow', availableFrom: '2026-10-28T23:00:00.000Z' }, // 00:00 on the 29th in Tunis
    { id: 'no-start', availableFrom: undefined },
  ],
  meta: {},
};

const mockEmpty = { data: undefined, isLoading: false, error: null, refetch: jest.fn() };

jest.mock('@/features/offers/hooks/useOffers', () => ({
  useUrgentOffers: jest.fn(() => mockEmpty),
  useOffers: jest.fn(() => ({ ...mockEmpty, data: mockHottest })),
  usePickupTodayOffers: jest.fn(() => mockEmpty),
  usePickupTomorrowOffers: jest.fn(() => mockEmpty),
}));

jest.mock('@/hooks/redux', () => ({
  useAppSelector: (selector: (state: unknown) => unknown) =>
    selector({
      auth: { isAuthenticated: true, sessionExpiresAt: null, isRecoveringSession: false },
    }),
}));

import { useHomeOffers } from '../useHomeOffers';

const idsOf = (result: { current: ReturnType<typeof useHomeOffers> }) =>
  result.current.hottestDeals?.data.map(offer => offer.id);

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-10-28T22:59:30.000Z') }); // 23:59:30 in Tunis
});

afterEach(() => {
  jest.useRealTimers();
});

it("holds back tomorrow's offer until Tunis midnight, then shows it", () => {
  const { result, unmount } = renderHook(() => useHomeOffers(undefined, {}));
  act(() => {
    jest.advanceTimersByTime(HOME_UI_CONFIG.LAZY_LOAD_DELAY_MS + 1);
  });
  // An offer with no readable start counts as today's, as its card says.
  expect(idsOf(result)).toEqual(['today', 'no-start']);

  act(() => {
    jest.advanceTimersByTime(60_000);
  });

  expect(idsOf(result)).toEqual(['today', 'tomorrow', 'no-start']);
  unmount();
});
