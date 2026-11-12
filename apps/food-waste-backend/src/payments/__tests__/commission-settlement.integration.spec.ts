/**
 * The settlement path, against a real MongoDB replica set.
 *
 * `commission-settlement.spec.ts` proves the arithmetic and
 * `commission.service.spec.ts` proves the branching against mocks. Neither can
 * prove the two things that actually decide whether this model loses money in
 * production, because both need a real database:
 *
 * 1. **Idempotency under concurrency.** PM2 runs one worker per core and the
 *    pickup path retries. Two workers applying the same order must produce one
 *    accrual, not two. That guarantee lives in the unique
 *    `(orderId, type)` index - a mocked model cannot enforce an index.
 * 2. **Read-modify-write safety.** The cap means the new balance depends on
 *    the old one, so it cannot be a bare `$inc`. It is only safe because it
 *    runs inside `session.withTransaction()`, where MongoDB turns a concurrent
 *    write into a conflict the transaction retries. Mocks have no isolation and
 *    would report this safe either way.
 *
 * Requires the local stack:
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import mongoose, { Connection, Model, Types } from 'mongoose';

import {
  EstablishmentSchema,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { OrderSchema, type OrderDocument } from '../../orders/schemas/order.schema';
import { PLATFORM_FOOD_SHARE } from '../../orders/utils/order-pricing.util';
import {
  CommissionLedgerSchema,
  CommissionLedgerType,
  type CommissionLedgerDocument,
} from '../schemas/commission-ledger.schema';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { PlatformTransactionSchema } from '../schemas/platform-transaction.schema';
import { CommissionService, type CommissionOutcome } from '../services/commission.service';

const MONGO_URI = requireMongoTestUri();

const BAG = 5;

describe('CommissionService — against a real MongoDB replica set', () => {
  let connection: Connection;
  let establishmentModel: Model<EstablishmentDocument>;
  let ledgerModel: Model<CommissionLedgerDocument>;
  let service: CommissionService;

  const merchantId = new Types.ObjectId();

  /** A fresh establishment per test, so balances never leak between them. */
  const freshEstablishment = async (commissionDue = 0): Promise<Types.ObjectId> => {
    const id = new Types.ObjectId();
    await establishmentModel.collection.insertOne({
      _id: id,
      name: 'Test Pâtisserie',
      ownerId: merchantId,
      commissionDue,
    } as never);
    return id;
  };

  /** COMMISSION_MODEL_EFFECTIVE_AT as ConfigService returns it. Unset = LEGACY. */
  let cutoff: string | undefined;
  let orderModel: Model<OrderDocument>;

  /**
   * Runs one order through the real transactional path. Defaults are the
   * LEGACY case the original suites were written for: an online payment HELD
   * at pickup, no cutoff configured.
   */
  const applyOrder = async (
    establishmentId: Types.ObjectId,
    orderId: Types.ObjectId,
    opts: { subtotal?: number; controlledBy?: 'TFTW' | 'MERCHANT' } = {},
  ): Promise<CommissionOutcome | null> => {
    const session = await connection.startSession();
    try {
      // A holder, not a variable: TypeScript would keep a variable assigned
      // only inside the callback narrowed to its initial null.
      const outcome: { result: CommissionOutcome | null } = { result: null };
      await session.withTransaction(async () => {
        outcome.result = await service.applyForOrder(
          {
            establishmentId,
            merchantId,
            orderId,
            subtotal: opts.subtotal ?? BAG,
            controlledBy: opts.controlledBy ?? 'TFTW',
            appliedAt: new Date(),
            legacyEligible: true,
          },
          session,
        );
      });
      return outcome.result;
    } finally {
      await session.endSession();
    }
  };

  const balanceOf = async (id: Types.ObjectId): Promise<number> => {
    const doc = await establishmentModel.findById(id).select('commissionDue').lean();
    return doc?.commissionDue ?? 0;
  };

  /** The open collection round (`commissionCollecting`), 0 when none. */
  const roundOf = async (id: Types.ObjectId): Promise<number> => {
    const doc = await establishmentModel.findById(id).select('commissionCollecting').lean();
    return doc?.commissionCollecting ?? 0;
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `commission_settlement_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();

    establishmentModel = connection.model(
      'Establishment',
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    ledgerModel = connection.model(
      'CommissionLedger',
      CommissionLedgerSchema,
    ) as unknown as Model<CommissionLedgerDocument>;

    // The unique (orderId, type) index is the idempotency guarantee under test.
    // `autoIndex` is off in production, so build it explicitly rather than
    // assuming Mongoose did - otherwise this suite would pass by accident.
    await ledgerModel.syncIndexes();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;

    const platformTxModel = connection.model('PlatformTransaction', PlatformTransactionSchema);
    await platformTxModel.syncIndexes();
    service = Object.create(CommissionService.prototype) as CommissionService;
    Object.assign(service, {
      establishmentModel,
      ledgerModel,
      orderModel,
      platformTxModel,
      configService: {
        get: (key: string) => (key === 'COMMISSION_MODEL_EFFECTIVE_AT' ? cutoff : undefined),
      },
      logger: { error: jest.fn(), log: jest.fn(), debug: jest.fn() },
    });
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  it('builds the unique (orderId, type) index this suite depends on', async () => {
    const indexes = await ledgerModel.collection.indexes();
    const guard = indexes.find(i => i.name === 'uniq_commission_ledger_order_type');

    expect(guard).toBeDefined();
    expect(guard?.unique).toBe(true);
  });

  describe('a single order', () => {
    it('credits the merchant the full price and accrues the commission', async () => {
      const est = await freshEstablishment();

      const result = await applyOrder(est, new Types.ObjectId());

      expect(result).toMatchObject({ accrued: 0.95, settled: 0, merchantAmount: BAG });
      expect(await balanceOf(est)).toBe(0.95);
    });

    it('writes the accrual row and its balance snapshot', async () => {
      const est = await freshEstablishment();
      const orderId = new Types.ObjectId();

      await applyOrder(est, orderId);
      const rows = await ledgerModel.find({ orderId }).lean();

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        type: CommissionLedgerType.ACCRUAL,
        amount: 0.95,
        balanceAfter: 0.95,
      });
    });

    it('writes both rows on a settling order, never a single net row', async () => {
      const est = await freshEstablishment(4.75);
      const orderId = new Types.ObjectId();

      await applyOrder(est, orderId);
      const rows = await ledgerModel.find({ orderId }).sort({ createdAt: 1 }).lean();

      // Collapsing these into one net row is what erases the evidence that the
      // sale carried commission - the 19% vs 16% distinction.
      expect(rows.map(r => r.type)).toEqual([
        CommissionLedgerType.ACCRUAL,
        CommissionLedgerType.SETTLEMENT,
      ]);
      expect(await balanceOf(est)).toBe(0.7);
    });
  });

  describe('idempotency', () => {
    it('applies the same order twice as a no-op, not a second accrual', async () => {
      const est = await freshEstablishment();
      const orderId = new Types.ObjectId();

      const first = await applyOrder(est, orderId);
      const second = await applyOrder(est, orderId);

      expect(first).not.toBeNull();
      expect(second).toBeNull();
      expect(await balanceOf(est)).toBe(0.95);
      expect(await ledgerModel.countDocuments({ orderId })).toBe(1);
    });

    it('lets the database reject a duplicate accrual even if the guard is bypassed', async () => {
      // Belt and braces: the service checks first, but the index is what holds
      // when two workers pass that check simultaneously. Asserted directly so a
      // future refactor of the guard cannot silently remove the real guarantee.
      const est = await freshEstablishment();
      const orderId = new Types.ObjectId();
      await applyOrder(est, orderId);

      await expect(
        ledgerModel.collection.insertOne({
          establishmentId: est,
          merchantId,
          orderId,
          type: CommissionLedgerType.ACCRUAL,
          amount: 0.95,
          balanceAfter: 1.9,
          currency: 'TND',
        } as never),
      ).rejects.toThrow(/duplicate key/i);
    });
  });

  describe('concurrency', () => {
    it('loses no accrual when many distinct orders land at once', async () => {
      const est = await freshEstablishment();
      const orders = Array.from({ length: 12 }, () => new Types.ObjectId());

      /*
       * The real hazard: `applyForOrder` reads the balance, computes, writes.
       * Twelve of those overlapping outside a transaction would interleave and
       * lose accruals. Inside one, MongoDB raises a write conflict and retries,
       * so every order must be accounted for.
       */
      const results = await Promise.allSettled(
        orders.map(async id => {
          const applied = await applyOrder(est, id);
          return applied;
        }),
      );
      const rejected = results.filter(r => r.status === 'rejected');

      expect(rejected).toHaveLength(0);

      const accruals = await ledgerModel.countDocuments({
        establishmentId: est,
        type: CommissionLedgerType.ACCRUAL,
      });
      expect(accruals).toBe(orders.length);

      // Nothing discarded: balance == accrued - collected.
      const rows = await ledgerModel.find({ establishmentId: est }).lean();
      const accrued = rows
        .filter(r => r.type === CommissionLedgerType.ACCRUAL)
        .reduce((s, r) => s + r.amount, 0);
      const collected = rows
        .filter(r => r.type === CommissionLedgerType.SETTLEMENT)
        .reduce((s, r) => s + r.amount, 0);

      expect(await balanceOf(est)).toBeCloseTo(accrued - collected, 3);
    }, 60_000);

    it('applies the same order once when it arrives concurrently', async () => {
      const est = await freshEstablishment();
      const orderId = new Types.ObjectId();

      // Two PM2 workers, same retry, same instant.
      const results = await Promise.allSettled([
        applyOrder(est, orderId),
        applyOrder(est, orderId),
      ]);

      const applied = results.filter(r => r.status === 'fulfilled' && r.value !== null);

      expect(applied).toHaveLength(1);
      expect(await ledgerModel.countDocuments({ orderId })).toBe(1);
      expect(await balanceOf(est)).toBe(0.95);
    }, 60_000);
  });

  describe('the take rate, end to end', () => {
    it('converges on 19% across a long run of real orders', async () => {
      const est = await freshEstablishment();
      const ORDERS = 40;

      for (let i = 0; i < ORDERS; i += 1) {
        // Sequential on purpose: this measures the rate the model produces,
        // not its behaviour under contention (covered above).
        await applyOrder(est, new Types.ObjectId());
      }

      const rows = await ledgerModel.find({ establishmentId: est }).lean();
      const accrued = rows
        .filter(r => r.type === CommissionLedgerType.ACCRUAL)
        .reduce((s, r) => s + r.amount, 0);
      const collected = rows
        .filter(r => r.type === CommissionLedgerType.SETTLEMENT)
        .reduce((s, r) => s + r.amount, 0);
      const outstanding = await balanceOf(est);
      const gmv = ORDERS * BAG;

      // Conservation, through MongoDB rather than in JS.
      expect(collected + outstanding).toBeCloseTo(accrued, 3);
      // And the accrual is exactly 19% of everything sold.
      expect(accrued).toBeCloseTo(gmv * PLATFORM_FOOD_SHARE, 3);
      // Collection lags by at most one uncollected balance.
      expect(collected / gmv).toBeGreaterThan(PLATFORM_FOOD_SHARE - 0.03);
      expect(collected / gmv).toBeLessThanOrEqual(PLATFORM_FOOD_SHARE);
    }, 120_000);
  });

  describe('refund reversal', () => {
    it('restores the balance to what it was before a settled order', async () => {
      const est = await freshEstablishment(4.75);
      const orderId = new Types.ObjectId();

      await applyOrder(est, orderId);
      expect(await balanceOf(est)).toBe(0.7);

      const session = await connection.startSession();
      try {
        await session.withTransaction(async () => {
          await service.reverseForOrder(
            { establishmentId: est, merchantId, orderId, subtotal: BAG },
            1,
            session,
          );
        });
      } finally {
        await session.endSession();
      }

      // 3.200 + 2.500 settled back - 0.950 accrual removed = 4.750.
      expect(await balanceOf(est)).toBe(4.75);
      expect(
        await ledgerModel.countDocuments({ orderId, type: CommissionLedgerType.REVERSAL }),
      ).toBe(1);
    });

    it('is a no-op for an order that never reached pickup', async () => {
      const est = await freshEstablishment(3);

      const session = await connection.startSession();
      try {
        await session.withTransaction(async () => {
          await service.reverseForOrder(
            { establishmentId: est, merchantId, orderId: new Types.ObjectId(), subtotal: BAG },
            1,
            session,
          );
        });
      } finally {
        await session.endSession();
      }

      expect(await balanceOf(est)).toBe(3);
    });
  });

  describe('the V2 model, against the real transaction path', () => {
    beforeAll(() => {
      // In the past, so every application below is at or after it.
      cutoff = '2026-01-01T00:00:00+01:00';
    });
    afterAll(() => {
      cutoff = undefined;
    });

    // In write order: the ids are made client-side, in the order the rows are created.
    const rowsFor = (orderId: Types.ObjectId) =>
      ledgerModel.find({ orderId }).sort({ _id: 1 }).lean();

    it('writes an ACCRUAL for a cash sale, and SETTLEMENT then ACCRUAL for a settling sale', async () => {
      const est = await freshEstablishment(5);
      const settling = new Types.ObjectId();
      const cash = new Types.ObjectId();

      await applyOrder(est, settling, { subtotal: 10, controlledBy: 'TFTW' });
      await applyOrder(est, cash, { subtotal: 10, controlledBy: 'MERCHANT' });

      const settlingRows = await rowsFor(settling);
      expect(settlingRows.map(r => r.type)).toEqual([
        CommissionLedgerType.SETTLEMENT,
        CommissionLedgerType.ACCRUAL,
      ]);
      expect(settlingRows[0]).toMatchObject({ amount: 5, balanceDelta: -5, balanceAfter: 0 });
      expect(settlingRows[1]).toMatchObject({ amount: 1.9, balanceDelta: 1.9, balanceAfter: 1.9 });

      const cashRows = await rowsFor(cash);
      expect(cashRows.map(r => r.type)).toEqual([CommissionLedgerType.ACCRUAL]);
      expect(await balanceOf(est)).toBe(3.8);
    });

    it("collects in rounds, to the millime: the owner's 2026-11-11 example, stored", async () => {
      const est = await freshEstablishment(5.7);
      const steps: Array<[number, number, number, number]> = [
        // [subtotal, merchant paid, balance after, round left after]
        [2, 0, 4.08, 3.7],
        [10, 6.3, 2.28, 0],
        [10, 10, 4.18, 0],
        [10, 10, 6.08, 0],
        [10, 3.92, 1.9, 0],
      ];

      for (const [subtotal, paid, due, round] of steps) {
        const decision = await applyOrder(est, new Types.ObjectId(), {
          subtotal,
          controlledBy: 'TFTW',
        });

        expect({
          paid: decision?.merchantAmount,
          due: await balanceOf(est),
          round: await roundOf(est),
          roundAfter: decision?.collectingAfter,
        }).toEqual({ paid, due, round, roundAfter: round });
      }

      // Every movement is in the ledger: the balance replays from its rows.
      const rows = await ledgerModel.find({ establishmentId: est }).lean();
      const replayed = rows.reduce((sum, r) => sum + r.balanceDelta, 5.7);
      expect(parseFloat(replayed.toFixed(3))).toBe(1.9);
    }, 60_000);

    it('freezes order.commission with the same figures as the ledger', async () => {
      const est = await freshEstablishment(20);
      const orderId = new Types.ObjectId();
      await orderModel.collection.insertOne({ _id: orderId, pricing: { subtotal: 10 } } as never);

      await applyOrder(est, orderId, { subtotal: 10, controlledBy: 'TFTW' });

      const order = await orderModel.findById(orderId).lean();
      expect(order?.commission).toMatchObject({
        model: 'V2',
        kind: 'SETTLEMENT',
        controlledBy: 'TFTW',
        accrued: 1.9,
        settled: 10,
        merchantAmount: 0,
        dueBefore: 20,
        dueAfter: 11.9,
        collectingBefore: 0,
        collectingAfter: 10,
      });
      expect(order?.pricing).toMatchObject({ merchantAmount: 0, commissionSettled: 10 });
    });

    it('applies a settling order once when two workers confirm it at the same instant', async () => {
      const est = await freshEstablishment(5);
      const orderId = new Types.ObjectId();

      const results = await Promise.allSettled([
        applyOrder(est, orderId, { subtotal: 10 }),
        applyOrder(est, orderId, { subtotal: 10 }),
      ]);

      const applied = results.filter(r => r.status === 'fulfilled' && r.value !== null);
      expect(applied).toHaveLength(1);
      // The winner's two rows only - nothing from the loser.
      expect((await rowsFor(orderId)).map(r => r.type)).toEqual([
        CommissionLedgerType.SETTLEMENT,
        CommissionLedgerType.ACCRUAL,
      ]);
      expect(await balanceOf(est)).toBe(1.9);
      expect(await roundOf(est)).toBe(0);
    }, 60_000);

    it('conserves the balance across many concurrent cash and online sales', async () => {
      const est = await freshEstablishment(0);
      const orders = Array.from({ length: 16 }, (_, i) => ({
        id: new Types.ObjectId(),
        controlledBy: (i % 3 === 0 ? 'MERCHANT' : 'TFTW') as 'TFTW' | 'MERCHANT',
        subtotal: 8 + (i % 5),
      }));

      const results = await Promise.allSettled(
        orders.map(async o => {
          const r = await applyOrder(est, o.id, {
            subtotal: o.subtotal,
            controlledBy: o.controlledBy,
          });
          return r;
        }),
      );
      expect(results.filter(r => r.status === 'rejected')).toHaveLength(0);

      const rows = await ledgerModel.find({ establishmentId: est }).lean();
      // Every order accrued exactly once; a settling one also settled once.
      const accruals = rows.filter(r => r.type === CommissionLedgerType.ACCRUAL);
      expect(accruals).toHaveLength(orders.length);
      expect(new Set(accruals.map(r => r.orderId?.toString())).size).toBe(orders.length);
      const settlements = rows.filter(r => r.type === CommissionLedgerType.SETTLEMENT);
      expect(new Set(settlements.map(r => r.orderId?.toString())).size).toBe(settlements.length);
      expect(settlements.length).toBeGreaterThan(0);

      const sumDelta = rows.reduce((sum, r) => sum + r.balanceDelta, 0);
      expect(await balanceOf(est)).toBeCloseTo(sumDelta, 3);
      // The round never ends up larger than the balance.
      expect(await roundOf(est)).toBeLessThanOrEqual(Math.max(await balanceOf(est), 0));

      // Merchant-collected sales never settled.
      const merchantIds = new Set(
        orders.filter(o => o.controlledBy === 'MERCHANT').map(o => o.id.toString()),
      );
      const settledMerchant = rows.filter(
        r =>
          r.type === CommissionLedgerType.SETTLEMENT &&
          merchantIds.has(r.orderId?.toString() ?? ''),
      );
      expect(settledMerchant).toHaveLength(0);
    }, 120_000);

    it('reverses a V2 settlement: the debt it paid back, its own 19% removed', async () => {
      const est = await freshEstablishment(20);
      const orderId = new Types.ObjectId();
      await applyOrder(est, orderId, { subtotal: 10, controlledBy: 'TFTW' });
      expect(await balanceOf(est)).toBe(11.9);
      expect(await roundOf(est)).toBe(10);

      const session = await connection.startSession();
      try {
        await session.withTransaction(async () => {
          await service.reverseForOrder(
            { establishmentId: est, merchantId, orderId, subtotal: 10 },
            1,
            session,
          );
        });
      } finally {
        await session.endSession();
      }

      // 11.9 + 10 settled back - 1.9 accrual removed. The round stays 10: the
      // debt given back waits for the next round.
      expect(await balanceOf(est)).toBe(20);
      expect(await roundOf(est)).toBe(10);
    });

    /** Reverses `ratio` of an order in its own transaction, as a refund does. */
    const refund = async (
      est: Types.ObjectId,
      orderId: Types.ObjectId,
      subtotal: number,
      ratio: number,
    ): Promise<void> => {
      const session = await connection.startSession();
      try {
        await session.withTransaction(async () => {
          await service.reverseForOrder(
            { establishmentId: est, merchantId, orderId, subtotal },
            ratio,
            session,
          );
        });
      } finally {
        await session.endSession();
      }
    };

    it('a refund that takes the balance under the open round shrinks the round to it', async () => {
      const est = await freshEstablishment(0);
      const merchantSale = new Types.ObjectId();
      // 5.70 accrued on a merchant-controlled sale, then a TFTW order opens a
      // round of 5.70 and collects 2 of it: due 4.08, round 3.70.
      await applyOrder(est, merchantSale, { subtotal: 30, controlledBy: 'MERCHANT' });
      await applyOrder(est, new Types.ObjectId(), { subtotal: 2, controlledBy: 'TFTW' });
      expect([await balanceOf(est), await roundOf(est)]).toEqual([4.08, 3.7]);

      // Half the merchant sale refunded: 2.85 of its accrual comes off.
      await refund(est, merchantSale, 30, 0.5);

      expect(await balanceOf(est)).toBe(1.23);
      // Never collect more than is owed: the stored round is cut to the balance.
      expect(await roundOf(est)).toBe(1.23);
    });

    it('a refund that turns the balance into a credit closes the round', async () => {
      const est = await freshEstablishment(0);
      const merchantSale = new Types.ObjectId();
      await applyOrder(est, merchantSale, { subtotal: 30, controlledBy: 'MERCHANT' });
      await applyOrder(est, new Types.ObjectId(), { subtotal: 2, controlledBy: 'TFTW' });

      await refund(est, merchantSale, 30, 1);

      expect(await balanceOf(est)).toBe(-1.62);
      expect(await roundOf(est)).toBe(0);
    });
  });

  describe('the pre-cutoff engine while a round is open', () => {
    it('keeps the stored round within the balance it leaves', async () => {
      // No cutoff: the LEGACY engine, which knows no rounds.
      const est = await freshEstablishment(5.7);
      await establishmentModel.collection.updateOne(
        { _id: est },
        { $set: { commissionCollecting: 5.7 } },
      );

      // 5.70 + 0.38 accrued = 6.08 >= 5: it settles the whole 2 of this order.
      const outcome = await applyOrder(est, new Types.ObjectId(), { subtotal: 2 });

      expect(outcome).toMatchObject({
        model: 'LEGACY',
        settled: 2,
        dueAfter: 4.08,
        collectingBefore: 5.7,
        collectingAfter: 4.08,
      });
      expect(await balanceOf(est)).toBe(4.08);
      expect(await roundOf(est)).toBe(4.08);
    });
  });
});
