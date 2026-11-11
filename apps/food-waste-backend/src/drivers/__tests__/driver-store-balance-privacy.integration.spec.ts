/**
 * A driver never reads a store's commission balance or round, on any route
 * that answers with an order, over HTTP against a real MongoDB replica set.
 *
 * `order.commission` (`dueBefore` / `dueAfter` / `collectingBefore` /
 * `collectingAfter`) and `pricing.commissionSettled` are the store's own
 * business (owner, 2026-11-11). The driver keeps what he acts on:
 * `payMerchantEstimate` before pickup, `driverInstruction` after it.
 *
 * The store has an open round (due 5.70, collecting 5.70), so the pickup
 * writes a real decision onto the order and every later route would carry it.
 * The routes before pickup are given a stored decision too, so each check
 * has something to strip.
 *
 * Spec: `.claude/work/driver-settlement-rounds-and-reports.md` (review fix 1).
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/drivers/__tests__/driver-store-balance-privacy
 */
import { UserRole } from '@foodwaste/shared';
import { Types } from 'mongoose';

import { OrderStatus } from '../../orders/schemas/order.schema';
import {
  type DriverHttpApp,
  type Json,
  type Reply,
  STORE,
  seedDriver,
  seedEstablishment,
  seedOrder,
  startDriverHttpApp,
} from '../../../test/helpers/driver-http-app';

const CUTOFF = '2026-01-01T00:00:00+01:00';

/** A decision as `applyForOrder` freezes it, for the orders not yet picked up. */
const STORED_DECISION = {
  model: 'V2',
  kind: 'SETTLEMENT',
  controlledBy: 'TFTW',
  accrued: 1.9,
  settled: 5.7,
  merchantAmount: 4.3,
  dueBefore: 5.7,
  dueAfter: 1.9,
  collectingBefore: 5.7,
  collectingAfter: 0,
  appliedAt: new Date(),
};

describe("a driver never sees a store's balance (real MongoDB, HTTP)", () => {
  let h: DriverHttpApp;

  beforeAll(async () => {
    h = await startDriverHttpApp('driver_store_balance_privacy');
    h.setCutoff(CUTOFF);
  }, 60_000);

  afterAll(async () => {
    await h.close();
  });

  /** Neither the decision nor what it settled, anywhere in the body. */
  const hidesTheBalance = (reply: Reply): void => {
    const text = JSON.stringify(reply.body);
    expect(text).not.toContain('"commission"');
    expect(text).not.toContain('commissionSettled');
    expect(text).not.toContain('dueBefore');
    expect(text).not.toContain('dueAfter');
    expect(text).not.toContain('collectingBefore');
    expect(text).not.toContain('collectingAfter');
  };

  /** The store has a round open; the order may carry a stored decision. */
  const seedHeld = async (
    driverId: Types.ObjectId | null,
    status: OrderStatus,
  ): Promise<Types.ObjectId> => {
    const store = await seedEstablishment(h.models, {
      commissionDue: 5.7,
      commissionCollecting: 5.7,
    });
    const id = await seedOrder(h.models, { establishmentId: store, driverId, status });
    return id;
  };

  const withStoredDecision = async (orderId: Types.ObjectId): Promise<void> => {
    await h.models.order.collection.updateOne(
      { _id: orderId },
      { $set: { commission: STORED_DECISION, 'pricing.commissionSettled': 5.7 } },
    );
  };

  const stored = async (orderId: Types.ObjectId): Promise<Json> => {
    const order = await h.models.order.collection.findOne({ _id: orderId });
    return order as unknown as Json;
  };

  it('pool, accept, active, pickup, active, deliver, repeat, history', async () => {
    const driverId = await seedDriver(h.models);
    const me = h.as(driverId, UserRole.DRIVER);
    const orderId = await seedHeld(null, OrderStatus.CONFIRMED);
    await withStoredDecision(orderId);
    const id = orderId.toString();

    const pool = await h.call(
      'GET',
      `/drivers/orders/available?lat=${STORE.lat}&lng=${STORE.lng}`,
      me,
    );
    const row = (pool.body['data'] as Json[]).find(o => o['_id'] === id);
    expect(row?.['payMerchantEstimate']).toBe(4.3); // the driver keeps the estimate
    hidesTheBalance(pool);

    const accept = await h.call('POST', `/drivers/orders/${id}/accept`, me);
    expect(accept.status).toBe(201);
    hidesTheBalance(accept);

    const before = await h.call('GET', '/drivers/orders/active', me);
    expect((before.body['data'] as Json)['payMerchantEstimate']).toBe(4.3);
    hidesTheBalance(before);

    // The pickup freezes a real decision: the stored one is cleared so it is the one written.
    await h.models.order.collection.updateOne(
      { _id: orderId },
      { $unset: { commission: '', 'pricing.commissionSettled': '' } },
    );
    const pickup = await h.call('POST', `/drivers/orders/${id}/pickup`, me);
    expect(pickup.status).toBe(201);
    // Not vacuous: the order now holds the store's balance and round.
    expect(await stored(orderId)).toEqual(
      expect.objectContaining({
        commission: expect.objectContaining({ dueBefore: 5.7, collectingBefore: 5.7 }),
        pricing: expect.objectContaining({ commissionSettled: 5.7 }),
      }),
    );
    expect((pickup.body['data'] as Json)['driverInstruction']).toEqual(
      expect.objectContaining({ payMerchant: 4.3 }),
    );
    hidesTheBalance(pickup);

    const after = await h.call('GET', '/drivers/orders/active', me);
    expect((after.body['data'] as Json)['driverInstruction']).toEqual(
      expect.objectContaining({ payMerchant: 4.3 }),
    );
    hidesTheBalance(after);

    // The seeded code is hex; the door code is digits.
    await h.models.order.collection.updateOne(
      { _id: orderId },
      { $set: { 'pickupDetails.pickupCode': '0427' } },
    );
    const code = { deliveryCode: '0427' };
    const deliver = await h.call('POST', `/drivers/orders/${id}/deliver`, me, code);
    expect(deliver.status).toBe(200);
    hidesTheBalance(deliver);

    const repeat = await h.call('POST', `/drivers/orders/${id}/deliver`, me, code);
    expect(repeat.status).toBe(200);
    hidesTheBalance(repeat);

    const history = await h.call('GET', '/drivers/orders/history', me);
    expect(JSON.stringify(history.body)).toContain(id);
    hidesTheBalance(history);
  });

  it('unassign', async () => {
    const driverId = await seedDriver(h.models);
    const orderId = await seedHeld(driverId, OrderStatus.DRIVER_ASSIGNED);
    await withStoredDecision(orderId);

    const unassign = await h.call(
      'POST',
      `/drivers/orders/${orderId.toString()}/unassign`,
      h.as(driverId, UserRole.DRIVER),
      {},
    );

    expect(unassign.status).toBe(201);
    expect(JSON.stringify(unassign.body)).toContain(orderId.toString());
    hidesTheBalance(unassign);
  });

  it('fail', async () => {
    const driverId = await seedDriver(h.models);
    const me = h.as(driverId, UserRole.DRIVER);
    const orderId = await seedHeld(driverId, OrderStatus.DRIVER_ASSIGNED);
    const id = orderId.toString();
    expect((await h.call('POST', `/drivers/orders/${id}/pickup`, me)).status).toBe(201);
    expect((await stored(orderId))['commission']).toBeDefined();

    const fail = await h.call('POST', `/drivers/orders/${id}/fail`, me, {
      reason: 'CUSTOMER_UNREACHABLE',
      recovery: 'RETURNED_TO_MERCHANT',
    });

    expect(fail.status).toBe(201);
    expect(JSON.stringify(fail.body)).toContain(id);
    hidesTheBalance(fail);
  });
});
