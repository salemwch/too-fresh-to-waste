/**
 * What the driver pays the store is locked when he accepts, over HTTP against
 * a real MongoDB replica set. The order takes its part of the store's round,
 * the next driver is quoted what is left, a release gives the part back, and
 * pickup pays the store exactly the locked figure.
 *
 * Owner examples (2026-11-12): the store owes 5.500. A 4.500 order pays the
 * store nothing; the next one, of 10.000, pays 9.000, because the last 1.000
 * goes to the settlement.
 *
 * Spec: `.claude/work/driver-pay-locked-at-accept.md`.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/drivers/__tests__/driver-pay-lock
 */
import { UserRole } from '@foodwaste/shared';
import { Types } from 'mongoose';

import { OrderStatus } from '../../orders/schemas/order.schema';
import {
  type DriverHttpApp,
  type Json,
  STORE,
  seedDriver,
  seedEstablishment,
  seedOrder,
  startDriverHttpApp,
} from '../../../test/helpers/driver-http-app';

const CUTOFF = '2026-01-01T00:00:00+01:00';

interface StorePay {
  payStore: number;
  settlement: number;
  locked: boolean;
}

describe('driver pay locked at accept (real MongoDB, HTTP)', () => {
  let h: DriverHttpApp;

  beforeAll(async () => {
    h = await startDriverHttpApp('driver_pay_lock');
  }, 60_000);

  afterAll(async () => {
    await h.close();
  });

  beforeEach(async () => {
    h.setCutoff(CUTOFF);
    jest.restoreAllMocks();
    await Promise.all([
      h.models.order.collection.deleteMany({}),
      h.models.establishment.collection.deleteMany({}),
      h.models.ledger.collection.deleteMany({}),
    ]);
  });

  const driver = (id: Types.ObjectId): string => h.as(id, UserRole.DRIVER);

  const pool = async (driverId: Types.ObjectId): Promise<Map<string, Json>> => {
    const res = await h.call(
      'GET',
      `/drivers/orders/available?lat=${STORE.lat}&lng=${STORE.lng}`,
      driver(driverId),
    );
    expect(res.status).toBe(200);
    return new Map((res.body['data'] as Json[]).map(row => [String(row['_id']), row]));
  };
  const quoted = async (driverId: Types.ObjectId, order: Types.ObjectId): Promise<StorePay> => {
    const row = (await pool(driverId)).get(order.toString());
    if (!row) {
      throw new Error(`order ${order.toString()} is not in the pool`);
    }
    return row['storePay'] as StorePay;
  };
  const accept = async (driverId: Types.ObjectId, order: Types.ObjectId): Promise<Json> => {
    const res = await h.call(
      'POST',
      `/drivers/orders/${order.toString()}/accept`,
      driver(driverId),
    );
    expect(res.status).toBe(201);
    return res.body['data'] as Json;
  };
  const pickup = async (driverId: Types.ObjectId, order: Types.ObjectId): Promise<number> => {
    const res = await h.call(
      'POST',
      `/drivers/orders/${order.toString()}/pickup`,
      driver(driverId),
    );
    expect(res.status).toBe(201);
    return ((res.body['data'] as Json)['driverInstruction'] as Json)['payMerchant'] as number;
  };
  const storeOf = async (id: Types.ObjectId): Promise<Json> => {
    const store = await h.models.establishment.collection.findOne({ _id: id });
    return store as Json;
  };
  /** The owner's store: 5.500 owed, no round open yet. */
  const owingStore = async (): Promise<Types.ObjectId> => {
    const store = await seedEstablishment(h.models, { commissionDue: 5.5 });
    return store;
  };

  describe("the owner's examples", () => {
    it('4.500 pays the store nothing, the next 10.000 pays 9.000, and pickup pays exactly that', async () => {
      const store = await owingStore();
      const small = await seedOrder(h.models, { establishmentId: store, subtotal: 4.5 });
      const large = await seedOrder(h.models, { establishmentId: store, subtotal: 10 });
      const [a, b] = [await seedDriver(h.models), await seedDriver(h.models)];

      expect(await quoted(a, small)).toEqual({ payStore: 0, settlement: 4.5, locked: false });
      const acceptedSmall = await accept(a, small);
      expect(acceptedSmall['storePay']).toEqual({ payStore: 0, settlement: 4.5, locked: true });
      expect(acceptedSmall['payMerchantEstimate']).toBe(0);

      // The second driver is quoted what the first one left: 1.000.
      expect(await quoted(b, large)).toEqual({ payStore: 9, settlement: 1, locked: false });
      expect((await accept(b, large))['storePay']).toEqual({
        payStore: 9,
        settlement: 1,
        locked: true,
      });

      // The later accept picks up first: each still pays his own figure.
      expect(await pickup(b, large)).toBe(9);
      expect(await pickup(a, small)).toBe(0);
      expect(await storeOf(store)).toMatchObject({
        commissionCollecting: 0,
        // 5.500 collected, and both orders' own 19% waits: 0.855 + 1.900.
        commissionDue: 2.755,
      });
    });

    it('the active order answers the locked figure, not a fresh quote', async () => {
      const store = await owingStore();
      const order = await seedOrder(h.models, { establishmentId: store, subtotal: 10 });
      const a = await seedDriver(h.models);
      await accept(a, order);
      // The round changes after the accept (an admin credit, a refund).
      await h.models.establishment.collection.updateOne(
        { _id: store },
        { $set: { commissionDue: 0, commissionCollecting: 0 } },
      );

      const res = await h.call('GET', '/drivers/orders/active', driver(a));

      expect((res.body['data'] as Json)['storePay']).toEqual({
        payStore: 4.5,
        settlement: 5.5,
        locked: true,
      });
      expect(JSON.stringify(res.body)).not.toContain('commissionDue');
    });
  });

  /**
   * Holds each read of a store's held orders (the lock's sum) until `racers`
   * reads arrived, or 300 ms passed: without it the accepts' transactions are
   * too short to overlap, and a lock that did not serialize would still pass.
   * The timeout lets a serialized run through: a racer blocked behind another
   * one's store write never arrives, and the one ahead goes on alone.
   */
  const holdHeldOrderReads = (racers: number): void => {
    let arrived = 0;
    const waiting: Array<() => void> = [];
    const aggregate = h.models.order.aggregate.bind(h.models.order) as (pipeline: unknown[]) => {
      exec: () => Promise<unknown>;
    };
    jest.spyOn(h.models.order, 'aggregate').mockImplementation(((pipeline: unknown[]) => {
      const query = aggregate(pipeline);
      const exec = query.exec.bind(query);
      query.exec = async () => {
        arrived += 1;
        if (arrived >= racers) {
          waiting.splice(0).forEach(release => release());
        } else {
          await new Promise<void>(resolve => {
            waiting.push(resolve);
            setTimeout(resolve, 300);
          });
        }
        const rows = await exec();
        return rows;
      };
      return query;
    }) as never);
  };

  describe('two drivers on one store at once', () => {
    it('accepts racing on one store never lock more than the round', async () => {
      const store = await owingStore();
      const racers = await Promise.all(
        Array.from({ length: 5 }, async () => {
          const order = await seedOrder(h.models, { establishmentId: store, subtotal: 4 });
          const driverId = await seedDriver(h.models);
          return { order, driverId };
        }),
      );
      holdHeldOrderReads(racers.length);

      const accepted = await Promise.all(
        racers.map(async ({ order, driverId }) => {
          const row = await accept(driverId, order);
          return row;
        }),
      );

      const locks = accepted.map(row => row['storePay'] as StorePay);
      const settled = locks.reduce((sum, lock) => sum + lock.settlement, 0);
      expect(parseFloat(settled.toFixed(3))).toBe(5.5);
      expect(locks.map(lock => lock.settlement).sort()).toEqual([0, 0, 0, 1.5, 4]);
      for (const lock of locks) {
        expect(parseFloat((lock.payStore + lock.settlement).toFixed(3))).toBe(4);
      }
    });
  });

  describe('a release gives the part back', () => {
    it('unassign: the next driver is quoted the whole round again', async () => {
      const store = await owingStore();
      const small = await seedOrder(h.models, { establishmentId: store, subtotal: 4.5 });
      const large = await seedOrder(h.models, { establishmentId: store, subtotal: 10 });
      const [a, b] = [await seedDriver(h.models), await seedDriver(h.models)];
      await accept(a, small);

      const res = await h.call('POST', `/drivers/orders/${small.toString()}/unassign`, driver(a), {
        reason: 'Flat tyre',
      });

      expect(res.status).toBe(201);
      const released = await h.models.order.collection.findOne({ _id: small });
      expect(released).not.toHaveProperty('storePayLock');
      expect(await quoted(b, large)).toEqual({ payStore: 4.5, settlement: 5.5, locked: false });
      expect(await quoted(b, small)).toEqual({ payStore: 0, settlement: 4.5, locked: false });
    });

    it('timeout (the sweep): the part comes back', async () => {
      const store = await owingStore();
      const small = await seedOrder(h.models, { establishmentId: store, subtotal: 4.5 });
      const large = await seedOrder(h.models, { establishmentId: store, subtotal: 10 });
      const [a, b] = [await seedDriver(h.models), await seedDriver(h.models)];
      await accept(a, small);
      await h.models.order.collection.updateOne(
        { _id: small },
        { $set: { driverAssignedAt: new Date(Date.now() - 2 * 3_600_000) } },
      );

      await expect(h.drivers.releaseOverdueAssignments()).resolves.toBe(1);

      expect(await quoted(b, large)).toEqual({ payStore: 4.5, settlement: 5.5, locked: false });
    });

    it('cancel, by any path: the order stops holding its part', async () => {
      const store = await owingStore();
      const small = await seedOrder(h.models, { establishmentId: store, subtotal: 4.5 });
      const large = await seedOrder(h.models, { establishmentId: store, subtotal: 10 });
      const [a, b] = [await seedDriver(h.models), await seedDriver(h.models)];
      await accept(a, small);

      // Whatever cancelled it (customer, store, admin): only the status moves.
      await h.models.order.collection.updateOne(
        { _id: small },
        { $set: { status: OrderStatus.CANCELLED } },
      );

      expect(await quoted(b, large)).toEqual({ payStore: 4.5, settlement: 5.5, locked: false });
    });

    it('a lock left on an order back in the pool is never shown as locked', async () => {
      const store = await owingStore();
      const order = await seedOrder(h.models, { establishmentId: store, subtotal: 10 });
      await h.models.order.collection.updateOne(
        { _id: order },
        { $set: { storePayLock: { payStore: 10, settlement: 0, lockedAt: new Date() } } },
      );
      const b = await seedDriver(h.models);

      expect(await quoted(b, order)).toEqual({ payStore: 4.5, settlement: 5.5, locked: false });
      // Accepting locks afresh.
      expect((await accept(b, order))['storePay']).toEqual({
        payStore: 4.5,
        settlement: 5.5,
        locked: true,
      });
    });
  });

  describe('pickup pays the locked figure', () => {
    it('even when a refund shrank the round meanwhile: the store goes to a credit', async () => {
      const store = await owingStore();
      const order = await seedOrder(h.models, { establishmentId: store, subtotal: 4.5 });
      const a = await seedDriver(h.models);
      await accept(a, order);
      // A refund elsewhere gave the store back most of its debt.
      await h.models.establishment.collection.updateOne(
        { _id: store },
        { $set: { commissionDue: 2, commissionCollecting: 0 } },
      );

      expect(await pickup(a, order)).toBe(0);

      // 2 - 4.5 settled + 0.855 accrued; the round ends at 0, never below.
      expect(await storeOf(store)).toMatchObject({
        commissionDue: -1.645,
        commissionCollecting: 0,
      });
      const rows = await h.models.ledger.collection.find({ orderId: order }).toArray();
      expect(rows.map(row => [row['type'], row['amount']])).toEqual(
        expect.arrayContaining([
          ['settlement', 4.5],
          ['accrual', 0.855],
        ]),
      );
    });

    it('a lock of nothing pays the store everything, even if a round opened since', async () => {
      const store = await seedEstablishment(h.models, { commissionDue: 1 });
      const order = await seedOrder(h.models, { establishmentId: store, subtotal: 10 });
      const a = await seedDriver(h.models);
      expect((await accept(a, order))['storePay']).toEqual({
        payStore: 10,
        settlement: 0,
        locked: true,
      });
      await h.models.establishment.collection.updateOne(
        { _id: store },
        { $set: { commissionDue: 6, commissionCollecting: 6 } },
      );

      expect(await pickup(a, order)).toBe(10);
      expect(await storeOf(store)).toMatchObject({ commissionCollecting: 6, commissionDue: 7.9 });
    });

    it('an order accepted before locks existed is decided at pickup, as before', async () => {
      const store = await seedEstablishment(h.models, {
        commissionDue: 5.7,
        commissionCollecting: 5.7,
      });
      const a = await seedDriver(h.models);
      const order = await seedOrder(h.models, {
        establishmentId: store,
        subtotal: 10,
        status: OrderStatus.DRIVER_ASSIGNED,
        driverId: a,
      });

      expect(await pickup(a, order)).toBe(4.3);
    });
  });

  describe('nothing to settle: the whole subtotal, and the store is not touched', () => {
    it.each([
      ['the model is inactive', undefined, 'TFTW' as const],
      ['the order is merchant-controlled', CUTOFF, 'MERCHANT' as const],
      ['the order has no paymentControl', CUTOFF, null],
    ])('%s', async (_label, cutoff, controlledBy) => {
      h.setCutoff(cutoff);
      const store = await owingStore();
      const order = await seedOrder(h.models, {
        establishmentId: store,
        subtotal: 10,
        controlledBy,
      });
      const a = await seedDriver(h.models);

      expect((await accept(a, order))['storePay']).toEqual({
        payStore: 10,
        settlement: 0,
        locked: true,
      });

      const after = await storeOf(store);
      expect(after['payLockSeq']).toBeUndefined();
      expect(after).toMatchObject({ commissionDue: 5.5, commissionCollecting: 0 });
    });

    it('the store no longer exists', async () => {
      const order = await seedOrder(h.models, {
        establishmentId: new Types.ObjectId(),
        subtotal: 10,
      });
      const a = await seedDriver(h.models);

      expect((await accept(a, order))['storePay']).toEqual({
        payStore: 10,
        settlement: 0,
        locked: true,
      });
    });
  });

  it('an order already taken is refused and locks nothing', async () => {
    const store = await owingStore();
    const order = await seedOrder(h.models, { establishmentId: store, subtotal: 4.5 });
    const [a, b] = [await seedDriver(h.models), await seedDriver(h.models)];
    await accept(a, order);

    const res = await h.call('POST', `/drivers/orders/${order.toString()}/accept`, driver(b));

    expect(res.status).toBe(409);
    expect((await storeOf(store))['payLockSeq']).toBe(1);
    const stored = await h.models.order.collection.findOne({ _id: order });
    expect(stored?.['driverId']).toEqual(a);
  });
});
