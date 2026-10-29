/**
 * OfferCard pure helpers — formatPickupTime, formatDistance, formatStartTime.
 *
 * These render on every offer card in the app. A formatting bug shows wrong
 * pickup times or distances to every user on every screen.
 */

import { formatPickupTime, formatDistance, formatStartTime } from '../OfferCard.types';

// ---------------------------------------------------------------------------
// formatPickupTime
// ---------------------------------------------------------------------------

describe('formatPickupTime', () => {
  it('returns the first time slot range when slots exist', () => {
    const slots = [
      { startTime: '14:00', endTime: '16:00' },
      { startTime: '18:00', endTime: '20:00' },
    ];
    expect(formatPickupTime(slots)).toBe('14:00 - 16:00');
  });

  it('ignores later slots — only the first matters', () => {
    const slots = [
      { startTime: '09:30', endTime: '11:00' },
      { startTime: '15:00', endTime: '17:00' },
    ];
    expect(formatPickupTime(slots)).toBe('09:30 - 11:00');
  });

  it('falls back to availableUntil when no time slots', () => {
    const result = formatPickupTime(undefined, '2026-08-01T14:30:00.000Z');
    expect(result).not.toBeNull();
    expect(result).toMatch(/\d{2}:\d{2}/);
  });

  it('falls back to the closing time at the shop, Tunis time, not the phone zone', () => {
    // 22:30 UTC is 23:30 in Tunis.
    expect(formatPickupTime(undefined, '2026-08-01T22:30:00.000Z')).toBe('23:30');
  });

  it('falls back to availableUntil when slots array is empty', () => {
    const result = formatPickupTime([], '2026-08-01T14:30:00.000Z');
    expect(result).not.toBeNull();
    expect(result).toMatch(/\d{2}:\d{2}/);
  });

  it('returns null when neither slots nor availableUntil provided', () => {
    expect(formatPickupTime(undefined, undefined)).toBeNull();
  });

  it('returns null for a garbage availableUntil string', () => {
    expect(formatPickupTime(undefined, 'not-a-date')).toBeNull();
  });

  it('prefers time slots over availableUntil', () => {
    const slots = [{ startTime: '10:00', endTime: '12:00' }];
    expect(formatPickupTime(slots, '2026-08-01T20:00:00.000Z')).toBe('10:00 - 12:00');
  });
});

// ---------------------------------------------------------------------------
// formatDistance
// ---------------------------------------------------------------------------

describe('formatDistance', () => {
  // The number and the unit; the card puts them in the reader's words
  // (location.distanceKm / distanceMeters - "8.8 km", "8.8 كم").
  it.each([
    ['undefined', undefined],
    ['null (runtime safety)', null as unknown as undefined],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['a negative distance', -5],
  ])('returns null for %s', (_case, input) => {
    expect(formatDistance(input)).toBeNull();
  });

  it.each([
    [0, { unit: 'm', value: '0' }],
    [450, { unit: 'm', value: '450' }],
    [123.7, { unit: 'm', value: '124' }],
    [999, { unit: 'm', value: '999' }],
    // Rounded before the unit is chosen: never "1000 m".
    [999.5, { unit: 'km', value: '1.0' }],
    [1000, { unit: 'km', value: '1.0' }],
    [2500, { unit: 'km', value: '2.5' }],
    [8800, { unit: 'km', value: '8.8' }],
  ])('formats %p metres as %p', (input, expected) => {
    expect(formatDistance(input)).toEqual(expected);
  });
});

// ---------------------------------------------------------------------------
// formatStartTime
// ---------------------------------------------------------------------------

describe('formatStartTime', () => {
  it('formats a valid ISO timestamp to HH:MM in Africa/Tunis', () => {
    const result = formatStartTime('2026-08-01T13:00:00.000Z');
    expect(result).toMatch(/^\d{2}:\d{2}$/);
  });

  it('returns null for a garbage string', () => {
    expect(formatStartTime('nope')).toBeNull();
  });

  it('returns null for empty string', () => {
    expect(formatStartTime('')).toBeNull();
  });
});
