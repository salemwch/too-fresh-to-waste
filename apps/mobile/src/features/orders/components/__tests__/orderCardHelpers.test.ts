/**
 * OrderCard pure helpers - isWithinPickupWindow, formatPickupDate.
 *
 * Both read the Tunis calendar, as the backend does (`pickupSlotInstant`): a
 * slot is a wall-clock time at the shop on the Tunis day of `scheduledDate`.
 * They used the phone's zone, so a phone set to another zone showed "Go now!"
 * at the wrong hour and "Today" on tomorrow's order around midnight.
 */

import { isWithinPickupWindow, formatPickupDate } from '../OrderCard';

import { Order } from '../../types/order.types';

// 15:30 in Tunis on 1 Aug 2026 (UTC+1 all year).
const NOW = new Date('2026-08-01T14:30:00.000Z');
const TODAY = '2026-08-01';

const makeOrder = (overrides: {
  scheduledDate?: string;
  startTime?: string;
  endTime?: string;
}): Order =>
  ({
    pickupDetails: {
      scheduledDate: overrides.scheduledDate,
      timeSlot: {
        startTime: overrides.startTime,
        endTime: overrides.endTime,
      },
    },
  }) as unknown as Order;

/** A new order: scheduledDate is the slot's start, 1 Aug in Tunis. */
const slotOn1Aug = (startTime: string, endTime: string): Order =>
  makeOrder({ scheduledDate: '2026-08-01T13:00:00.000Z', startTime, endTime });

// ---------------------------------------------------------------------------
// isWithinPickupWindow
// ---------------------------------------------------------------------------

describe('isWithinPickupWindow', () => {
  it.each([
    ['inside the slot', '15:00', '16:00'],
    ['at the exact start', '15:30', '16:00'],
    ['at the exact end', '14:00', '15:30'],
    ['in a slot with a single-digit hour', '9:00', '16:00'],
  ])('is open %s, Tunis time', (_case, startTime, endTime) => {
    expect(isWithinPickupWindow(slotOn1Aug(startTime, endTime), NOW)).toBe(true);
  });

  it.each([
    ['before the slot', '17:00', '18:00'],
    ['after the slot', '08:00', '10:00'],
    // 14:30 is the time in UTC, not at the shop.
    ['during the UTC hour, which is not the hour at the shop', '14:00', '15:00'],
  ])('is closed %s', (_case, startTime, endTime) => {
    expect(isWithinPickupWindow(slotOn1Aug(startTime, endTime), NOW)).toBe(false);
  });

  it('runs to midnight for an end of "00:00", the end of the day (offer.schema.ts)', () => {
    const lateNight = new Date('2026-08-01T22:45:00.000Z'); // 23:45 in Tunis
    expect(isWithinPickupWindow(slotOn1Aug('20:00', '00:00'), lateNight)).toBe(true);
  });

  it('uses the Tunis day: 23:30 UTC is already the next day at the shop', () => {
    const order = makeOrder({
      scheduledDate: '2026-08-02T00:00:00.000Z',
      startTime: '00:00',
      endTime: '02:00',
    });
    expect(isWithinPickupWindow(order, new Date('2026-08-01T23:30:00.000Z'))).toBe(true);
  });

  it('reads a bare date, as an approved pickup extension stores it, as that Tunis day', () => {
    const order = makeOrder({
      scheduledDate: '2026-07-31T23:00:00.000Z', // midnight on 1 Aug in Tunis
      startTime: '15:00',
      endTime: '16:00',
    });
    expect(isWithinPickupWindow(order, NOW)).toBe(true);
  });

  it('is closed on another day', () => {
    const order = makeOrder({
      scheduledDate: '2026-08-02T13:00:00.000Z',
      startTime: '15:00',
      endTime: '16:00',
    });
    expect(isWithinPickupWindow(order, NOW)).toBe(false);
  });

  it.each([
    ['a start that is not a time', '3pm', '16:00'],
    ['an end that is not a time', '15:00', '25:00'],
  ])('is closed for %s rather than guessing', (_case, startTime, endTime) => {
    expect(isWithinPickupWindow(slotOn1Aug(startTime, endTime), NOW)).toBe(false);
  });

  it('is closed for an unparseable scheduled date', () => {
    const order = makeOrder({ scheduledDate: 'garbage', startTime: '15:00', endTime: '16:00' });
    expect(isWithinPickupWindow(order, NOW)).toBe(false);
  });

  it('reads the clock itself when no time is given', () => {
    jest.useFakeTimers({ now: NOW });
    try {
      expect(isWithinPickupWindow(slotOn1Aug('15:00', '16:00'))).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('returns false when pickupDetails is missing', () => {
    expect(isWithinPickupWindow({} as Order, NOW)).toBe(false);
  });

  it('returns false when time slot is missing', () => {
    const order = { pickupDetails: { scheduledDate: '2026-08-01' } } as unknown as Order;
    expect(isWithinPickupWindow(order, NOW)).toBe(false);
  });

  it('returns false when startTime is missing', () => {
    const order = {
      pickupDetails: {
        scheduledDate: '2026-08-01T13:00:00.000Z',
        timeSlot: { endTime: '18:00' },
      },
    } as unknown as Order;
    expect(isWithinPickupWindow(order, NOW)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// formatPickupDate
// ---------------------------------------------------------------------------

describe('formatPickupDate', () => {
  /*
   * Echoes the key, so these cases pin which label is chosen without depending
   * on the copy. The copy itself is held in step by the locale parity test.
   */
  const t = jest.fn((key: string) => key);

  beforeEach(() => {
    t.mockClear();
  });

  it('uses the translated "Today" label for today\'s date', () => {
    expect(formatPickupDate('2026-08-01T13:00:00.000Z', t, 'en', TODAY)).toBe(
      'orders.pickupDayToday',
    );
  });

  it('uses the translated "Tomorrow" label for tomorrow\'s date', () => {
    expect(formatPickupDate('2026-08-02T13:00:00.000Z', t, 'en', TODAY)).toBe(
      'orders.pickupDayTomorrow',
    );
  });

  it('says tomorrow for 23:30 UTC, already the next day in Tunis', () => {
    expect(formatPickupDate('2026-08-01T23:30:00.000Z', t, 'en', TODAY)).toBe(
      'orders.pickupDayTomorrow',
    );
  });

  it('says today for the same order once the day has moved on', () => {
    expect(formatPickupDate('2026-08-02T13:00:00.000Z', t, 'en', '2026-08-02')).toBe(
      'orders.pickupDayToday',
    );
  });

  it('returns a formatted date for a later date in the same year', () => {
    const result = formatPickupDate('2026-08-15T10:00:00.000Z', t, 'en', TODAY);
    expect(result).toMatch(/Aug\s+15/);
    expect(result).not.toMatch(/2026/);
    expect(t).not.toHaveBeenCalled();
  });

  it("formats a later date in the viewer's locale, not in English", () => {
    const result = formatPickupDate('2026-08-15T10:00:00.000Z', t, 'fr', TODAY);
    expect(result).toMatch(/15\s+août/);
    expect(result).not.toMatch(/Aug/);
  });

  it('includes the year for a date in a different year', () => {
    const result = formatPickupDate('2027-01-10T10:00:00.000Z', t, 'en', TODAY);
    expect(result).toMatch(/2027/);
  });

  it('returns empty string for undefined', () => {
    expect(formatPickupDate(undefined, t, 'en', TODAY)).toBe('');
  });

  it('returns the raw string for a garbage date', () => {
    expect(formatPickupDate('garbage', t, 'en', TODAY)).toBe('garbage');
  });
});
