import { nextSweepAt } from './sweep-backoff.util';

const NOW = new Date('2026-10-20T12:00:00.000Z');
const MIN = 60 * 1000;
const waitOf = (sweptCount: number): number =>
  (nextSweepAt(sweptCount, NOW, 5 * MIN, 360 * MIN).getTime() - NOW.getTime()) / MIN;

describe('nextSweepAt', () => {
  it('waits the base after the first sweep, doubling with each one after', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map(waitOf)).toEqual([5, 10, 20, 40, 80, 160, 320]);
  });

  it('never waits longer than the cap, however often it was swept', () => {
    expect([7, 8, 31, 1_000, Number.MAX_SAFE_INTEGER].map(waitOf)).toEqual([
      360, 360, 360, 360, 360,
    ]);
  });

  it('a count below zero (a corrupted row) waits the base, not less', () => {
    expect(waitOf(-3)).toBe(5);
  });
});
