/**
 * `EngineStatsQueryDto`: `from` and `to` are calendar days written
 * `YYYY-MM-DD`, exactly (four, two and two digits, nothing around them).
 * Whether the day exists and the range length are the controller's checks.
 */
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { EngineStatsQueryDto } from '../engine-stats.dto';

const errorsOn = (query: Record<string, unknown>): string[] =>
  validateSync(plainToInstance(EngineStatsQueryDto, query)).map(error => error.property);

describe('EngineStatsQueryDto', () => {
  it('two YYYY-MM-DD days: valid', () => {
    expect(errorsOn({ from: '2026-10-01', to: '2026-10-30' })).toEqual([]);
  });

  it.each([
    ['letters for the year', 'abcd-10-01'],
    ['a one-digit month', '2026-1-01'],
    ['letters for the month', '2026-ab-01'],
    ['a one-digit day', '2026-10-1'],
    ['letters for the day', '2026-10-ab'],
    ['a three-digit year', '026-10-01'],
    ['a five-digit year', '20261-10-01'],
    ['a time after the day', '2026-10-01T00:00'],
    ['text before the day', 'x2026-10-01'],
    ['slashes', '2026/10/01'],
    ['an empty string', ''],
    ['a number', 20261001],
  ])('%s is refused, on either end', (_label, day) => {
    expect(errorsOn({ from: day, to: '2026-10-30' })).toEqual(['from']);
    expect(errorsOn({ from: '2026-10-01', to: day })).toEqual(['to']);
  });

  it('both missing: both refused', () => {
    expect(errorsOn({})).toEqual(['from', 'to']);
  });
});
