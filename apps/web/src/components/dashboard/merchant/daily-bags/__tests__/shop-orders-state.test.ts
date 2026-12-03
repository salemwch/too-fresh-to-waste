import { shopOrdersState } from '../shop-orders-state';

/**
 * Where a shop stands for orders, read the way the API judges a resume
 * (`assertApprovedAndTrading`, `storeStopCode` from the clock). The card's
 * own tests cover each status; these hold the boundaries.
 */

const NOW = new Date('2026-12-03T10:00:00.000Z');
const ACTIVE = { status: 'active', subscriptionStatus: 'trial' } as const;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs).toISOString();

describe('shopOrdersState', () => {
  it.each([
    ['one millisecond after now', at(1), null],
    ['exactly now', at(0), 'subscriptionEnded'],
    ['one millisecond before now', at(-1), 'subscriptionEnded'],
    ['an end that does not parse', 'not a date', null],
  ] as const)('a trial ending %s', (_name, trialEndsAt, block) => {
    expect(shopOrdersState({ ...ACTIVE, trialEndsAt }, NOW).block).toBe(block);
  });

  it.each([
    ['one millisecond after now', at(1), null],
    ['exactly now', at(0), 'subscriptionEnded'],
    ['an end that does not parse', 'not a date', 'subscriptionEnded'],
  ] as const)('a paid period ending %s', (_name, subscriptionExpiresAt, block) => {
    expect(
      shopOrdersState({ ...ACTIVE, subscriptionStatus: 'paid', subscriptionExpiresAt }, NOW).block,
    ).toBe(block);
  });

  it('the establishment status is the reason given before the subscription', () => {
    expect(
      shopOrdersState({ status: 'suspended', subscriptionStatus: 'suspended' }, NOW).block,
    ).toBe('suspended');
  });

  it('a status the app does not know reads as awaiting approval, and offers nothing', () => {
    const state = shopOrdersState({ ...ACTIVE, status: 'archived' }, NOW);
    expect(state).toMatchObject({ block: 'pending', action: null });
  });

  it.each([
    [false, 'pause'],
    [true, 'resume'],
  ] as const)('a trading shop paused=%s offers %s', (paused, action) => {
    const ordersPause = paused ? { at: NOW.toISOString(), by: 'user-1' } : null;
    expect(shopOrdersState({ ...ACTIVE, ordersPause }, NOW)).toMatchObject({
      block: null,
      paused,
      action,
    });
  });

  it('a publishing stop is read on the Tunis day: 23:30 UTC is already the next day there', () => {
    const lateEvening = new Date('2026-12-02T23:30:00.000Z');
    expect(
      shopOrdersState({ ...ACTIVE, publishingStop: { date: '2026-12-03' } }, lateEvening)
        .publishingStopped,
    ).toBe(true);
    expect(
      shopOrdersState({ ...ACTIVE, publishingStop: { date: '2026-12-02' } }, lateEvening)
        .publishingStopped,
    ).toBe(false);
  });

  it('a blocked shop says only its block, not a publishing stop', () => {
    expect(
      shopOrdersState({ status: 'pending', publishingStop: { date: '2026-12-03' } }, NOW)
        .publishingStopped,
    ).toBe(false);
  });
});
