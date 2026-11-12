/**
 * The driver sees roughly what he will pay the store before he accepts
 * (`payMerchantEstimate`), over HTTP against a real MongoDB replica set.
 *
 * The estimate is the commission rule (`decideCommission`) run read-only on the
 * store's balance and round as they are now; the final figure is frozen at
 * pickup (`driverInstruction.payMerchant`). Model inactive, or an order with
 * no `paymentControl`: the full subtotal. The store's own balance never
 * reaches the driver: the store is populated with its name only.
 *
 * Spec: `.claude/work/driver-settlement-rounds-and-reports.md` (T3).
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/drivers/__tests__/driver-pay-estimate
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

describe('driver pay estimate (real MongoDB, HTTP)', () => {
  let h: DriverHttpApp;

  beforeAll(async () => {
    h = await startDriverHttpApp('driver_pay_estimate');
  }, 60_000);

  afterAll(async () => {
    await h.close();
  });

  beforeEach(async () => {
    h.setCutoff(CUTOFF);
    jest.restoreAllMocks();
    await h.models.order.collection.deleteMany({});
    await h.models.establishment.collection.deleteMany({});
  });

  const available = async (driverId: Types.ObjectId): Promise<Json[]> => {
    const res = await h.call(
      'GET',
      `/drivers/orders/available?lat=${STORE.lat}&lng=${STORE.lng}`,
      h.as(driverId, UserRole.DRIVER),
    );
    expect(res.status).toBe(200);
    return res.body['data'] as Json[];
  };

  const byId = (rows: Json[], id: Types.ObjectId): Json | undefined =>
    rows.find(row => row['_id'] === id.toString());

  /**
   * The balance reads of a `find` spy. Populating the store's name is a find
   * too, but Mongoose passes it the projection as a second argument; the
   * estimate's own read selects through the query, so it has one argument.
   */
  const balanceReads = (find: jest.SpyInstance): unknown[][] =>
    find.mock.calls.filter((args: unknown[]) => args[1] === undefined);

  /** The estimate's balance read throws; the store-name populate still works. */
  const failBalanceReads = (): void => {
    const find = h.models.establishment.find.bind(h.models.establishment) as (
      ...args: unknown[]
    ) => unknown;
    jest.spyOn(h.models.establishment, 'find').mockImplementation(((...args: unknown[]) => {
      if (args[1] === undefined) {
        throw new Error('balance read down');
      }
      return find(...args);
    }) as never);
  };

  describe('GET /drivers/orders/available', () => {
    it('an idle store is paid the whole subtotal', async () => {
      const driverId = await seedDriver(h.models);
      const store = await seedEstablishment(h.models, { commissionDue: 2.28 });
      const order = await seedOrder(h.models, { establishmentId: store, subtotal: 10 });

      const rows = await available(driverId);

      expect(byId(rows, order)?.['payMerchantEstimate']).toBe(10);
    });

    it('a store in an open round is paid what the round leaves', async () => {
      const driverId = await seedDriver(h.models);
      const store = await seedEstablishment(h.models, {
        commissionDue: 5.7,
        commissionCollecting: 5.7,
      });
      const order = await seedOrder(h.models, { establishmentId: store, subtotal: 10 });

      const rows = await available(driverId);

      expect(byId(rows, order)?.['payMerchantEstimate']).toBe(4.3);
    });

    it('an open round smaller than the balance takes only the round', async () => {
      const driverId = await seedDriver(h.models);
      const store = await seedEstablishment(h.models, {
        commissionDue: 8,
        commissionCollecting: 2,
      });
      const order = await seedOrder(h.models, { establishmentId: store, subtotal: 10 });

      const rows = await available(driverId);

      expect(byId(rows, order)?.['payMerchantEstimate']).toBe(8);
    });

    it('a balance at the threshold opens a round: the whole balance is taken', async () => {
      const driverId = await seedDriver(h.models);
      const store = await seedEstablishment(h.models, { commissionDue: 6.08 });
      const order = await seedOrder(h.models, { establishmentId: store, subtotal: 10 });

      const rows = await available(driverId);

      expect(byId(rows, order)?.['payMerchantEstimate']).toBe(3.92);
    });

    it('two orders of one store: each estimated on the balance now, one store read', async () => {
      const driverId = await seedDriver(h.models);
      const store = await seedEstablishment(h.models, {
        commissionDue: 5.7,
        commissionCollecting: 5.7,
      });
      const small = await seedOrder(h.models, { establishmentId: store, subtotal: 2 });
      const large = await seedOrder(h.models, { establishmentId: store, subtotal: 10 });
      const find = jest.spyOn(h.models.establishment, 'find');

      const rows = await available(driverId);

      expect(byId(rows, small)?.['payMerchantEstimate']).toBe(0);
      expect(byId(rows, large)?.['payMerchantEstimate']).toBe(4.3);
      const reads = balanceReads(find);
      expect(reads).toHaveLength(1);
      expect(reads[0]?.[0]).toEqual({ _id: { $in: [store] } });
    });

    it('with the model inactive, the whole subtotal and no store read', async () => {
      h.setCutoff(undefined);
      const driverId = await seedDriver(h.models);
      const store = await seedEstablishment(h.models, {
        commissionDue: 5.7,
        commissionCollecting: 5.7,
      });
      const order = await seedOrder(h.models, { establishmentId: store, subtotal: 10 });
      const find = jest.spyOn(h.models.establishment, 'find');

      const rows = await available(driverId);

      expect(byId(rows, order)?.['payMerchantEstimate']).toBe(10);
      expect(balanceReads(find)).toHaveLength(0);
    });

    it('the whole subtotal is quoted to the millime', async () => {
      h.setCutoff(undefined);
      const driverId = await seedDriver(h.models);
      const store = await seedEstablishment(h.models);
      const order = await seedOrder(h.models, { establishmentId: store, subtotal: 10.12345 });

      const rows = await available(driverId);

      expect(byId(rows, order)?.['payMerchantEstimate']).toBe(10.123);
    });

    it('with the cutoff still ahead, the whole subtotal', async () => {
      h.setCutoff(new Date(Date.now() + 86_400_000).toISOString());
      const driverId = await seedDriver(h.models);
      const store = await seedEstablishment(h.models, {
        commissionDue: 5.7,
        commissionCollecting: 5.7,
      });
      const order = await seedOrder(h.models, { establishmentId: store, subtotal: 10 });

      const rows = await available(driverId);

      expect(byId(rows, order)?.['payMerchantEstimate']).toBe(10);
    });

    it('an order with no paymentControl is never guessed: the whole subtotal', async () => {
      const driverId = await seedDriver(h.models);
      const store = await seedEstablishment(h.models, {
        commissionDue: 5.7,
        commissionCollecting: 5.7,
      });
      const order = await seedOrder(h.models, {
        establishmentId: store,
        subtotal: 10,
        controlledBy: null,
      });
      const find = jest.spyOn(h.models.establishment, 'find');

      const rows = await available(driverId);

      expect(byId(rows, order)?.['payMerchantEstimate']).toBe(10);
      // Nothing to decide: no store balance is read.
      expect(balanceReads(find)).toHaveLength(0);
    });

    it('a merchant-controlled order settles nothing: the whole subtotal', async () => {
      const driverId = await seedDriver(h.models);
      const store = await seedEstablishment(h.models, {
        commissionDue: 5.7,
        commissionCollecting: 5.7,
      });
      const order = await seedOrder(h.models, {
        establishmentId: store,
        subtotal: 10,
        controlledBy: 'MERCHANT',
      });

      const rows = await available(driverId);

      expect(byId(rows, order)?.['payMerchantEstimate']).toBe(10);
    });

    it('a store that no longer exists: the whole subtotal, and no balance read for it', async () => {
      const driverId = await seedDriver(h.models);
      const order = await seedOrder(h.models, {
        establishmentId: new Types.ObjectId(),
        subtotal: 10,
      });
      const find = jest.spyOn(h.models.establishment, 'find');

      const rows = await available(driverId);

      expect(byId(rows, order)?.['payMerchantEstimate']).toBe(10);
      // Populated as null: never turned into a made-up id and looked up.
      expect(balanceReads(find)).toHaveLength(0);
    });

    it('a failed balance read still answers the pool, each order at its subtotal', async () => {
      const driverId = await seedDriver(h.models);
      const store = await seedEstablishment(h.models, {
        commissionDue: 5.7,
        commissionCollecting: 5.7,
      });
      const order = await seedOrder(h.models, { establishmentId: store, subtotal: 10.12345 });
      failBalanceReads();

      const rows = await available(driverId);

      expect(byId(rows, order)?.['payMerchantEstimate']).toBe(10.123);
      expect((byId(rows, order)?.['establishmentId'] as Json)['name']).toBe('Boulangerie du Lac');
    });

    it('names the store and nothing else about it, and still hides the codes', async () => {
      const driverId = await seedDriver(h.models);
      const store = await seedEstablishment(h.models, {
        commissionDue: 5.7,
        commissionCollecting: 5.7,
        name: 'Pâtisserie Carthage',
      });
      await seedOrder(h.models, { establishmentId: store });

      const [row] = await available(driverId);

      const establishment = row?.['establishmentId'] as Json;
      expect(establishment['name']).toBe('Pâtisserie Carthage');
      expect(establishment['_id']).toBe(store.toString());
      for (const key of Object.keys(establishment)) {
        expect(['_id', 'id', 'name']).toContain(key);
      }
      expect(JSON.stringify(row)).not.toContain('commissionDue');
      expect(row?.['pickupDetails']).not.toHaveProperty('pickupCode');
    });
  });

  describe('GET /drivers/orders/active', () => {
    const active = async (driverId: Types.ObjectId): Promise<Json | null> => {
      const res = await h.call('GET', '/drivers/orders/active', h.as(driverId, UserRole.DRIVER));
      expect(res.status).toBe(200);
      return res.body['data'] as Json | null;
    };

    it('before pickup, carries the estimate and the store name', async () => {
      const driverId = await seedDriver(h.models);
      const store = await seedEstablishment(h.models, {
        commissionDue: 5.7,
        commissionCollecting: 5.7,
      });
      await seedOrder(h.models, {
        establishmentId: store,
        subtotal: 10,
        status: OrderStatus.DRIVER_ASSIGNED,
        driverId,
      });

      const order = await active(driverId);

      expect(order?.['payMerchantEstimate']).toBe(4.3);
      expect((order?.['establishmentId'] as Json)['name']).toBe('Boulangerie du Lac');
      expect(JSON.stringify(order)).not.toContain('commissionCollecting');
    });

    it('after pickup, no estimate: the frozen instruction is the figure', async () => {
      const driverId = await seedDriver(h.models);
      const store = await seedEstablishment(h.models, {
        commissionDue: 5.7,
        commissionCollecting: 5.7,
      });
      await seedOrder(h.models, {
        establishmentId: store,
        subtotal: 10,
        status: OrderStatus.OUT_FOR_DELIVERY,
        driverId,
      });
      const find = jest.spyOn(h.models.establishment, 'find');

      const order = await active(driverId);

      expect(order).not.toBeNull();
      expect(order).not.toHaveProperty('payMerchantEstimate');
      expect((order?.['establishmentId'] as Json)['name']).toBe('Boulangerie du Lac');
      expect(balanceReads(find)).toHaveLength(0);
    });

    it('a failed balance read still answers the active order, at its subtotal', async () => {
      const driverId = await seedDriver(h.models);
      const store = await seedEstablishment(h.models, {
        commissionDue: 5.7,
        commissionCollecting: 5.7,
      });
      await seedOrder(h.models, {
        establishmentId: store,
        subtotal: 10,
        status: OrderStatus.DRIVER_ASSIGNED,
        driverId,
      });
      failBalanceReads();

      const order = await active(driverId);

      expect(order?.['payMerchantEstimate']).toBe(10);
    });

    it('no active order: null', async () => {
      const driverId = await seedDriver(h.models);

      expect(await active(driverId)).toBeNull();
    });
  });
});
