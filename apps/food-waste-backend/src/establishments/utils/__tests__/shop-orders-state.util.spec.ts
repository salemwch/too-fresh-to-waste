import { EstablishmentStatus } from '../../schemas/establishment.schema';
import type { PublishGateInput } from '../../../offers/utils/publish-gate.util';
import { shopOrdersState, withOrdersState } from '../shop-orders-state.util';

/**
 * The orders state's own decisions, without a database. The HTTP table in
 * `availability/__tests__/shop-pause.integration.spec.ts` holds every
 * standing to what the pause and resume routes actually do.
 */
describe('shopOrdersState', () => {
  const NOW = new Date('2026-12-02T17:00:00.000Z');
  const PAUSED_AT = new Date('2026-12-02T10:00:00.000Z');
  const trading = (extra: Partial<PublishGateInput> = {}): PublishGateInput => ({
    status: EstablishmentStatus.ACTIVE,
    subscriptionStatus: 'paid',
    subscriptionExpiresAt: new Date('2027-06-01T00:00:00.000Z'),
    ...extra,
  });

  it.each<[string, Partial<PublishGateInput>, Record<string, unknown>]>([
    [
      'trading, not paused: may pause, nothing to resume',
      {},
      { block: null, paused: false, pausedAt: null, canPause: true, canResume: false },
    ],
    [
      'trading, paused: may resume, not pause again',
      { ordersPause: { at: PAUSED_AT } },
      { block: null, paused: true, pausedAt: PAUSED_AT, canPause: false, canResume: true },
    ],
    [
      'blocked, paused: the block keeps it from resuming',
      { status: EstablishmentStatus.SUSPENDED, ordersPause: { at: PAUSED_AT } },
      {
        block: 'ESTABLISHMENT_SUSPENDED',
        paused: true,
        pausedAt: PAUSED_AT,
        canPause: false,
        canResume: false,
      },
    ],
    [
      'blocked, not paused: the pause route still pauses it',
      { status: EstablishmentStatus.PENDING },
      {
        block: 'ESTABLISHMENT_PENDING_APPROVAL',
        paused: false,
        pausedAt: null,
        canPause: true,
        canResume: false,
      },
    ],
  ])('%s', (_label, extra, expected) => {
    expect(shopOrdersState(trading(extra), NOW)).toMatchObject(expected);
  });

  it('a publishing stop counts on its Tunis day only', () => {
    expect(shopOrdersState(trading({ publishingStop: { date: '2026-12-02' } }), NOW)).toMatchObject(
      { publishingStopped: true, block: null, canPause: true },
    );
    expect(
      shopOrdersState(trading({ publishingStop: { date: '2026-12-01' } }), NOW).publishingStopped,
    ).toBe(false);
  });

  it('adds the state to a plain row, and to a document through its own JSON', () => {
    const row = { ...trading(), name: 'Shop' };
    expect(withOrdersState(row, NOW)).toEqual({ ...row, ordersState: shopOrdersState(row, NOW) });

    const doc = { ...row, secret: 'internal', toJSON: () => ({ ...trading(), name: 'Shop' }) };
    const answered = withOrdersState(doc, NOW) as Record<string, unknown>;
    expect(answered).not.toHaveProperty('secret');
    expect(answered).toMatchObject({ name: 'Shop', ordersState: { block: null } });
  });
});
