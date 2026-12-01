import { Types } from 'mongoose';

import { OfferStatus } from '../../schemas/offer.schema';
import { reactivationStateOf } from '../offer-status-machine.util';
import {
  USUAL_OFFERS_MAX,
  SHORTCUT_FIELDS,
  USUAL_RECENCY_DAYS,
  USUAL_STATUSES,
  YESTERDAY_OFFERS_MAX,
  YESTERDAY_STATUSES,
  comebackCountOf,
  compareUsual,
  isUsualCandidate,
  isYesterdayStatus,
  pickUsual,
  previousTunisDay,
  repeatableOf,
  toOfferShortcut,
  type ShortcutCandidate,
  type ShortcutRow,
} from '../offer-shortcuts.util';

/**
 * The merchant shortcut rules, pure, over every `OfferStatus`. The route is
 * proved over HTTP in `my-offers-shortcuts.integration.spec.ts`.
 */

const NOW = new Date('2026-11-08T10:00:00.000Z');
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const PAST = new Date(NOW.getTime() - HOUR_MS);
const FUTURE = new Date(NOW.getTime() + HOUR_MS);
const ALL_STATUSES = Object.values(OfferStatus);

const candidate = (extra: Partial<ShortcutCandidate> = {}): ShortcutCandidate => ({
  _id: new Types.ObjectId(),
  status: OfferStatus.EXPIRED,
  availableUntil: PAST,
  reservedQuantity: 0,
  comeback: { seq: 1 },
  isDeleted: false,
  ...extra,
});

it('the caps and the recency are the plan numbers', () => {
  expect([USUAL_OFFERS_MAX, YESTERDAY_OFFERS_MAX, USUAL_RECENCY_DAYS]).toEqual([4, 50, 30]);
});

describe('repeatableOf is the reactivation judgement', () => {
  // Expected per status, with the window passed or open and no reservation.
  const EXPECTED: Record<OfferStatus, { past: string; open: string }> = {
    [OfferStatus.DRAFT]: { past: 'on_sale', open: 'on_sale' },
    [OfferStatus.ACTIVE]: { past: 'yes', open: 'on_sale' },
    [OfferStatus.SOLD_OUT]: { past: 'yes', open: 'yes' },
    [OfferStatus.EXPIRED]: { past: 'yes', open: 'yes' },
    [OfferStatus.CANCELLED]: { past: 'yes', open: 'yes' },
    // Judged EXPIRED past its window; only an administrator lifts it, which
    // the route checks beside this judgement.
    [OfferStatus.SUSPENDED]: { past: 'yes', open: 'on_sale' },
    // Judged EXPIRED past its window; in it, resumed rather than reactivated.
    [OfferStatus.PAUSED]: { past: 'yes', open: 'on_sale' },
  };

  describe.each(ALL_STATUSES)('%s', status => {
    it('window passed, no reservation', () => {
      expect(repeatableOf({ status, availableUntil: PAST, reservedQuantity: 0 }, NOW)).toBe(
        EXPECTED[status].past,
      );
    });

    it('window open, no reservation', () => {
      expect(repeatableOf({ status, availableUntil: FUTURE, reservedQuantity: 0 }, NOW)).toBe(
        EXPECTED[status].open,
      );
    });

    it('a reservation makes a repeatable offer "collecting", and nothing else', () => {
      const got = repeatableOf({ status, availableUntil: PAST, reservedQuantity: 2 }, NOW);
      expect(got).toBe(EXPECTED[status].past === 'yes' ? 'collecting' : 'on_sale');
    });

    it('agrees with reactivationStateOf, which the reactivate route reads', () => {
      for (const availableUntil of [PAST, FUTURE]) {
        for (const reservedQuantity of [0, 1]) {
          const offer = { status, availableUntil, reservedQuantity };
          const state = reactivationStateOf(offer, NOW);
          const want = { not_reactivatable: 'on_sale', reserved: 'collecting', ready: 'yes' };
          expect(repeatableOf(offer, NOW)).toBe(want[state]);
        }
      }
    });
  });

  it('the window ends exactly now: it is over', () => {
    expect(repeatableOf({ status: OfferStatus.ACTIVE, availableUntil: NOW }, NOW)).toBe('yes');
  });

  it('a missing reserved count is 0; an unknown status is never repeatable', () => {
    expect(repeatableOf({ status: OfferStatus.EXPIRED, availableUntil: PAST }, NOW)).toBe('yes');
    expect(repeatableOf({ status: 'archived', availableUntil: PAST }, NOW)).toBe('on_sale');
  });
});

describe('isUsualCandidate', () => {
  const EXPECTED: Record<OfferStatus, { past: boolean; open: boolean }> = {
    [OfferStatus.DRAFT]: { past: false, open: false },
    [OfferStatus.ACTIVE]: { past: true, open: false },
    [OfferStatus.SOLD_OUT]: { past: true, open: true },
    [OfferStatus.EXPIRED]: { past: true, open: true },
    [OfferStatus.CANCELLED]: { past: false, open: false },
    [OfferStatus.SUSPENDED]: { past: false, open: false },
    // The shop's current offer; once the expiry job ends it, it is EXPIRED.
    [OfferStatus.PAUSED]: { past: false, open: false },
  };

  describe.each(ALL_STATUSES)('%s', status => {
    it('window passed', () => {
      expect(isUsualCandidate(candidate({ status, availableUntil: PAST }), NOW)).toBe(
        EXPECTED[status].past,
      );
    });

    it('window open', () => {
      expect(isUsualCandidate(candidate({ status, availableUntil: FUTURE }), NOW)).toBe(
        EXPECTED[status].open,
      );
    });
  });

  it('an active offer whose window ends exactly now is over, so usual', () => {
    expect(
      isUsualCandidate(candidate({ status: OfferStatus.ACTIVE, availableUntil: NOW }), NOW),
    ).toBe(true);
  });

  it.each([
    ['no comeback', { comeback: undefined }],
    ['a null comeback', { comeback: null }],
    ['comeback 0', { comeback: { seq: 0 } }],
    ['an unreadable comeback', { comeback: { seq: 'many' } }],
    ['a reservation held', { reservedQuantity: 1 }],
    ['deleted', { isDeleted: true }],
    ['no window end', { availableUntil: undefined }],
    ['an unreadable window end', { availableUntil: 'not a date' }],
  ] as const)('never with %s', (_name, extra) => {
    expect(isUsualCandidate(candidate(extra as Partial<ShortcutCandidate>), NOW)).toBe(false);
  });

  it('one comeback is enough; a window end as a string is read', () => {
    expect(isUsualCandidate(candidate({ comeback: { seq: 1 } }), NOW)).toBe(true);
    expect(isUsualCandidate(candidate({ availableUntil: PAST.toISOString() }), NOW)).toBe(true);
  });

  it('the 30-day cut: exactly 30 days is in, a millisecond more is out', () => {
    const cut = NOW.getTime() - USUAL_RECENCY_DAYS * DAY_MS;
    expect(isUsualCandidate(candidate({ availableUntil: new Date(cut) }), NOW)).toBe(true);
    expect(isUsualCandidate(candidate({ availableUntil: new Date(cut - 1) }), NOW)).toBe(false);
  });

  it('USUAL_STATUSES, the database filter, is every status a usual offer can be in', () => {
    const accepted = ALL_STATUSES.filter(status =>
      [PAST, FUTURE].some(availableUntil =>
        isUsualCandidate(candidate({ status, availableUntil }), NOW),
      ),
    );
    expect([...USUAL_STATUSES].sort()).toEqual(accepted.sort());
  });
});

describe('ranking', () => {
  const id = (n: number) => new Types.ObjectId(`00000000000000000000000${n}`);
  const DAY1 = new Date(NOW.getTime() - DAY_MS);
  const DAY3 = new Date(NOW.getTime() - 3 * DAY_MS);

  it('most comebacks first, then the latest window end, then the higher id', () => {
    const a = candidate({ _id: id(0), comeback: { seq: 1 }, availableUntil: DAY1 });
    const b = candidate({ _id: id(1), comeback: { seq: 1 }, availableUntil: DAY1 });
    const c = candidate({ _id: id(2), comeback: { seq: 1 }, availableUntil: DAY3 });
    const d = candidate({ comeback: { seq: 2 }, availableUntil: DAY3 });

    expect([a, c, d, b].sort(compareUsual)).toEqual([d, b, a, c]);
  });

  it('on a tie down to the id, either order of the pair gives the same ranking', () => {
    const a = candidate({ _id: id(0), availableUntil: DAY1 });
    const b = candidate({ _id: id(1), availableUntil: DAY1 });

    expect(compareUsual(a, b)).toBeGreaterThan(0);
    expect(compareUsual(b, a)).toBeLessThan(0);
  });

  it('two entries for the same offer compare equal', () => {
    const a = candidate({ _id: id(0) });
    expect(compareUsual(a, { ...a })).toBe(0);
  });

  it('an unreadable window end falls through to the id', () => {
    const a = candidate({ _id: id(0), availableUntil: 'x' });
    const b = candidate({ _id: id(1), availableUntil: DAY1 });
    expect([a, b].sort(compareUsual)).toEqual([b, a]);
  });

  it('pickUsual keeps candidates only, ranked, at most 4', () => {
    const offers = [1, 2, 3, 4, 5].map(seq => candidate({ comeback: { seq } }));
    const noComeback = candidate({ comeback: undefined });
    const cancelled = candidate({ status: OfferStatus.CANCELLED, comeback: { seq: 9 } });

    const got = pickUsual([noComeback, ...offers, cancelled], NOW);

    expect(got.map(comebackCountOf)).toEqual([5, 4, 3, 2]);
    expect(got).toHaveLength(USUAL_OFFERS_MAX);
  });
});

describe('repeat yesterday', () => {
  describe.each(ALL_STATUSES)('%s', status => {
    it('is listed unless a draft or suspended', () => {
      const listed = status !== OfferStatus.DRAFT && status !== OfferStatus.SUSPENDED;
      expect(isYesterdayStatus(status)).toBe(listed);
      expect(YESTERDAY_STATUSES.includes(status)).toBe(listed);
    });
  });

  it('a status outside the enum is never listed', () => {
    expect(isYesterdayStatus('archived')).toBe(false);
    expect(isYesterdayStatus(undefined)).toBe(false);
  });

  // Tunisia is UTC+01:00 all year: its midnight is 23:00Z the day before.
  it.each([
    ['00:00 Tunisia (23:00Z)', '2026-11-07T23:00:00.000Z', '2026-11-06T23:00:00.000Z'],
    [
      '00:30 Tunisia, still the previous UTC day',
      '2026-11-07T23:30:00.000Z',
      '2026-11-06T23:00:00.000Z',
    ],
    ['23:59 Tunisia', '2026-11-08T22:59:00.000Z', '2026-11-06T23:00:00.000Z'],
    [
      '22:59:59Z, one second before Tunisia midnight',
      '2026-11-07T22:59:59.000Z',
      '2026-11-05T23:00:00.000Z',
    ],
    ['noon', '2026-11-08T11:00:00.000Z', '2026-11-06T23:00:00.000Z'],
  ])('at %s the previous day starts at the right instant', (_name, now, start) => {
    const day = previousTunisDay(new Date(now));
    expect(day.start.toISOString()).toBe(start);
    expect(day.end.getTime() - day.start.getTime()).toBe(DAY_MS);
  });

  it('does not depend on the zone the process runs in', () => {
    const original = process.env['TZ'];
    try {
      const results = ['America/New_York', 'Asia/Tokyo', 'UTC'].map(zone => {
        process.env['TZ'] = zone;
        return previousTunisDay(new Date('2026-11-07T23:30:00.000Z')).start.toISOString();
      });
      expect(new Set(results)).toEqual(new Set(['2026-11-06T23:00:00.000Z']));
    } finally {
      if (original === undefined) {
        delete process.env['TZ'];
      } else {
        process.env['TZ'] = original;
      }
    }
  });
});

describe('toOfferShortcut', () => {
  const shopId = new Types.ObjectId();
  /** A row as the read returns it; `extra` may hold shapes a stored document can have. */
  const row = (extra: Record<string, unknown> = {}): ShortcutRow =>
    ({
      _id: new Types.ObjectId('0000000000000000000000aa'),
      title: 'Panier du jour',
      type: 'surprise_bag' as ShortcutRow['type'],
      images: ['https://img.test/a.jpg', 'https://img.test/b.jpg'],
      pricing: {
        originalPrice: 20,
        discountedPrice: 8,
        discountPercentage: 60,
        currency: 'TND' as ShortcutRow['pricing']['currency'],
      },
      totalQuantity: 5,
      reservedQuantity: 0,
      availableFrom: new Date('2026-11-07T08:00:00.000Z'),
      availableUntil: new Date('2026-11-07T10:00:00.000Z'),
      pickupTimeSlots: [{ startTime: '09:00', endTime: '11:00' }],
      status: OfferStatus.EXPIRED,
      comeback: { seq: 2 },
      establishmentId: shopId,
      ...extra,
    }) as ShortcutRow;

  it('builds the card with the first image, the shop name and repeatable', () => {
    const names = new Map([[shopId.toHexString(), 'Boulangerie du Lac']]);
    expect(toOfferShortcut(row(), names, NOW)).toEqual({
      id: '0000000000000000000000aa',
      title: 'Panier du jour',
      type: 'surprise_bag',
      image: 'https://img.test/a.jpg',
      pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
      totalQuantity: 5,
      availableFrom: '2026-11-07T08:00:00.000Z',
      availableUntil: '2026-11-07T10:00:00.000Z',
      pickupTimeSlots: [{ startTime: '09:00', endTime: '11:00' }],
      status: OfferStatus.EXPIRED,
      comebackCount: 2,
      establishment: { id: shopId.toHexString(), name: 'Boulangerie du Lac' },
      repeatable: 'yes',
    });
  });

  it.each([
    ['no images', { images: [] }],
    ['an empty first image', { images: ['', 'https://img.test/b.jpg'] }],
    ['images that are not a list', { images: 'https://img.test/a.jpg' }],
    ['no images field', { images: undefined }],
  ])('omits the image for %s', (_name, extra) => {
    expect(toOfferShortcut(row(extra), new Map(), NOW)).not.toHaveProperty('image');
  });

  it('a shop missing from the names gets an empty name; no slots is an empty list', () => {
    const card = toOfferShortcut(row({ pickupTimeSlots: undefined }), new Map(), NOW);
    expect(card.establishment).toEqual({ id: shopId.toHexString(), name: '' });
    expect(card.pickupTimeSlots).toEqual([]);
  });

  it('drops the slot counters', () => {
    const slots = [{ startTime: '09:00', endTime: '11:00', maxOrders: 5, currentOrders: 3 }];
    expect(
      toOfferShortcut(row({ pickupTimeSlots: slots }), new Map(), NOW).pickupTimeSlots,
    ).toEqual([{ startTime: '09:00', endTime: '11:00' }]);
  });

  it('a date read back as a string is sent as ISO; an unreadable one as it is', () => {
    const card = toOfferShortcut(
      row({ availableFrom: '2026-11-07T08:00:00Z', availableUntil: 'soon' }),
      new Map(),
      NOW,
    );
    expect(card.availableFrom).toBe('2026-11-07T08:00:00.000Z');
    expect(card.availableUntil).toBe('soon');
  });

  it('no comeback is a count of 0', () => {
    expect(toOfferShortcut(row({ comeback: undefined }), new Map(), NOW).comebackCount).toBe(0);
  });

  it('SHORTCUT_FIELDS, the read projection, keeps everything the card is built from', () => {
    // A stored offer with fields the card never shows, and a reservation so
    // `repeatable` depends on `reservedQuantity` too.
    const stored = row({
      reservedQuantity: 1,
      comeback: { seq: 3, at: NOW, reason: 'expired' },
      description: 'Invendus du jour.',
      viewCount: 12,
    }) as unknown as Record<string, unknown>;
    // MongoDB's inclusion projection, top-level and dotted paths.
    const projected: Record<string, unknown> = {};
    for (const path of SHORTCUT_FIELDS.split(' ')) {
      const [head = '', sub] = path.split('.');
      if (!(head in stored)) {
        continue;
      }
      const value = stored[head];
      projected[head] =
        sub === undefined
          ? value
          : { ...(projected[head] as object), [sub]: (value as Record<string, unknown>)[sub] };
    }
    const names = new Map([[shopId.toHexString(), 'Boulangerie du Lac']]);

    const fromProjection = toOfferShortcut(projected as unknown as ShortcutRow, names, NOW);

    expect(fromProjection).toEqual(toOfferShortcut(stored as unknown as ShortcutRow, names, NOW));
    expect(fromProjection.repeatable).toBe('collecting');
    expect(projected).not.toHaveProperty('description');
  });
});
