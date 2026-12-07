import { urgentWindowOf } from '../urgent-window.util';

describe('urgentWindowOf', () => {
  it.each([
    [1, 1],
    [2, 2],
    [24, 24],
    [25, 24],
    [1_000_000, 24],
    [0, 1],
    [-5, 1],
    [1.5, 1],
    [Number.NaN, 1],
    [Number.POSITIVE_INFINITY, 1],
  ])('keeps an asked window of %s hours at %s', (asked, applied) => {
    expect(urgentWindowOf(asked, 10).hoursUntilExpiry).toBe(applied);
  });

  it.each([
    [1, 1],
    [10, 10],
    [100, 100],
    [101, 100],
    [0, 1],
    [-3, 1],
    [2.5, 10],
    [Number.NaN, 10],
  ])('keeps an asked page size of %s at %s', (asked, applied) => {
    expect(urgentWindowOf(1, asked).limit).toBe(applied);
  });
});
