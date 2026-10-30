import { pickupPhraseOf } from '../pickup-phrase';

/** 11:00 in Tunis (UTC+1 all year). */
const NOW = new Date('2026-10-29T10:00:00.000Z');
const at = (iso: string) => new Date(iso);

describe('pickupPhraseOf', () => {
  it.each([
    ['a window later today', '2026-10-29T11:00:00Z', '2026-10-29T17:00:00Z', 'pickupToday', null],
    [
      'a window open since yesterday, ending today',
      '2026-10-28T08:00:00Z',
      '2026-10-29T19:00:00Z',
      'pickupToday',
      null,
    ],
    [
      'a window ending at exactly 00:00 tomorrow',
      '2026-10-29T17:00:00Z',
      '2026-10-29T23:00:00Z',
      'pickupToday',
      null,
    ],
    ['a window tomorrow', '2026-10-30T08:00:00Z', '2026-10-30T11:00:00Z', 'pickupTomorrow', null],
    [
      'a window in three days',
      '2026-11-01T08:00:00Z',
      '2026-11-01T11:00:00Z',
      'pickupDate',
      '2026-11-01T08:00:00Z',
    ],
    [
      'an overnight window from tonight',
      '2026-10-29T21:00:00Z',
      '2026-10-30T00:00:00Z',
      'pickupDate',
      '2026-10-30T00:00:00Z',
    ],
    [
      'a window open for several days',
      '2026-10-28T08:00:00Z',
      '2026-11-01T17:00:00Z',
      'pickupDate',
      '2026-11-01T17:00:00Z',
    ],
    [
      'an overnight window from tomorrow night',
      '2026-10-30T21:00:00Z',
      '2026-10-31T01:00:00Z',
      'pickupDate',
      '2026-10-31T01:00:00Z',
    ],
  ])('%s', (_label, from, until, slot, date) => {
    const phrase = pickupPhraseOf(at(from), at(until), NOW);

    expect(phrase.slot).toBe(slot);
    expect(phrase.until).toEqual(at(until));
    if (phrase.slot === 'pickupTomorrow') {
      expect(phrase.from).toEqual(at(from));
    }
    if (phrase.slot === 'pickupDate') {
      expect(phrase.date).toEqual(at(date ?? ''));
    }
  });

  it('turns tomorrow into today at midnight in Tunis, not in UTC', () => {
    const from = at('2026-10-30T08:00:00Z');
    const until = at('2026-10-30T11:00:00Z');

    expect(pickupPhraseOf(from, until, at('2026-10-29T22:59:59Z')).slot).toBe('pickupTomorrow');
    expect(pickupPhraseOf(from, until, at('2026-10-29T23:00:00Z')).slot).toBe('pickupToday');
  });
});

describe('pickupPhraseOf: the Tunis calendar, whatever the server clock says', () => {
  const originalTz = process.env['TZ'];
  afterEach(() => {
    if (originalTz === undefined) {
      delete process.env['TZ'];
    } else {
      process.env['TZ'] = originalTz;
    }
  });

  it.each(['UTC', 'America/Los_Angeles', 'Pacific/Kiritimati'])(
    'names tomorrow by the Tunis day with the server in %s',
    zone => {
      process.env['TZ'] = zone;
      // 00:30 on 30 Oct in Tunis; 23:30 on 29 Oct in UTC.
      const now = at('2026-10-29T23:30:00Z');
      expect(pickupPhraseOf(at('2026-10-31T07:00:00Z'), at('2026-10-31T10:00:00Z'), now).slot).toBe(
        'pickupTomorrow',
      );
      expect(pickupPhraseOf(at('2026-10-30T07:00:00Z'), at('2026-10-30T10:00:00Z'), now).slot).toBe(
        'pickupToday',
      );
    },
  );
});

describe('pickupPhraseOf: an unreadable start', () => {
  it('is read as already started (today), never as a far-off day', () => {
    expect(pickupPhraseOf(new Date(NaN), at('2026-10-29T17:00:00Z'), NOW)).toEqual({
      slot: 'pickupToday',
      until: at('2026-10-29T17:00:00Z'),
    });
  });
});
