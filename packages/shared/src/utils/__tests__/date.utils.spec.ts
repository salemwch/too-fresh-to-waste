import {
  formatCountdown,
  formatDate,
  formatDateTime,
  formatRelativeTime,
  formatShortDate,
  formatTime,
  isExpired,
  isToday,
  isTomorrow,
  msUntil,
} from '../date.utils';

/**
 * Date helpers shared by web, mobile and backend. Offer expiry, pickup windows
 * and order countdowns are all rendered through these, so the cases that matter
 * are the edges: exactly-now, midnight, unparseable input.
 *
 * HOW THESE TESTS STAY TIMEZONE-INDEPENDENT
 *
 * `process.env.TZ` cannot be set reliably once the process has started, so the
 * suite never assumes a zone. Instead:
 *
 * 1. Every wall-clock instant ("now", "today at 23:59:59.999", "tomorrow at
 *    00:00") is built with the LOCAL Date constructor `new Date(y, m, d, ...)`.
 *    That is the same local calendar `isToday`/`isTomorrow` read back through
 *    `getFullYear/getMonth/getDate`, and the same zone `Intl.DateTimeFormat`
 *    formats in when no `timeZone` option is passed. "April 5, 14:30 local" is
 *    therefore "April 5, 14:30" in every zone.
 * 2. Durations (`msUntil`, `formatCountdown`, `formatRelativeTime`, `isExpired`)
 *    depend only on the millisecond difference, which is zone-free.
 * 3. The chosen dates (5-12 April 2026, 31 Jan, 31 Dec) contain no DST
 *    transition in the zones this is run under (Africa/Tunis has none;
 *    America/Los_Angeles switches 8 March and 1 November; Pacific/Kiritimati
 *    has none), so "+7 days in ms" and "+7 calendar days" coincide.
 * 4. Where a value is genuinely zone-dependent (the epoch that `null` coerces
 *    to), the test compares two calls rather than a literal.
 *
 * The suite is run under Africa/Tunis, America/Los_Angeles (UTC-7 in April) and
 * Pacific/Kiritimati (UTC+14) to prove it.
 */

// Sunday 5 April 2026, 14:30:00.000 local time.
const NOW = new Date(2026, 3, 5, 14, 30, 0, 0);
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Intl output varies in invisible characters between ICU versions: narrow
 * no-break space before AM/PM, no-break space in French, RLM/ALM bidi marks in
 * Arabic, and (depending on the CLDR default numbering system for `ar`)
 * Arabic-Indic digits. Normalise all of it so assertions pin the content.
 */
function norm(s: string): string {
  return s
    .replace(/[  ]/g, ' ')
    .replace(/[‎‏؜]/g, '')
    .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660));
}

/** Inputs that `new Date(...)` cannot parse. All produce an Invalid Date. */
const UNPARSEABLE: Array<[string, Date | string | number]> = [
  ['a garbage string', 'not a date'],
  ['an empty string', ''],
  ['NaN', Number.NaN],
  ['an Invalid Date object', new Date('nope')],
  ['undefined from an untyped caller', undefined as unknown as string],
];

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
});

afterEach(() => {
  jest.useRealTimers();
});

describe('formatters accept every documented input form', () => {
  // The same instant as a Date, a timestamp and a UTC ISO string must render
  // identically - callers pass whichever the API happened to return.
  const forms: Array<[string, Date | string | number]> = [
    ['a Date', NOW],
    ['a timestamp in ms', NOW.getTime()],
    ['an ISO string with Z', NOW.toISOString()],
    ['a local ISO string without offset', '2026-04-05T14:30:00'],
  ];

  it.each(forms)('formatDate renders %s as the same calendar date', (_label, input) => {
    expect(norm(formatDate(input))).toBe('April 5, 2026');
  });

  it.each(forms)('formatTime renders %s as the same wall-clock time', (_label, input) => {
    expect(norm(formatTime(input))).toBe('2:30 PM');
  });

  it.each(forms)('formatDateTime renders %s identically', (_label, input) => {
    expect(norm(formatDateTime(input))).toBe('April 5, 2026 at 2:30 PM');
  });

  it.each(forms)('formatShortDate renders %s identically', (_label, input) => {
    expect(norm(formatShortDate(input))).toBe('04/05/2026');
  });

  it('parses a date-only ISO string as UTC midnight, not local midnight', () => {
    // ECMAScript rule, passed straight through by toDate(). West of UTC this
    // renders as the PREVIOUS day - callers holding a calendar date must not
    // send it as "YYYY-MM-DD".
    expect(formatDate('2026-04-05')).toBe(formatDate(Date.UTC(2026, 3, 5)));
  });

  it('does not mutate a Date passed in', () => {
    const input = new Date(NOW.getTime());
    formatDate(input);
    formatTime(input);
    formatDateTime(input);
    formatShortDate(input);
    formatRelativeTime(input, 'en', NOW);
    isExpired(input);
    isToday(input);
    isTomorrow(input);
    msUntil(input);
    formatCountdown(input);

    expect(input.getTime()).toBe(NOW.getTime());
  });
});

describe('formatDate', () => {
  it.each([
    ['en', 'April 5, 2026'],
    ['fr', '5 avril 2026'],
    ['ar', '5 أبريل 2026'],
  ])('formats a long date in %s', (locale, expected) => {
    expect(norm(formatDate(NOW, locale))).toBe(expected);
  });

  it('defaults to English when no locale is given', () => {
    expect(formatDate(NOW)).toBe(formatDate(NOW, 'en'));
  });

  it('honours caller-supplied options instead of the default', () => {
    expect(formatDate(NOW, 'en', { weekday: 'long' })).toBe('Sunday');
    expect(formatDate(NOW, 'fr', { month: 'short' })).toBe('avr.');
  });

  it.each(UNPARSEABLE)('returns an empty string for %s, never "Invalid Date"', (_l, input) => {
    expect(formatDate(input)).toBe('');
  });

  it.each([
    ['an empty locale', ''],
    ['a malformed locale', 'en_US!!'],
  ])('returns an empty string for %s instead of throwing', (_label, locale) => {
    expect(formatDate(NOW, locale)).toBe('');
  });

  it('returns an empty string for an invalid option value instead of throwing', () => {
    const bad = { month: 'bogus' } as unknown as Intl.DateTimeFormatOptions;

    expect(formatDate(NOW, 'en', bad)).toBe('');
  });

  it('treats null as the epoch, not as missing', () => {
    // `new Date(null)` is 0. A null `availableUntil` from the API therefore
    // renders as 1 Jan 1970 (31 Dec 1969 west of UTC), not as blank.
    const rendered = formatDate(null as unknown as string);

    expect(rendered).toBe(formatDate(0));
    expect(rendered).not.toBe('');
  });
});

describe('formatTime', () => {
  it.each([
    ['en', '2:30 PM'],
    ['fr', '14:30'],
    ['ar', '2:30 م'],
  ])('formats the time in %s', (locale, expected) => {
    expect(norm(formatTime(NOW, locale))).toBe(expected);
  });

  it.each([
    ['midnight', new Date(2026, 3, 5, 0, 0), '12:00 AM', '0:00'],
    ['noon', new Date(2026, 3, 5, 12, 0), '12:00 PM', '12:00'],
    ['one minute to midnight', new Date(2026, 3, 5, 23, 59), '11:59 PM', '23:59'],
    ['single-digit minutes', new Date(2026, 3, 5, 9, 5), '9:05 AM', '9:05'],
  ])('pads minutes (never hours) and switches period correctly at %s', (_label, date, en, fr) => {
    expect(norm(formatTime(date))).toBe(en);
    expect(norm(formatTime(date, 'fr'))).toBe(fr);
  });

  it.each(UNPARSEABLE)('returns an empty string for %s', (_l, input) => {
    expect(formatTime(input)).toBe('');
  });

  it('returns an empty string for a malformed locale', () => {
    expect(formatTime(NOW, '')).toBe('');
  });
});

describe('formatDateTime', () => {
  it.each([
    ['en', 'April 5, 2026 at 2:30 PM'],
    ['fr', '5 avril 2026 à 14:30'],
    ['ar', '5 أبريل 2026 في 2:30 م'],
  ])('formats date and time in %s', (locale, expected) => {
    expect(norm(formatDateTime(NOW, locale))).toBe(expected);
  });

  it('defaults to English when no locale is given', () => {
    expect(formatDateTime(NOW)).toBe(formatDateTime(NOW, 'en'));
  });

  it.each(UNPARSEABLE)('returns an empty string for %s', (_l, input) => {
    expect(formatDateTime(input)).toBe('');
  });

  it('returns an empty string for a malformed locale', () => {
    expect(formatDateTime(NOW, '')).toBe('');
  });
});

describe('formatShortDate', () => {
  it.each([
    // Day 5, month 4: the only order that tells en and fr apart.
    ['en', '04/05/2026'],
    ['fr', '05/04/2026'],
    ['ar', '05/04/2026'],
  ])('orders day and month for %s', (locale, expected) => {
    expect(norm(formatShortDate(NOW, locale))).toBe(expected);
  });

  it('defaults to English when no locale is given', () => {
    expect(formatShortDate(NOW)).toBe(formatShortDate(NOW, 'en'));
  });

  it.each(UNPARSEABLE)('returns an empty string for %s', (_l, input) => {
    expect(formatShortDate(input)).toBe('');
  });

  it('returns an empty string for a malformed locale', () => {
    expect(formatShortDate(NOW, '')).toBe('');
  });
});

describe('formatRelativeTime', () => {
  const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);

  describe('picks the unit by the size of the gap (en)', () => {
    it.each([
      ['exactly now', 0, 'now'],
      ['+0.4 s, which rounds to zero', 400, 'now'],
      ['-0.4 s, which rounds to negative zero', -400, 'now'],
      ['+1 s', SECOND, 'in 1 second'],
      ['-30 s', -30 * SECOND, '30 seconds ago'],
      // Below the minute threshold, but rounds up: the unit is chosen before
      // rounding, so the output reads "60 seconds" rather than "1 minute".
      ['1 ms below a minute', MINUTE - 1, 'in 60 seconds'],
      ['1 ms below a minute, in the past', -(MINUTE - 1), '60 seconds ago'],
      ['exactly 1 minute', MINUTE, 'in 1 minute'],
      ['exactly 1 minute ago', -MINUTE, '1 minute ago'],
      ['1.5 minutes, which rounds half up', 90 * SECOND, 'in 2 minutes'],
      ['1 ms below an hour', HOUR - 1, 'in 60 minutes'],
      ['exactly 1 hour', HOUR, 'in 1 hour'],
      ['2 hours ago', -2 * HOUR, '2 hours ago'],
      ['1 ms below a day', DAY - 1, 'in 24 hours'],
      ['exactly 1 day', DAY, 'tomorrow'],
      ['exactly 1 day ago', -DAY, 'yesterday'],
      ['3 days', 3 * DAY, 'in 3 days'],
      ['1 ms below a week', 7 * DAY - 1, 'in 7 days'],
      ['1 ms below a week, in the past', -(7 * DAY - 1), '7 days ago'],
    ])('%s (offset %d ms) -> %p', (_label, offset, expected) => {
      expect(formatRelativeTime(at(offset), 'en', NOW)).toBe(expected);
    });
  });

  describe('falls back to an absolute date from exactly one week out', () => {
    it.each([
      ['exactly +7 days', 7 * DAY, 'April 12, 2026'],
      ['exactly -7 days', -7 * DAY, 'March 29, 2026'],
      ['+30 days', 30 * DAY, 'May 5, 2026'],
    ])('%s', (_label, offset, expected) => {
      expect(norm(formatRelativeTime(at(offset), 'en', NOW))).toBe(expected);
    });

    it('localises the absolute fallback', () => {
      expect(norm(formatRelativeTime(at(7 * DAY), 'fr', NOW))).toBe('12 avril 2026');
    });
  });

  it.each([
    ['fr', -5 * MINUTE, 'il y a 5 minutes'],
    ['fr', DAY, 'demain'],
    ['fr', 0, 'maintenant'],
    ['ar', -DAY, 'أمس'],
    ['ar', 0, 'الآن'],
    ['ar', -5 * MINUTE, 'قبل 5 دقائق'],
  ])('localises %s for an offset of %d ms', (locale, offset, expected) => {
    expect(norm(formatRelativeTime(at(offset), locale, NOW))).toBe(expected);
  });

  it('measures from the system clock when `now` is omitted', () => {
    expect(formatRelativeTime(at(-2 * HOUR))).toBe('2 hours ago');
  });

  it('accepts `now` as a timestamp or ISO string as well as a Date', () => {
    const date = at(-3 * MINUTE);

    expect(formatRelativeTime(date, 'en', NOW.getTime())).toBe('3 minutes ago');
    expect(formatRelativeTime(date, 'en', NOW.toISOString())).toBe('3 minutes ago');
  });

  it('follows the clock as it advances (A -> B)', () => {
    const target = at(2 * MINUTE);

    expect(formatRelativeTime(target)).toBe('in 2 minutes');
    jest.advanceTimersByTime(4 * MINUTE);
    expect(formatRelativeTime(target)).toBe('2 minutes ago');
  });

  it.each(UNPARSEABLE)('returns an empty string when the date is %s', (_l, input) => {
    // NaN fails every `absMs < threshold` guard, so it falls through to the
    // absolute branch - which is safe only because formatDate itself returns ''
    // for an Invalid Date.
    expect(formatRelativeTime(input, 'en', NOW)).toBe('');
  });

  it('returns the ABSOLUTE date, not "", when only `now` is unparseable', () => {
    // Current behaviour, reported: the NaN gap falls through every threshold to
    // formatDate(date), which formats the valid date. A caller passing a bad
    // reference time gets a date string rather than the documented empty
    // fallback.
    expect(norm(formatRelativeTime(NOW, 'en', 'not a date'))).toBe('April 5, 2026');
  });

  it('returns an empty string for a malformed locale instead of throwing', () => {
    expect(formatRelativeTime(at(-MINUTE), '', NOW)).toBe('');
  });
});

describe('isExpired', () => {
  it.each([
    ['1 ms in the past', -1, true],
    ['a day in the past', -DAY, true],
    ['exactly now', 0, false],
    ['1 ms in the future', 1, false],
  ])('%s (offset %d ms) -> %s', (_label, offset, expected) => {
    expect(isExpired(new Date(NOW.getTime() + offset))).toBe(expected);
  });

  it('accepts timestamps and ISO strings', () => {
    expect(isExpired(NOW.getTime() - 1)).toBe(true);
    expect(isExpired(new Date(NOW.getTime() - 1).toISOString())).toBe(true);
    expect(isExpired(new Date(NOW.getTime() + 1).toISOString())).toBe(false);
  });

  it('flips from live to expired once the clock passes the date', () => {
    const deadline = new Date(NOW.getTime() + SECOND);

    expect(isExpired(deadline)).toBe(false);
    jest.advanceTimersByTime(SECOND);
    expect(isExpired(deadline)).toBe(false); // exactly at the deadline
    jest.advanceTimersByTime(1);
    expect(isExpired(deadline)).toBe(true);
  });

  it.each(UNPARSEABLE)('reports %s as NOT expired', (_l, input) => {
    // Current behaviour, reported: `NaN < now` is false, so an unparseable
    // expiry reads as "never expires". Any caller gating an action on
    // isExpired() lets it through for a corrupt date.
    expect(isExpired(input)).toBe(false);
  });

  it('reports null as expired, because it coerces to the epoch', () => {
    expect(isExpired(null as unknown as string)).toBe(true);
  });
});

describe('isToday', () => {
  it.each([
    ['start of today (00:00:00.000)', true, new Date(2026, 3, 5, 0, 0, 0, 0)],
    ['now', true, NOW],
    ['end of today (23:59:59.999)', true, new Date(2026, 3, 5, 23, 59, 59, 999)],
    ['end of yesterday (23:59:59.999)', false, new Date(2026, 3, 4, 23, 59, 59, 999)],
    ['start of tomorrow (00:00:00.000)', false, new Date(2026, 3, 6, 0, 0, 0, 0)],
    ['same day and month, last year', false, new Date(2025, 3, 5, 14, 30)],
    ['same day, next month', false, new Date(2026, 4, 5, 14, 30)],
  ])('%s -> %s', (_label, expected, date) => {
    expect(isToday(date)).toBe(expected);
  });

  it('accepts a local ISO string and a timestamp', () => {
    expect(isToday('2026-04-05T23:59:59.999')).toBe(true);
    expect(isToday(new Date(2026, 3, 5, 1, 0).getTime())).toBe(true);
  });

  it('rolls over at local midnight', () => {
    jest.setSystemTime(new Date(2026, 3, 5, 23, 59, 59, 999));
    const day = new Date(2026, 3, 5, 12, 0);

    expect(isToday(day)).toBe(true);
    jest.advanceTimersByTime(1);
    expect(isToday(day)).toBe(false);
  });

  it.each(UNPARSEABLE)('is false for %s', (_l, input) => {
    expect(isToday(input)).toBe(false);
  });
});

describe('isTomorrow', () => {
  it.each([
    ['start of tomorrow (00:00:00.000)', true, new Date(2026, 3, 6, 0, 0, 0, 0)],
    ['end of tomorrow (23:59:59.999)', true, new Date(2026, 3, 6, 23, 59, 59, 999)],
    ['end of today (23:59:59.999)', false, new Date(2026, 3, 5, 23, 59, 59, 999)],
    ['start of the day after (00:00:00.000)', false, new Date(2026, 3, 7, 0, 0, 0, 0)],
    ['now', false, NOW],
    ['yesterday', false, new Date(2026, 3, 4, 12, 0)],
    ['same day-of-month next month', false, new Date(2026, 4, 6, 12, 0)],
  ])('%s -> %s', (_label, expected, date) => {
    expect(isTomorrow(date)).toBe(expected);
  });

  it.each([
    ['the end of a month', new Date(2026, 0, 31, 22, 0), new Date(2026, 1, 1, 8, 0)],
    ['the end of a year', new Date(2026, 11, 31, 22, 0), new Date(2027, 0, 1, 8, 0)],
    ['a leap-year February', new Date(2028, 1, 28, 22, 0), new Date(2028, 1, 29, 8, 0)],
    ['a non-leap February', new Date(2026, 1, 28, 22, 0), new Date(2026, 2, 1, 8, 0)],
  ])('rolls across %s', (_label, now, tomorrow) => {
    jest.setSystemTime(now);

    expect(isTomorrow(tomorrow)).toBe(true);
    expect(isToday(tomorrow)).toBe(false);
  });

  it('becomes isToday after local midnight (transition)', () => {
    jest.setSystemTime(new Date(2026, 3, 5, 23, 59, 59, 999));
    const morning = new Date(2026, 3, 6, 9, 0);

    expect([isToday(morning), isTomorrow(morning)]).toEqual([false, true]);
    jest.advanceTimersByTime(1);
    expect([isToday(morning), isTomorrow(morning)]).toEqual([true, false]);
  });

  it('does not depend on the previous call (no shared mutable "tomorrow")', () => {
    const date = new Date(2026, 3, 6, 9, 0);

    expect([isTomorrow(date), isTomorrow(date), isTomorrow(date)]).toEqual([true, true, true]);
  });

  it.each(UNPARSEABLE)('is false for %s', (_l, input) => {
    expect(isTomorrow(input)).toBe(false);
  });
});

describe('msUntil', () => {
  it.each([
    ['a future date', 5 * SECOND, 5 * SECOND],
    ['exactly now', 0, 0],
    ['a past date (negative)', -HOUR, -HOUR],
  ])('returns the signed gap for %s', (_label, offset, expected) => {
    expect(msUntil(new Date(NOW.getTime() + offset))).toBe(expected);
  });

  it('agrees across Date, timestamp and ISO input', () => {
    const target = new Date(NOW.getTime() + 1234);

    expect([msUntil(target), msUntil(target.getTime()), msUntil(target.toISOString())]).toEqual([
      1234, 1234, 1234,
    ]);
  });

  it.each(UNPARSEABLE)('returns NaN for %s', (_l, input) => {
    expect(msUntil(input)).toBeNaN();
  });
});

describe('formatCountdown', () => {
  const inMs = (offset: number) => new Date(NOW.getTime() + offset);

  it.each([
    ['already past', -MINUTE, ''],
    ['1 ms past', -1, ''],
    ['exactly now', 0, ''],
    ['1 ms ahead', 1, '< 1m'],
    ['1 ms below a minute', MINUTE - 1, '< 1m'],
    ['exactly 1 minute', MINUTE, '1m'],
    ['1 minute 59 s (floors, never rounds up)', 2 * MINUTE - 1, '1m'],
    ['45 minutes', 45 * MINUTE, '45m'],
    ['1 ms below an hour', HOUR - 1, '59m'],
    ['exactly 1 hour', HOUR, '1h'],
    ['1 hour 1 minute', HOUR + MINUTE, '1h 1m'],
    ['2 hours 15 minutes', 2 * HOUR + 15 * MINUTE, '2h 15m'],
    ['1 ms below a day', DAY - 1, '23h 59m'],
    // No day unit: anything past 24 h keeps counting in hours.
    ['exactly 1 day', DAY, '24h'],
    ['1 day 1 hour 1 minute', DAY + HOUR + MINUTE, '25h 1m'],
    ['3 days', 3 * DAY, '72h'],
  ])('%s (offset %d ms) -> %p', (_label, offset, expected) => {
    expect(formatCountdown(inMs(offset))).toBe(expected);
  });

  it('ticks down to empty as the clock advances', () => {
    const target = inMs(HOUR + 30 * SECOND);
    const seen: string[] = [];

    for (const step of [0, 30 * SECOND, 30 * SECOND, 59 * MINUTE, 30 * SECOND]) {
      jest.advanceTimersByTime(step);
      seen.push(formatCountdown(target));
    }

    expect(seen).toEqual(['1h', '1h', '59m', '< 1m', '']);
  });

  it('accepts timestamps and ISO strings', () => {
    expect(formatCountdown(NOW.getTime() + 90 * MINUTE)).toBe('1h 30m');
    expect(formatCountdown(inMs(90 * MINUTE).toISOString())).toBe('1h 30m');
  });

  it.each(UNPARSEABLE)(
    'renders "NaNh NaNm" for %s (BUG: NaN passes the `<= 0` guard)',
    (_l, input) => {
      // Current behaviour, reported, not endorsed. `msUntil` returns NaN,
      // `NaN <= 0` is false, every later comparison is false too, and the
      // template interpolates NaN. The doc says past dates give ''; an
      // unparseable one reaches the user as literal "NaNh NaNm". This is the same
      // shape as the getCountdown NaN bug in .claude/rules/testing.md. When it is
      // fixed, this expectation should become ''.
      expect(formatCountdown(input)).toBe('NaNh NaNm');
    },
  );
});
