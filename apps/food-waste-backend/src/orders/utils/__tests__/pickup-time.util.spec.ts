import { pickupSlotInstant } from '../pickup-time.util';

/**
 * Slot times are wall-clock times in Tunisia (UTC+1 all year, no DST), so a
 * slot at 18:00 is 17:00Z on the same Tunis day - whatever zone the server is
 * in. Each case states the instant the client sent and the expected instant.
 */
describe('pickupSlotInstant', () => {
  it.each([
    [
      'an afternoon order for the evening slot',
      '2026-10-24T13:00:00.000Z',
      '18:00',
      '2026-10-24T17:00:00.000Z',
    ],
    // 00:32 in Tunis is still 23:32Z the day before: the slot is on the Tunis day.
    [
      'an order placed just after midnight in Tunis',
      '2026-10-23T23:32:00.000Z',
      '18:00',
      '2026-10-24T17:00:00.000Z',
    ],
    [
      'an order placed just before midnight in Tunis',
      '2026-10-23T22:58:00.000Z',
      '18:00',
      '2026-10-23T17:00:00.000Z',
    ],
    [
      'a slot written without a leading zero',
      '2026-10-24T06:00:00.000Z',
      '9:05',
      '2026-10-24T08:05:00.000Z',
    ],
    ['a slot at midnight', '2026-10-24T10:00:00.000Z', '00:00', '2026-10-23T23:00:00.000Z'],
    ['a slot late in the evening', '2026-10-24T10:00:00.000Z', '23:30', '2026-10-24T22:30:00.000Z'],
    [
      'a summer date (Tunisia keeps UTC+1)',
      '2026-07-15T09:00:00.000Z',
      '18:00',
      '2026-07-15T17:00:00.000Z',
    ],
  ])('%s', (_case, day, time, expected) => {
    expect(pickupSlotInstant(day, time).toISOString()).toBe(expected);
  });

  it('accepts the stored Date as well as the ISO string the client sent', () => {
    expect(pickupSlotInstant(new Date('2026-10-24T13:00:00.000Z'), '18:00').toISOString()).toBe(
      '2026-10-24T17:00:00.000Z',
    );
  });

  // Reading an order stored before this fix (slot time taken as UTC) must give
  // the real slot back, or the cancellation window moves for in-flight orders.
  it('gives the real slot for an order stored the old way', () => {
    const storedAsUtc = new Date('2026-10-24T18:00:00.000Z');

    expect(pickupSlotInstant(storedAsUtc, '18:00').toISOString()).toBe('2026-10-24T17:00:00.000Z');
  });

  it('is its own inverse: re-reading a stored slot gives the same instant', () => {
    const stored = pickupSlotInstant('2026-10-23T23:32:00.000Z', '18:00');

    expect(pickupSlotInstant(stored, '18:00').getTime()).toBe(stored.getTime());
  });

  it.each(['', 'soon', '18', '18:xx', '24:00', '18:60', ' 18:00'])(
    'gives an invalid date for the malformed time %p',
    time => {
      expect(Number.isNaN(pickupSlotInstant('2026-10-24T13:00:00.000Z', time).getTime())).toBe(
        true,
      );
    },
  );

  it('gives an invalid date for an unparseable day', () => {
    expect(Number.isNaN(pickupSlotInstant('not a date', '18:00').getTime())).toBe(true);
  });
});
