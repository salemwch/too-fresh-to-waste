import { quietHoursRelease } from '../quiet-hours';

const NIGHT = { start: '22:00', end: '08:00' };
const at = (iso: string) => new Date(iso);

describe('quietHoursRelease (Tunis, UTC+1 all year)', () => {
  it.each([
    ['21:59 Tunis', '2026-10-29T20:59:00.000Z', null],
    ['22:00 Tunis', '2026-10-29T21:00:00.000Z', '2026-10-30T07:00:00.000Z'],
    ['23:59:59 Tunis', '2026-10-29T22:59:59.000Z', '2026-10-30T07:00:00.000Z'],
    ['00:00 Tunis', '2026-10-29T23:00:00.000Z', '2026-10-30T07:00:00.000Z'],
    ['07:59:59 Tunis', '2026-10-30T06:59:59.000Z', '2026-10-30T07:00:00.000Z'],
    ['08:00 Tunis', '2026-10-30T07:00:00.000Z', null],
    ['noon Tunis', '2026-10-30T11:00:00.000Z', null],
  ])('%s', (_label, now, release) => {
    expect(quietHoursRelease(at(now), NIGHT)?.toISOString() ?? null).toBe(release);
  });

  it('follows a moved window', () => {
    const window = { start: '23:30', end: '07:30' };
    expect(quietHoursRelease(at('2026-10-29T22:29:00.000Z'), window)).toBeNull();
    expect(quietHoursRelease(at('2026-10-29T22:30:00.000Z'), window)?.toISOString()).toBe(
      '2026-10-30T06:30:00.000Z',
    );
    expect(quietHoursRelease(at('2026-10-30T06:30:00.000Z'), window)).toBeNull();
  });

  it('releases on the next calendar day across a month end', () => {
    expect(quietHoursRelease(at('2026-10-31T22:00:00.000Z'), NIGHT)?.toISOString()).toBe(
      '2026-11-01T07:00:00.000Z',
    );
  });
});
