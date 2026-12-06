import { OfferStatus } from '@foodwaste/shared';
import { Types } from 'mongoose';

import {
  DAY_ACTIONS,
  DAY_OFFER_ACTIONS,
  DAY_STATES,
  dayActions,
  dayOfferRefusal,
  dayPlan,
  dayRefusal,
  pickupEndsAt,
  saleRefusal,
  shopMoment,
  type DailyBagAction,
  type DayAction,
  type DayOfferRefs,
  type DayPlanListing,
  type DayRecord,
  type DayState,
  type ShopMoment,
} from '../day-plan.util';
import { WEEKDAYS } from '../bag-listing-setup.util';

const WEEK = Object.fromEntries(WEEKDAYS.map(day => [day, { enabled: true, quantity: 8 }]));

/** Active and complete: pickup 19:00-21:00, eight bags every day. */
const LISTING: DayPlanListing = {
  status: 'active',
  name: 'Panier du soir',
  description: 'Viennoiseries et pains invendus de la journee.',
  pricing: { originalPrice: 20 },
  valuePromise: { originalPrice: 20 },
  pickupWindow: { start: '19:00', end: '21:00' },
  saleTime: '18:30',
  weekly: WEEK,
};

/** Wednesday 2 December 2026, at `hhmm` in Tunis. */
const at = (hhmm: string): ShopMoment => {
  const [h, m] = hhmm.split(':').map(Number);
  return { date: '2026-12-02', weekday: 'wednesday', minute: (h ?? 0) * 60 + (m ?? 0) };
};

const OFFER = new Types.ObjectId();

describe('shopMoment', () => {
  it.each<[string, ShopMoment]>([
    // Tunis is UTC+1 all year.
    ['2026-12-02T17:00:00.000Z', { date: '2026-12-02', weekday: 'wednesday', minute: 18 * 60 }],
    ['2026-12-02T23:30:00.000Z', { date: '2026-12-03', weekday: 'thursday', minute: 30 }],
    ['2026-12-02T22:59:00.000Z', { date: '2026-12-02', weekday: 'wednesday', minute: 1439 }],
    ['2026-12-06T23:00:00.000Z', { date: '2026-12-07', weekday: 'monday', minute: 0 }],
    ['2026-12-06T12:00:00.000Z', { date: '2026-12-06', weekday: 'sunday', minute: 13 * 60 }],
  ])('%s is %o in Tunis', (iso, moment) => {
    expect(shopMoment(new Date(iso))).toEqual(moment);
  });

  it('refuses an invalid date rather than guess a day', () => {
    expect(() => shopMoment(new Date(NaN))).toThrow(RangeError);
  });
});

describe('pickupEndsAt', () => {
  it.each<[{ start: string; end: string }, string]>([
    [{ start: '19:00', end: '21:00' }, '2026-12-02T20:00:00.000Z'],
    [{ start: '00:00', end: '00:30' }, '2026-12-01T23:30:00.000Z'],
    // An end of 00:00 is that night's midnight, the next day's start.
    [{ start: '22:00', end: '00:00' }, '2026-12-02T23:00:00.000Z'],
    [{ start: '00:00', end: '00:00' }, '2026-12-02T23:00:00.000Z'],
  ])('pickup %o on 2026-12-02 ends at %s', (window, iso) => {
    expect(pickupEndsAt('2026-12-02', window).toISOString()).toBe(iso);
  });
});

describe('dayPlan', () => {
  it('a day nobody acted on follows the week', () => {
    expect(dayPlan(LISTING, null, at('18:00'), null)).toEqual({
      state: 'planned',
      quantity: 8,
      pickupOver: false,
    });
  });

  it('a day the week leaves off is not scheduled, with that day’s quantity', () => {
    const listing = { ...LISTING, weekly: { ...WEEK, wednesday: { enabled: false, quantity: 5 } } };

    expect(dayPlan(listing, null, at('18:00'), null)).toEqual({
      state: 'not_scheduled',
      quantity: 5,
      pickupOver: false,
    });
  });

  it('a quantity for today beats the week, even on a day the week leaves off', () => {
    const off = { ...LISTING, weekly: { ...WEEK, wednesday: { enabled: false, quantity: 5 } } };

    expect(dayPlan(LISTING, { quantity: 3 }, at('18:00'), null)).toEqual({
      state: 'adjusted',
      quantity: 3,
      pickupOver: false,
    });
    expect(dayPlan(off, { quantity: 3 }, at('18:00'), null)).toEqual({
      state: 'adjusted',
      quantity: 3,
      pickupOver: false,
    });
  });

  it('a record with nothing decided is still the week’s plan', () => {
    expect(dayPlan(LISTING, { skipped: false, quantity: null }, at('18:00'), null).state).toBe(
      'planned',
    );
  });

  // Each row: the record, the listing change, and the state that wins.
  it.each<[string, DayRecord | null, Partial<DayPlanListing>, string, DayState]>([
    [
      'published beats everything',
      { offerId: OFFER, skipped: true },
      { status: 'inactive' },
      '22:00',
      'published',
    ],
    ['the pickup end beats the listing', null, { status: 'inactive' }, '21:00', 'ended'],
    ['the pickup end beats a pause', { skipped: true }, {}, '21:00', 'ended'],
    ['one minute before the end is still open', null, {}, '20:59', 'planned'],
    [
      'a midnight end is open at 23:59',
      null,
      { pickupWindow: { start: '22:00', end: '00:00' } },
      '23:59',
      'planned',
    ],
    ['a switched-off bag', { skipped: true }, { status: 'inactive' }, '18:00', 'switched_off'],
    [
      'a bag waiting for its setup',
      null,
      { status: 'setup_needed', pricing: null },
      '18:00',
      'setup_needed',
    ],
    [
      'an active bag whose promise is for another price',
      null,
      { valuePromise: { originalPrice: 15 } },
      '18:00',
      'setup_needed',
    ],
    [
      'a setup bag with no window has no end',
      null,
      { status: 'setup_needed', pickupWindow: null },
      '23:59',
      'setup_needed',
    ],
    [
      'a pause beats a failure and a quantity',
      { skipped: true, quantity: 3, failure: { code: 'SHOP_PAUSED' } },
      {},
      '18:00',
      'paused',
    ],
    [
      'a failure beats a quantity',
      { quantity: 3, failure: { code: 'SHOP_PAUSED' } },
      {},
      '18:00',
      'failed',
    ],
  ])('%s', (_label, day, change, time, state) => {
    // A day with an offer has it live and on sale here.
    const offer = day?.offerId ? { status: OfferStatus.ACTIVE } : null;
    expect(dayPlan({ ...LISTING, ...change }, day, at(time), offer).state).toBe(state);
  });

  // The offer speaks for a day on sale: cancelled reads cancelled; any other status, published.
  const STATE_BY_OFFER_STATUS: Record<OfferStatus, DayState> = {
    [OfferStatus.CANCELLED]: 'cancelled',
    [OfferStatus.ACTIVE]: 'published',
    [OfferStatus.SOLD_OUT]: 'published',
    [OfferStatus.PAUSED]: 'published',
    [OfferStatus.SUSPENDED]: 'published',
    [OfferStatus.EXPIRED]: 'published',
    [OfferStatus.DRAFT]: 'published',
  };

  it.each(Object.values(OfferStatus))('a day whose offer is %s', status => {
    expect(dayPlan(LISTING, { offerId: OFFER }, at('18:00'), { status }).state).toBe(
      STATE_BY_OFFER_STATUS[status],
    );
  });

  it('a day whose offer is gone is not on sale: it reads as the day would without it', () => {
    expect(dayPlan(LISTING, { offerId: OFFER }, at('18:00'), null).state).toBe('planned');
    expect(dayPlan(LISTING, { offerId: OFFER, quantity: 3 }, at('18:00'), null)).toEqual({
      state: 'adjusted',
      quantity: 3,
      pickupOver: false,
    });
    expect(dayPlan(LISTING, { offerId: OFFER }, at('21:00'), null).state).toBe('ended');
  });

  it('cancelled beats everything published beats: the switch, a pause, the pickup end', () => {
    const plan = dayPlan(
      { ...LISTING, status: 'inactive' },
      { offerId: OFFER, skipped: true, failure: { code: 'SHOP_PAUSED' } },
      at('22:00'),
      { status: OfferStatus.CANCELLED },
    );

    expect(plan).toEqual({ state: 'cancelled', quantity: 8, pickupOver: true });
  });

  it('an offer status is read only for a day that has an offer', () => {
    expect(dayPlan(LISTING, null, at('18:00'), { status: OfferStatus.CANCELLED }).state).toBe(
      'planned',
    );
  });

  it('a setup bag with no week has no quantity', () => {
    expect(
      dayPlan({ ...LISTING, status: 'setup_needed', weekly: null }, null, at('18:00'), null),
    ).toEqual({ state: 'setup_needed', quantity: null, pickupOver: false });
  });

  it('names every state it can derive', () => {
    expect([...DAY_STATES].sort()).toEqual(
      [
        'adjusted',
        'cancelled',
        'ended',
        'failed',
        'not_scheduled',
        'paused',
        'planned',
        'published',
        'setup_needed',
        'switched_off',
      ].sort(),
    );
  });
});

describe('dayRefusal', () => {
  /** What each action is told in each state; null means it goes ahead. */
  const TABLE: Record<DayState, Record<DayAction, string | null>> = {
    planned: { publish: null, quantity: null, pause: null, resume: 'DAILY_BAG_STATE_UNCHANGED' },
    adjusted: { publish: null, quantity: null, pause: null, resume: 'DAILY_BAG_STATE_UNCHANGED' },
    not_scheduled: {
      publish: null,
      quantity: null,
      pause: null,
      resume: 'DAILY_BAG_STATE_UNCHANGED',
    },
    failed: { publish: null, quantity: null, pause: null, resume: 'DAILY_BAG_STATE_UNCHANGED' },
    paused: {
      publish: 'DAILY_BAG_PAUSED_TODAY',
      quantity: null,
      pause: 'DAILY_BAG_STATE_UNCHANGED',
      resume: null,
    },
    // On sale: today's quantity changes the offer's total; the offer pauses on its own routes.
    published: {
      publish: 'DAILY_BAG_ALREADY_PUBLISHED',
      quantity: null,
      pause: 'DAILY_BAG_ALREADY_PUBLISHED',
      resume: 'DAILY_BAG_ALREADY_PUBLISHED',
    },
    // Cancelled: putting it on sale reopens the same offer, and the number is
    // still the offer's total; it has nothing on sale to pause or resume.
    cancelled: {
      publish: null,
      quantity: null,
      pause: 'DAILY_BAG_CANCELLED',
      resume: 'DAILY_BAG_CANCELLED',
    },
    ended: {
      publish: 'DAILY_BAG_WINDOW_OVER',
      quantity: 'DAILY_BAG_WINDOW_OVER',
      pause: 'DAILY_BAG_WINDOW_OVER',
      resume: 'DAILY_BAG_WINDOW_OVER',
    },
    switched_off: {
      publish: 'DAILY_BAG_SWITCHED_OFF',
      quantity: 'DAILY_BAG_SWITCHED_OFF',
      pause: 'DAILY_BAG_SWITCHED_OFF',
      resume: 'DAILY_BAG_SWITCHED_OFF',
    },
    setup_needed: {
      publish: 'DAILY_BAG_SETUP_NEEDED',
      quantity: 'DAILY_BAG_SETUP_NEEDED',
      pause: 'DAILY_BAG_SETUP_NEEDED',
      resume: 'DAILY_BAG_SETUP_NEEDED',
    },
  };

  const cases = DAY_STATES.flatMap(state =>
    DAY_ACTIONS.map(action => [state, action, TABLE[state][action]] as const),
  );

  it.each(cases)('%s, %s: %s', (state, action, code) => {
    const listing = { ...LISTING, ...(state === 'setup_needed' && { name: '' }) };

    expect(dayRefusal(action, { state, quantity: 8, pickupOver: state === 'ended' }, listing)).toBe(
      code,
    );
  });

  it.each<[DayState]>([['published'], ['cancelled']])(
    'once the pickup has ended nothing changes, even %s',
    state => {
      for (const action of DAY_ACTIONS) {
        expect(dayRefusal(action, { state, quantity: 8, pickupOver: true }, LISTING)).toBe(
          'DAILY_BAG_WINDOW_OVER',
        );
      }
    },
  );

  it('a bag on sale reads its pickup as over from the clock, as an unsold one does', () => {
    const live = { status: OfferStatus.ACTIVE };
    const plan = dayPlan(LISTING, { offerId: OFFER }, at('21:00'), live);

    expect(plan).toEqual({ state: 'published', quantity: 8, pickupOver: true });
    expect(dayPlan(LISTING, { offerId: OFFER }, at('20:59'), live).pickupOver).toBe(false);
  });

  it('a bag missing only its promise is told to give it', () => {
    const listing = { ...LISTING, valuePromise: { originalPrice: 15 } };

    for (const action of DAY_ACTIONS) {
      expect(
        dayRefusal(action, { state: 'setup_needed', quantity: 8, pickupOver: false }, listing),
      ).toBe('DAILY_BAG_VALUE_PROMISE');
    }
  });

  it('a bag stored waiting for setup with nothing missing is told to finish it', () => {
    // Stored `setup_needed` with every part filled: only a write outside the service makes one.
    expect(
      dayRefusal('publish', { state: 'setup_needed', quantity: 8, pickupOver: false }, LISTING),
    ).toBe('DAILY_BAG_SETUP_NEEDED');
  });
});

describe('dayOfferRefusal and dayActions', () => {
  /** An offer of today, its window open until the pickup ends. */
  const offer = (fields: DayOfferRefs = {}): DayOfferRefs => ({
    status: OfferStatus.ACTIVE,
    availableUntil: new Date(Date.now() + 60 * 60 * 1000),
    totalQuantity: 8,
    reservedQuantity: 0,
    soldQuantity: 0,
    ...fields,
  });
  const OPEN = { quantity: 8, pickupOver: false };

  it.each<[string, DayOfferRefs, DayAction, unknown]>([
    [
      'suspended: no new number',
      offer({ status: OfferStatus.SUSPENDED }),
      'quantity',
      'OFFER_SUSPENDED',
    ],
    [
      'marked expired: no new number',
      offer({ status: OfferStatus.EXPIRED }),
      'quantity',
      'OFFER_WINDOW_PASSED',
    ],
    [
      'on sale past its window: no new number',
      offer({ availableUntil: new Date(Date.now() - 1000) }),
      'quantity',
      'OFFER_WINDOW_PASSED',
    ],
    ['on sale: a new number', offer(), 'quantity', null],
    ['paused: a new number', offer({ status: OfferStatus.PAUSED }), 'quantity', null],
    ['cancelled: back on sale', offer({ status: OfferStatus.CANCELLED }), 'publish', null],
    [
      'cancelled with every bag collected: not back on sale',
      offer({ status: OfferStatus.CANCELLED, soldQuantity: 8 }),
      'publish',
      'OFFER_NO_BAGS_LEFT',
    ],
    [
      'cancelled past its window: not back on sale',
      offer({ status: OfferStatus.CANCELLED, availableUntil: new Date(Date.now() - 1000) }),
      'publish',
      'OFFER_WINDOW_PASSED',
    ],
    ['on sale: publish is the day\u2019s to judge', offer(), 'publish', null],
    [
      'on sale with every bag sold: publish is still the day’s to judge',
      offer({ soldQuantity: 8 }),
      'publish',
      null,
    ],
    [
      'cancelled with every bag sold: pause is the day’s to judge',
      offer({ status: OfferStatus.CANCELLED, soldQuantity: 8 }),
      'pause',
      null,
    ],
    [
      'cancelled with every bag booked: not back on sale',
      offer({ status: OfferStatus.CANCELLED, reservedQuantity: 8 }),
      'publish',
      'OFFER_NO_BAGS_LEFT',
    ],
    [
      'suspended: pause is the day\u2019s to judge',
      offer({ status: OfferStatus.SUSPENDED }),
      'pause',
      null,
    ],
  ])('%s', (_label, refs, action, code) => {
    expect(dayOfferRefusal(action, refs)).toBe(code);
  });

  it('no live offer refuses nothing itself', () => {
    for (const action of DAY_ACTIONS) {
      expect(dayOfferRefusal(action, null)).toBeNull();
    }
  });

  it.each<[string, DayState, DayOfferRefs | null, DailyBagAction[]]>([
    ['planned', 'planned', null, ['publish', 'quantity', 'pause']],
    ['paused', 'paused', null, ['quantity', 'resume']],
    ['on sale', 'published', offer(), ['quantity', 'pauseSale']],
    [
      'on sale, sold out',
      'published',
      offer({ status: OfferStatus.SOLD_OUT, soldQuantity: 8 }),
      ['quantity', 'pauseSale'],
    ],
    [
      'on sale, the offer paused',
      'published',
      offer({ status: OfferStatus.PAUSED }),
      ['quantity', 'resumeSale'],
    ],
    [
      'on sale, the offer paused past its window',
      'published',
      offer({ status: OfferStatus.PAUSED, availableUntil: new Date(Date.now() - 1000) }),
      [],
    ],
    ['on sale, suspended', 'published', offer({ status: OfferStatus.SUSPENDED }), []],
    ['cancelled', 'cancelled', offer({ status: OfferStatus.CANCELLED }), ['publish', 'quantity']],
    [
      'cancelled, every bag collected',
      'cancelled',
      offer({ status: OfferStatus.CANCELLED, soldQuantity: 8 }),
      ['quantity'],
    ],
    ['switched off', 'switched_off', null, []],
  ])('%s: lists %j', (_label, state, refs, actions) => {
    expect(dayActions({ state, ...OPEN }, LISTING, refs)).toEqual(actions);
  });

  it.each<[string, DayState, DayOfferRefs | null, DailyBagAction[], DailyBagAction[]]>([
    ['failed (Retry)', 'failed', null, ['publish', 'quantity', 'pause'], ['quantity', 'pause']],
    ['planned', 'planned', null, ['publish', 'quantity', 'pause'], ['quantity', 'pause']],
    [
      'cancelled',
      'cancelled',
      offer({ status: OfferStatus.CANCELLED }),
      ['publish', 'quantity'],
      ['quantity'],
    ],
    [
      'on sale, the offer paused by the hold',
      'published',
      offer({ status: OfferStatus.PAUSED }),
      ['quantity', 'resumeSale'],
      ['quantity'],
    ],
    ['on sale', 'published', offer(), ['quantity', 'pauseSale'], ['quantity', 'pauseSale']],
  ])(
    '%s, in a shop held for its owner: nothing that puts the bags on sale, back once released',
    (_label, state, refs, released, held) => {
      expect(dayActions({ state, ...OPEN }, LISTING, refs, true)).toEqual(held);
      expect(dayActions({ state, ...OPEN }, LISTING, refs, false)).toEqual(released);
    },
  );

  it('with no live offer, there is no sale to pause or resume', () => {
    for (const action of DAY_OFFER_ACTIONS) {
      expect(saleRefusal(action, null)).toBe('OFFER_NOT_FOUND');
    }
  });

  it.each<[DayOfferRefs, unknown, unknown]>([
    [offer(), null, 'OFFER_NOT_PAUSED'],
    [offer({ status: OfferStatus.PAUSED }), 'OFFER_STATE_UNCHANGED', null],
    [offer({ status: OfferStatus.CANCELLED }), 'OFFER_PAUSE_NOT_ALLOWED', 'OFFER_NOT_PAUSED'],
  ])('the offer %j: pauseSale %p, resumeSale %p', (refs, onPause, onResume) => {
    expect([saleRefusal('pauseSale', refs), saleRefusal('resumeSale', refs)]).toEqual([
      onPause,
      onResume,
    ]);
  });

  it('lists nothing once the pickup has ended, whatever the state', () => {
    for (const state of DAY_STATES) {
      expect(dayActions({ state, quantity: 8, pickupOver: true }, LISTING, null)).toEqual([]);
    }
  });
});
