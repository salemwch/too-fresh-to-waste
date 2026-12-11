import { hoursLeft } from '../choiceDeadline';

const NOW = Date.parse('2026-12-11T10:00:00.000Z');
const at = (ms: number) => new Date(NOW + ms).toISOString();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe('hoursLeft', () => {
  it.each([
    ['a full day away', at(24 * HOUR), 24],
    ['one minute into the last day', at(23 * HOUR + MINUTE), 24],
    ['exactly one hour away', at(HOUR), 1],
    ['the last minute', at(MINUTE), 1],
    ['one millisecond away', at(1), 1],
  ])('rounds up: %s', (_name, deadline, expected) => {
    expect(hoursLeft(deadline, NOW)).toBe(expected);
  });

  it.each([
    ['exactly now', at(0)],
    ['passed, the sweep not run yet', at(-5 * MINUTE)],
  ])('0 once the deadline is reached: %s', (_name, deadline) => {
    expect(hoursLeft(deadline, NOW)).toBe(0);
  });

  it('null when nothing waits (no deadline)', () => {
    expect(hoursLeft(null, NOW)).toBeNull();
  });

  it('null, never NaN, for a deadline that does not parse', () => {
    expect(hoursLeft('not a date', NOW)).toBeNull();
  });
});
