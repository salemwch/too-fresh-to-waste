import { shortDate } from '../shortDate';

describe('shortDate', () => {
  it.each([
    ['null', null],
    ['undefined', undefined],
    ['empty', ''],
    ['unparseable', 'not-a-date'],
  ])('is null for a %s date, never "Invalid Date"', (_label, iso) => {
    expect(shortDate(iso, 'en')).toBeNull();
  });

  it.each(['en', 'fr', 'ar'])('writes day and short month in %s', language => {
    const iso = '2026-09-30T12:00:00.000Z';

    expect(shortDate(iso, language)).toBe(
      new Date(iso).toLocaleDateString(language, { day: 'numeric', month: 'short' }),
    );
  });
});
