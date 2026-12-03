import { DAY_FAILURE_CODES } from '@foodwaste/shared';

import type { DailyBag } from '@/services/availability.service';

import {
  DAY_FAILURE_COPY,
  dayActions,
  dayFailureKey,
  minDayQuantity,
  saleDue,
  shopMayResumeSale,
  type DayActions,
  type DayState,
} from '../day-actions';

/**
 * Today's buttons are the server's `actions` (`dayActions` in the backend's
 * `availability/utils/day-plan.util.ts`): a button shown is one the server
 * listed, and the card adds only how it reads and the shop's own check on
 * Resume sale.
 */

type Offer = NonNullable<DailyBag['offer']>;

const offer = (status: Offer['status'], booked = { reserved: 0, sold: 0 }): Offer => ({
  id: 'offer-1',
  status,
  totalQuantity: 8,
  reservedQuantity: booked.reserved,
  soldQuantity: booked.sold,
});

const NOTHING: DayActions = {
  publish: null,
  prominent: false,
  quantity: false,
  pauseDay: false,
  resumeDay: false,
  pauseOffer: false,
  resumeOffer: false,
};

type Action = DailyBag['actions'][number];
const ALL: Action[] = ['publish', 'quantity', 'pause', 'resume', 'pauseSale', 'resumeSale'];
const STATES: DayState[] = [
  'planned',
  'adjusted',
  'not_scheduled',
  'paused',
  'failed',
  'published',
  'cancelled',
  'ended',
  'switched_off',
  'setup_needed',
];

describe('dayActions', () => {
  it.each(STATES)('%s with no action from the server shows no decision on the day', state => {
    expect(dayActions({ state, actions: [], autoPublish: false }, true)).toEqual(NOTHING);
  });

  it.each(ALL)('each action shows its own button only: %s', action => {
    const shown = dayActions({ state: 'adjusted', actions: [action], autoPublish: false }, true);
    expect({
      publish: shown.publish !== null,
      quantity: shown.quantity,
      pause: shown.pauseDay,
      resume: shown.resumeDay,
      pauseSale: shown.pauseOffer,
      resumeSale: shown.resumeOffer,
    }).toEqual({
      publish: action === 'publish',
      quantity: action === 'quantity',
      pause: action === 'pause',
      resume: action === 'resume',
      pauseSale: action === 'pauseSale',
      resumeSale: action === 'resumeSale',
    });
  });

  it.each([
    ['failed', 'retry'],
    ['cancelled', 'reopen'],
    ['planned', 'publish'],
    ['not_scheduled', 'publish'],
  ] as const)('Publish on a %s day reads as %s', (state, kind) => {
    expect(dayActions({ state, actions: ['publish'], autoPublish: false }, true).publish).toBe(
      kind,
    );
  });

  it.each([
    ['planned', false, true],
    ['adjusted', false, true],
    ['planned', true, false],
    ['not_scheduled', false, false],
    ['failed', false, false],
  ] as const)('a %s bag (automatic: %s) has the large button: %s', (state, auto, prominent) => {
    expect(dayActions({ state, actions: ['publish'], autoPublish: auto }, true).prominent).toBe(
      prominent,
    );
  });

  it('a bag waiting for its Yes has no large button when the server refuses Publish', () => {
    expect(
      dayActions({ state: 'planned', actions: ['quantity'], autoPublish: false }, true),
    ).toEqual({
      ...NOTHING,
      quantity: true,
    });
  });

  it.each([
    [true, true],
    [false, false],
  ])('Resume sale listed, in a shop whose own check allows it: %s, shows %s', (allows, shown) => {
    const actions = dayActions(
      { state: 'published', actions: ['quantity', 'resumeSale'], autoPublish: false },
      allows,
    );
    expect(actions.resumeOffer).toBe(shown);
    expect(actions.quantity).toBe(true);
  });

  it("the shop's own check never holds back Pause sale", () => {
    expect(
      dayActions({ state: 'published', actions: ['pauseSale'], autoPublish: false }, false)
        .pauseOffer,
    ).toBe(true);
  });
});

describe('shopMayResumeSale', () => {
  const OPEN = {
    block: null,
    paused: false,
    pausedAt: null,
    publishingStopped: false,
    canPause: true,
    canResume: false,
  } as const;

  it.each([
    ['a shop taking orders (canResume is false: it is not paused)', OPEN, true],
    [
      'a shop stopped for the day: what was on sale comes back',
      { ...OPEN, publishingStopped: true },
      true,
    ],
    ['a shop paused by its staff', { ...OPEN, paused: true, canResume: true }, false],
    ['a shop stopped by the platform', { ...OPEN, block: 'ESTABLISHMENT_SUSPENDED' }, false],
    ['a shop whose trial ended', { ...OPEN, block: 'TRIAL_EXPIRED' }, false],
    ['a shop read without its orders state', undefined, true],
  ] as const)('%s: %s', (_name, state, may) => {
    expect(shopMayResumeSale(state)).toBe(may);
  });
});

describe('minDayQuantity', () => {
  it('is one before the bags are on sale', () => {
    expect(minDayQuantity({})).toBe(1);
  });

  it('is one when nothing is booked', () => {
    expect(minDayQuantity({ offer: offer('active') })).toBe(1);
  });

  it('never goes below the bags booked and collected', () => {
    expect(minDayQuantity({ offer: offer('active', { reserved: 3, sold: 2 }) })).toBe(5);
  });
});

describe('dayFailureKey', () => {
  it.each(DAY_FAILURE_CODES)('%s has its own line', code => {
    expect(dayFailureKey(code)).toBe(code);
    expect(DAY_FAILURE_COPY[dayFailureKey(code)]).toBe(`failure.${code}`);
  });

  it.each([undefined, 'OFFER_PRICING_INVALID', ''])('%s reads as the general line', code => {
    expect(dayFailureKey(code)).toBe('other');
  });
});

describe('saleDue', () => {
  const TODAY = '2026-12-03';
  const SALE = 18 * 60 + 30;
  const auto = { autoPublish: true, saleTime: '18:30', date: TODAY };

  it.each([
    ['one minute before the sale time', auto, SALE - 1, false],
    ['at the sale time', auto, SALE, true],
    ['after the sale time', auto, SALE + 90, true],
    ['a bag that asks every day', { ...auto, autoPublish: false }, SALE + 1, false],
    ['no sale time', { autoPublish: true, date: TODAY }, SALE + 1, false],
    ["a day that is not today's", { ...auto, date: '2026-12-02' }, SALE + 1, false],
    ['a sale time that does not parse', { ...auto, saleTime: 'soon' }, SALE + 1, false],
  ] as const)('%s', (_name, bag, minutes, due) => {
    expect(saleDue(bag, { day: TODAY, minutes })).toBe(due);
  });
});
