import { ENGINE_NUMERIC_SETTING_BOUNDS, ENGINE_NUMERIC_SETTINGS } from '@foodwaste/shared';

import {
  apiFieldErrors,
  apiStatus,
  changedSlotCount,
  isOfferId,
  isOfferNotFound,
  isStaleVersion,
  readCopy,
  responseViolations,
  sameSettings,
  settingsProblems,
  shownRate,
  toCopyPayload,
  tunisDay,
  tunisDayRange,
  violationsBySlot,
  wordingChanged,
} from '../notification-engine';

import type { EngineSettings } from '@/types/notification-engine';

const DEFAULTS: EngineSettings = {
  types: { favorite_back: { enabled: true } },
  quietHours: { start: '22:00', end: '08:00' },
  maxPromotionalPerDay: 3,
  peoplePerBag: 3,
  waveIntervalMinutes: 10,
  maxWaves: 3,
  settleMinutes: 2,
  minMinutesBeforePickupEnds: 30,
  scarcityMaxLeft: 5,
};

describe('tunisDay / tunisDayRange', () => {
  it('reads the Tunis calendar, not UTC: 23:30 UTC is already the next day in Tunis (UTC+1)', () => {
    expect(tunisDay(new Date('2026-11-02T23:30:00Z'))).toBe('2026-11-03');
    expect(tunisDay(new Date('2026-11-02T22:59:00Z'))).toBe('2026-11-02');
  });

  it.each([
    [1, '2026-11-02', '2026-11-02'],
    [7, '2026-10-27', '2026-11-02'],
    [30, '2026-10-04', '2026-11-02'],
    [90, '2026-08-05', '2026-11-02'],
  ])('%i days end today and include it', (days, from, to) => {
    expect(tunisDayRange(days, new Date('2026-11-02T10:00:00Z'))).toEqual({ from, to });
  });

  it('never asks for more than the route allows (92 days) or fewer than one', () => {
    const now = new Date('2026-11-02T10:00:00Z');
    expect(tunisDayRange(500, now).from).toBe(tunisDayRange(92, now).from);
    expect(tunisDayRange(0, now)).toEqual({ from: '2026-11-02', to: '2026-11-02' });
  });

  it('reads the date from its parts, whatever order and separators the runtime formats it in', () => {
    // Another ICU build may format en-CA as 02/11/2026: the day must not depend on that string.
    // `format` is a getter returning a bound function; the lib types it as a method.
    const prototype = Intl.DateTimeFormat.prototype as unknown as { format: unknown };
    const format = jest.spyOn(prototype, 'format', 'get').mockReturnValue(() => '02/11/2026');
    try {
      const now = new Date('2026-11-02T10:00:00Z');
      expect(tunisDay(now)).toBe('2026-11-02');
      expect(tunisDayRange(7, now)).toEqual({ from: '2026-10-27', to: '2026-11-02' });
    } finally {
      format.mockRestore();
    }
  });

  it('crosses a month and a year boundary by calendar days', () => {
    expect(tunisDayRange(7, new Date('2027-01-03T10:00:00Z'))).toEqual({
      from: '2026-12-28',
      to: '2027-01-03',
    });
  });
});

describe('shownRate', () => {
  it.each([
    [0.31, 99, null],
    [0.31, 100, 0.31],
    [0, 100, 0],
    [0.5, 0, null],
    [NaN, 500, null],
  ])('rate %p over %i sent -> %p', (rate, sent, expected) => {
    expect(shownRate(rate, sent)).toBe(expected);
  });
});

describe('settingsProblems', () => {
  it('finds nothing in the code defaults', () => {
    expect(settingsProblems(DEFAULTS)).toEqual([]);
  });

  describe.each(ENGINE_NUMERIC_SETTINGS)('%s', field => {
    const { min, max } = ENGINE_NUMERIC_SETTING_BOUNDS[field];
    it.each([
      [min - 1, true],
      [min, false],
      [max, false],
      [max + 1, true],
      [min + 0.5, true],
      [NaN, true],
    ])('%p refused: %p', (value, refused) => {
      const problems = settingsProblems({ ...DEFAULTS, [field]: value });
      expect(problems).toEqual(refused ? [{ field, kind: 'range', min, max }] : []);
    });
  });

  it.each([
    [{ start: '19:59', end: '08:00' }, 'quietRange'],
    [{ start: '20:00', end: '10:00' }, null],
    [{ start: '23:59', end: '06:00' }, 'quietShort'],
    [{ start: '22:00', end: '06:00' }, null],
    [{ start: '22:00', end: '10:01' }, 'quietRange'],
    [{ start: '', end: '08:00' }, 'quietRange'],
  ])('quiet hours %p -> %p', (quietHours, kind) => {
    const problems = settingsProblems({ ...DEFAULTS, quietHours });
    expect(problems).toEqual(kind === null ? [] : [{ field: 'quietHours', kind }]);
  });
});

describe('sameSettings', () => {
  it('is true for a copy and false for any one changed field', () => {
    expect(sameSettings(DEFAULTS, JSON.parse(JSON.stringify(DEFAULTS)) as EngineSettings)).toBe(
      true,
    );
    expect(sameSettings(DEFAULTS, { ...DEFAULTS, maxWaves: 4 })).toBe(false);
    expect(
      sameSettings(DEFAULTS, { ...DEFAULTS, quietHours: { start: '22:00', end: '07:00' } }),
    ).toBe(false);
    expect(
      sameSettings(DEFAULTS, { ...DEFAULTS, types: { favorite_back: { enabled: false } } }),
    ).toBe(false);
  });

  it('tells the price-reduced switch apart, reading a missing one as on', () => {
    const on = {
      ...DEFAULTS,
      types: { favorite_back: { enabled: true }, price_reduced: { enabled: true } },
    };
    const off = {
      ...DEFAULTS,
      types: { favorite_back: { enabled: true }, price_reduced: { enabled: false } },
    };
    const absent = { ...DEFAULTS, types: { favorite_back: { enabled: true } } };
    expect(sameSettings(on, off)).toBe(false);
    expect(sameSettings(absent, on)).toBe(true);
    expect(sameSettings(absent, off)).toBe(false);
  });
});

describe('readCopy / toCopyPayload', () => {
  it('reads frame and phrase slots per locale and writes them back in the API shape', () => {
    const api = {
      en: { body: 'B {shop} {price} {pickup}', phrases: { stockScarce: 'Only {left}' } },
      ar: { title: 'T' },
    };
    const copy = readCopy(api);
    expect(copy).toEqual({
      en: { body: 'B {shop} {price} {pickup}', stockScarce: 'Only {left}' },
      fr: {},
      ar: { title: 'T' },
    });
    expect(toCopyPayload(copy)).toEqual(api);
  });

  it('sends each text trimmed, as the server stores it, so surrounding spaces alone change nothing', () => {
    const typed = { title: '  Hi {emoji} ', stockScarce: '\tOnly {left}\n' };
    expect(toCopyPayload({ en: typed, fr: {}, ar: {} })).toEqual({
      en: { title: 'Hi {emoji}', phrases: { stockScarce: 'Only {left}' } },
    });
  });

  it('drops what is not a string on a known slot and anything outside the three locales', () => {
    expect(
      readCopy({
        en: { title: 7, phrases: { stockScarce: null, nope: 'x' }, nope: 'x' },
        de: { title: 'x' },
        fr: 'x',
      }),
    ).toEqual({ en: {}, fr: {}, ar: {} });
    expect(readCopy(null)).toEqual({ en: {}, fr: {}, ar: {} });
    expect(toCopyPayload({ en: {}, fr: {}, ar: {} })).toEqual({});
  });

  it('keeps an emptied slot as an override (the server refuses it, the editor shows why)', () => {
    expect(toCopyPayload({ en: { title: '' }, fr: {}, ar: {} })).toEqual({
      en: { title: '' },
    });
  });
});

describe('wordingChanged (what counts as an unsaved change)', () => {
  const defaults = readCopy({
    en: { title: 'Back {emoji}', phrases: { stockScarce: 'Only {left} left' } },
    fr: { title: 'Retour {emoji}' },
    ar: { title: 'رجع {emoji}' },
  });
  const none = readCopy({});

  it.each([
    ['nothing typed', none, none, true],
    [
      'a slot typed back to its default text',
      readCopy({ en: { title: 'Back {emoji}' } }),
      none,
      true,
    ],
    [
      'the same text with spaces around it',
      readCopy({ fr: { title: '  Retour {emoji} ' } }),
      none,
      true,
    ],
    [
      'a phrase typed back to its default',
      readCopy({ en: { phrases: { stockScarce: 'Only {left} left' } } }),
      none,
      true,
    ],
    ['another title', readCopy({ en: { title: 'Hi {emoji}' } }), none, false],
    [
      'another phrase in one language',
      readCopy({ ar: { phrases: { stockScarce: 'x {left}' } } }),
      none,
      false,
    ],
    [
      'a stored override reset to the default',
      none,
      readCopy({ en: { title: 'Hi {emoji}' } }),
      false,
    ],
    [
      'a slot emptied (the server refuses it, but it is a change)',
      readCopy({ en: { title: '' } }),
      none,
      false,
    ],
  ])('%s: same = %p (draft, then saved)', (_, a, b, same) => {
    expect(wordingChanged(a, b, defaults)).toBe(!same);
  });

  it.each([
    [
      'a stored override with the default text, reset',
      none,
      readCopy({ en: { title: 'Back {emoji}' } }),
      true,
    ],
    [
      'the same override kept',
      readCopy({ en: { title: 'Back {emoji}' } }),
      readCopy({ en: { title: 'Back {emoji}' } }),
      false,
    ],
    [
      'the default typed into a slot with no override',
      readCopy({ en: { title: 'Back {emoji}' } }),
      none,
      false,
    ],
  ])('%s: changed = %p (draft, then saved)', (_, draft, saved, changed) => {
    expect(wordingChanged(draft, saved, defaults)).toBe(changed);
  });
});

describe('changedSlotCount', () => {
  const defaults = readCopy({
    en: { title: 'Back {emoji}', phrases: { stockScarce: 'Only {left} left' } },
    fr: { title: 'Retour {emoji}' },
    ar: { title: 'رجع {emoji}' },
  });

  it('counts the slots whose text differs from the code default, in every locale', () => {
    const copy = readCopy({
      en: { title: 'Your bag is back {emoji}', phrases: { stockScarce: 'Just {left} left' } },
      fr: { title: 'Votre panier {emoji}' },
      ar: {},
    });
    expect(changedSlotCount(copy, defaults)).toBe(3);
  });

  it('does not count a slot set to the default text, even with other surrounding spaces', () => {
    const copy = readCopy({
      en: { title: ' Back {emoji} ', phrases: { stockScarce: 'Only {left} left' } },
      fr: { title: 'Retour {emoji}' },
      ar: { title: 'رجع {emoji}' },
    });
    expect(changedSlotCount(copy, defaults)).toBe(0);
  });

  it('counts nothing for no override', () => {
    expect(changedSlotCount({ en: {}, fr: {}, ar: {} }, defaults)).toBe(0);
  });
});

describe('violationsBySlot', () => {
  const v = (field: string, code = 'NOTIFICATION_COPY_EMPTY') => ({
    field,
    code,
    params: {},
    message: 'm',
  });

  it('files frame and phrase violations under locale.slot, the rest under form', () => {
    const map = violationsBySlot([
      v('copy.en.body'),
      v('copy.fr.phrases.stockScarce'),
      v('copy.fr.phrases.stockScarce', 'NOTIFICATION_COPY_EMOJI'),
      v('copy'),
      v('copy.de.title'),
      v('copy.en.phrases.nope'),
    ]);
    expect(map.get('en.body')).toHaveLength(1);
    expect(map.get('fr.stockScarce')).toHaveLength(2);
    expect(map.get('form')).toHaveLength(3);
  });
});

describe('request errors', () => {
  const refused = {
    response: {
      status: 400,
      data: {
        code: 'VALIDATION_FAILED',
        errors: [
          {
            field: 'copy.en.body',
            code: 'NOTIFICATION_COPY_TOKEN_REQUIRED',
            message: 'm',
            params: { token: '{shop}' },
          },
          { field: 'copy.en.title', code: 'NOTIFICATION_COPY_EMPTY', message: 'm2' },
          { field: 7, code: 'X', message: 'm' },
          'junk',
        ],
      },
    },
  };

  it('reads translated field errors, defaulting absent params', () => {
    expect(responseViolations(refused)).toEqual([
      {
        field: 'copy.en.body',
        code: 'NOTIFICATION_COPY_TOKEN_REQUIRED',
        message: 'm',
        params: { token: '{shop}' },
      },
      { field: 'copy.en.title', code: 'NOTIFICATION_COPY_EMPTY', message: 'm2', params: {} },
    ]);
    expect(apiFieldErrors(refused)).toEqual({ 'copy.en.body': 'm', 'copy.en.title': 'm2' });
  });

  it('finds nothing in a failure that never got an answer', () => {
    const offline = new Error('Network Error');
    expect(responseViolations(offline)).toEqual([]);
    expect(apiStatus(offline)).toBeUndefined();
    expect(isStaleVersion(offline)).toBe(false);
  });

  it('reads "no such offer" only from the OFFER_NOT_FOUND code, not from any 404', () => {
    const notFound = (code?: string) => ({
      response: { status: 404, data: code === undefined ? 'Cannot POST' : { status: 404, code } },
    });
    expect(isOfferNotFound(notFound('OFFER_NOT_FOUND'))).toBe(true);
    expect(isOfferNotFound(notFound('NOT_FOUND'))).toBe(false);
    expect(isOfferNotFound(notFound())).toBe(false);
    expect(isOfferNotFound(new Error('Network Error'))).toBe(false);
  });

  it('tells a stale version (409) from any other refusal', () => {
    expect(isStaleVersion({ response: { status: 409 } })).toBe(true);
    expect(isStaleVersion(refused)).toBe(false);
  });
});

describe('isOfferId', () => {
  it.each([
    ['6721f0aa11bb22cc33dd44ee', true],
    [' 6721F0AA11BB22CC33DD44EE ', true],
    ['6721f0aa11bb22cc33dd44e', false],
    ['6721f0aa11bb22cc33dd44eg', false],
    ['', false],
  ])('%p -> %p', (value, ok) => {
    expect(isOfferId(value)).toBe(ok);
  });
});
