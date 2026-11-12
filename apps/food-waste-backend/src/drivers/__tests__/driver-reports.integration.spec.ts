/**
 * Driver reports, failed-delivery rows, the per-order trail and the admin
 * review routes, over HTTP against a real MongoDB replica set.
 *
 * - `POST /drivers/orders/:id/reports`: this driver's order, from accept to
 *   finish (DRIVER_ASSIGNED, OUT_FOR_DELIVERY). It never moves the order. The
 *   distances to the customer's pin and to the store are computed on the
 *   server. At most 20 per order per driver.
 * - `POST /drivers/orders/:id/fail` writes a FAILURE row in the same
 *   transaction as the failure itself, with or without a position (older apps
 *   send none); a refused or rolled-back failure writes nothing.
 * - The heartbeat appends to the held order's trail, at most one point per
 *   20 s, and stays 204 when the trail write fails.
 * - `/admin/driver-reports`: list, detail, review. Admin only.
 *
 * Spec: `.claude/work/driver-settlement-rounds-and-reports.md` (T4-T6).
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/drivers/__tests__/driver-reports
 */
import { randomUUID } from 'crypto';

import { UserRole } from '@foodwaste/shared';
import { Types } from 'mongoose';

import { assertResponseContract, type HttpMethod } from '../../../test/helpers/api-contract';
import { OrderStatus } from '../../orders/schemas/order.schema';
import {
  DRIVER_TRAIL_READ_LIMIT,
  DRIVER_TRAIL_RETENTION_SECONDS,
} from '../schemas/driver-trail-point.schema';
import {
  CUSTOMER_PIN,
  type DriverHttpApp,
  type Json,
  type Reply,
  STORE,
  seedDriver,
  seedEstablishment,
  seedOrder,
  seedUser,
  startDriverHttpApp,
} from '../../../test/helpers/driver-http-app';

/** 0.01 deg of latitude south of the pin, on its meridian: 1111.95 m (R = 6371 km). */
const SOUTH_OF_PIN = { lat: CUSTOMER_PIN.lat - 0.01, lng: CUSTOMER_PIN.lng };
/** The same point is 0.01 deg of longitude west of the store, at 36.8 N: 890.38 m. */
const TO_PIN_M = 1112;
const TO_STORE_M = 890;

describe('driver reports, failures, trail and admin review (real MongoDB, HTTP)', () => {
  let h: DriverHttpApp;
  let adminId: Types.ObjectId;

  beforeAll(async () => {
    h = await startDriverHttpApp('driver_reports');
    adminId = await seedUser(h.models, UserRole.ADMIN);
  }, 60_000);

  afterAll(async () => {
    await h.close();
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    await Promise.all([
      h.models.order.collection.deleteMany({}),
      h.models.report.collection.deleteMany({}),
      h.models.trail.collection.deleteMany({}),
    ]);
  });

  /** A 2xx reply is also held to the published contract. */
  const call = async (
    method: HttpMethod & ('GET' | 'POST' | 'PATCH'),
    path: string,
    user: string,
    body?: unknown,
  ): Promise<Reply> => {
    const reply = await h.call(method, path, user, body);
    assertResponseContract({ method, path, status: reply.status, body: reply.body });
    return reply;
  };

  const asDriver = (id: Types.ObjectId): string => h.as(id, UserRole.DRIVER);
  const asAdmin = (): string => h.as(adminId, UserRole.ADMIN);

  const heldOrder = async (
    driverId: Types.ObjectId,
    status: OrderStatus = OrderStatus.DRIVER_ASSIGNED,
    extra: Partial<Parameters<typeof seedOrder>[1]> = {},
  ): Promise<{ orderId: Types.ObjectId; storeId: Types.ObjectId }> => {
    const storeId = await seedEstablishment(h.models, { name: 'Boulangerie du Lac' });
    const orderId = await seedOrder(h.models, {
      establishmentId: storeId,
      status,
      driverId,
      ...extra,
    });
    return { orderId, storeId };
  };

  const report = async (
    driverId: Types.ObjectId,
    orderId: Types.ObjectId,
    body: Json = {},
  ): Promise<Reply> => {
    const reply = await call(
      'POST',
      `/drivers/orders/${orderId.toString()}/reports`,
      asDriver(driverId),
      { clientReportId: randomUUID(), reason: 'CUSTOMER_UNREACHABLE', ...SOUTH_OF_PIN, ...body },
    );
    return reply;
  };

  const statusOf = async (orderId: Types.ObjectId): Promise<unknown> => {
    const order = await h.models.order.collection.findOne({ _id: orderId });
    return order?.['status'];
  };

  const idOf = (reply: Reply): string => (reply.body['data'] as Json)['id'] as string;
  const idsOf = (reply: Reply): unknown[] => (reply.body['data'] as Json[]).map(r => r['id']);

  // ─── POST /drivers/orders/:id/reports ─────────────────────────────────────

  describe('POST /drivers/orders/:id/reports', () => {
    it.each([OrderStatus.DRIVER_ASSIGNED, OrderStatus.OUT_FOR_DELIVERY])(
      'stores the report while the order is %s, and leaves the order as it was',
      async status => {
        const driverId = await seedDriver(h.models);
        const { orderId, storeId } = await heldOrder(driverId, status);

        const res = await report(driverId, orderId, { accuracyMeters: 12 });

        expect(res.status).toBe(201);
        const data = res.body['data'] as Json;
        expect(data).toEqual(
          expect.objectContaining({
            orderId: orderId.toString(),
            driverId: driverId.toString(),
            establishmentId: storeId.toString(),
            kind: 'REPORT',
            reason: 'CUSTOMER_UNREACHABLE',
            note: null,
            position: SOUTH_OF_PIN,
            accuracyMeters: 12,
            orderStatusAtReport: status,
            reviewStatus: 'OPEN',
            reviewedAt: null,
            adminNote: null,
          }),
        );
        expect(await statusOf(orderId)).toBe(status);
        const stored = await h.models.report.collection.findOne({ orderId });
        expect(stored?.['position']).toEqual({
          type: 'Point',
          coordinates: [SOUTH_OF_PIN.lng, SOUTH_OF_PIN.lat],
        });
      },
    );

    it('measures the distances to the customer pin and to the store on the server', async () => {
      const driverId = await seedDriver(h.models);
      const { orderId } = await heldOrder(driverId);

      const res = await report(driverId, orderId);

      const data = res.body['data'] as Json;
      expect(data['distanceToCustomerMeters']).toBe(TO_PIN_M);
      expect(data['distanceToStoreMeters']).toBe(TO_STORE_M);
    });

    it('a driver standing on the pin is 0 m from it', async () => {
      const driverId = await seedDriver(h.models);
      const { orderId } = await heldOrder(driverId);

      const res = await report(driverId, orderId, CUSTOMER_PIN);

      expect((res.body['data'] as Json)['distanceToCustomerMeters']).toBe(0);
    });

    it('a point the order does not hold is a null distance, not 0', async () => {
      const driverId = await seedDriver(h.models);
      const { orderId } = await heldOrder(driverId, OrderStatus.DRIVER_ASSIGNED, {
        customerPin: null,
        store: null,
      });

      const res = await report(driverId, orderId);

      expect(res.status).toBe(201);
      const data = res.body['data'] as Json;
      expect(data['distanceToCustomerMeters']).toBeNull();
      expect(data['distanceToStoreMeters']).toBeNull();
    });

    it.each([OrderStatus.CONFIRMED, OrderStatus.DELIVERED, OrderStatus.CANCELLED])(
      'refuses an order that is %s with DRIVER_ORDER_NOT_YOURS, writing nothing',
      async status => {
        const driverId = await seedDriver(h.models);
        const { orderId } = await heldOrder(driverId, status);

        const res = await report(driverId, orderId);

        expect(res.status).toBe(404);
        expect(res.body['code']).toBe('DRIVER_ORDER_NOT_YOURS');
        expect(await h.models.report.countDocuments({})).toBe(0);
        expect(await statusOf(orderId)).toBe(status);
      },
    );

    it("refuses another driver's order the same way", async () => {
      const owner = await seedDriver(h.models);
      const other = await seedDriver(h.models);
      const { orderId } = await heldOrder(owner);

      const res = await report(other, orderId);

      expect(res.status).toBe(404);
      expect(res.body['code']).toBe('DRIVER_ORDER_NOT_YOURS');
      expect(await h.models.report.countDocuments({})).toBe(0);
    });

    it('an unknown order is the same answer', async () => {
      const driverId = await seedDriver(h.models);

      const res = await report(driverId, new Types.ObjectId());

      expect(res.status).toBe(404);
      expect(res.body['code']).toBe('DRIVER_ORDER_NOT_YOURS');
    });

    it('is refused to a merchant', async () => {
      const driverId = await seedDriver(h.models);
      const { orderId } = await heldOrder(driverId);
      const merchant = await seedUser(h.models, UserRole.MERCHANT);

      const res = await h.call(
        'POST',
        `/drivers/orders/${orderId.toString()}/reports`,
        h.as(merchant, UserRole.MERCHANT),
        { reason: 'CUSTOMER_UNREACHABLE', ...SOUTH_OF_PIN },
      );

      expect(res.status).toBe(403);
    });

    describe('the body', () => {
      it.each<[string, Json]>([
        ['an unknown reason', { reason: 'CUSTOMER_REFUSED' }],
        ['OTHER with no note', { reason: 'OTHER' }],
        ['OTHER with a blank note', { reason: 'OTHER', note: '   ' }],
        ['a note over 500 characters', { note: 'x'.repeat(501) }],
        ['a latitude out of range', { lat: 91 }],
        ['a longitude out of range', { lng: -181 }],
        ['no position', { lat: undefined, lng: undefined }],
        ['a negative accuracy', { accuracyMeters: -1 }],
        ['an accuracy above 10 km', { accuracyMeters: 10_001 }],
        ['no clientReportId', { clientReportId: undefined }],
        ['a clientReportId that is not a UUID', { clientReportId: 'retry-1' }],
        // A v1 UUID: the app makes v4 ids.
        [
          'a clientReportId that is not v4',
          { clientReportId: 'a8098c1a-f86e-11da-bd1a-00112444be1e' },
        ],
      ])('refuses %s with 400, writing nothing', async (_label, body) => {
        const driverId = await seedDriver(h.models);
        const { orderId } = await heldOrder(driverId);

        const res = await report(driverId, orderId, body);

        expect(res.status).toBe(400);
        expect(await h.models.report.countDocuments({})).toBe(0);
      });

      it('keeps the note with OTHER', async () => {
        const driverId = await seedDriver(h.models);
        const { orderId } = await heldOrder(driverId);

        const res = await report(driverId, orderId, {
          reason: 'OTHER',
          note: 'The building has two entrances',
        });

        expect(res.status).toBe(201);
        expect((res.body['data'] as Json)['note']).toBe('The building has two entrances');
      });
    });

    describe('the cap of 20 per order and driver', () => {
      const seedReports = async (
        orderId: Types.ObjectId,
        driverId: Types.ObjectId,
        count: number,
      ): Promise<void> => {
        await h.models.report.collection.insertMany(
          Array.from({ length: count }, () => ({
            orderId,
            driverId,
            establishmentId: new Types.ObjectId(),
            kind: 'REPORT',
            reason: 'OTHER',
            note: 'seeded',
            orderStatusAtReport: OrderStatus.DRIVER_ASSIGNED,
            reviewStatus: 'OPEN',
            createdAt: new Date(),
          })),
        );
      };

      it('takes the 20th', async () => {
        const driverId = await seedDriver(h.models);
        const { orderId } = await heldOrder(driverId);
        await seedReports(orderId, driverId, 19);

        const res = await report(driverId, orderId);

        expect(res.status).toBe(201);
      });

      it('refuses the 21st with DRIVER_REPORT_LIMIT_REACHED', async () => {
        const driverId = await seedDriver(h.models);
        const { orderId } = await heldOrder(driverId);
        await seedReports(orderId, driverId, 20);

        const res = await report(driverId, orderId);

        expect(res.status).toBe(409);
        expect(res.body['code']).toBe('DRIVER_REPORT_LIMIT_REACHED');
        expect(await h.models.report.countDocuments({ orderId })).toBe(20);
      });

      it("does not count another driver's reports on the same order", async () => {
        const driverId = await seedDriver(h.models);
        const { orderId } = await heldOrder(driverId);
        await seedReports(orderId, new Types.ObjectId(), 20);

        const res = await report(driverId, orderId);

        expect(res.status).toBe(201);
      });

      it('a repeat of the 20th is the 20th, not a refused 21st', async () => {
        const driverId = await seedDriver(h.models);
        const { orderId } = await heldOrder(driverId);
        await seedReports(orderId, driverId, 19);
        const clientReportId = randomUUID();

        const first = await report(driverId, orderId, { clientReportId });
        const repeat = await report(driverId, orderId, { clientReportId });

        expect(first.status).toBe(201);
        expect(repeat.status).toBe(201);
        expect(repeat.body['data']).toEqual(first.body['data']);
        expect(await h.models.report.countDocuments({ orderId })).toBe(20);
      });

      it('reports racing at 19: exactly one is the 20th, the others are refused', async () => {
        const driverId = await seedDriver(h.models);
        const { orderId } = await heldOrder(driverId);
        await seedReports(orderId, driverId, 19);
        // Every racer has counted 19 before any of them writes: the race,
        // made certain instead of left to timing.
        const racers = 5;
        const realCount = h.models.report.countDocuments.bind(h.models.report) as (
          filter: object,
        ) => Promise<number>;
        let arrivals = 0;
        let releaseAll = (): void => undefined;
        const allCounted = new Promise<void>(resolve => {
          releaseAll = resolve;
        });
        jest.spyOn(h.models.report, 'countDocuments').mockImplementation((async (
          filter: object,
        ) => {
          const counted = await realCount(filter);
          arrivals += 1;
          if (arrivals <= racers) {
            if (arrivals === racers) {
              releaseAll();
            }
            await allCounted;
          }
          return counted;
        }) as never);

        const replies = await Promise.all(
          Array.from({ length: racers }, async () => {
            const reply = await report(driverId, orderId);
            return reply;
          }),
        );

        expect(replies.filter(r => r.status === 201)).toHaveLength(1);
        const refused = replies.filter(r => r.status === 409);
        expect(refused).toHaveLength(racers - 1);
        expect(new Set(refused.map(r => r.body['code']))).toEqual(
          new Set(['DRIVER_REPORT_LIMIT_REACHED']),
        );
        expect(await h.models.report.countDocuments({ orderId, kind: 'REPORT' })).toBe(20);
      });

      it('many reports at once on an empty order store exactly 20', async () => {
        const driverId = await seedDriver(h.models);
        const { orderId } = await heldOrder(driverId);

        const replies = await Promise.all(
          Array.from({ length: 25 }, async () => {
            const reply = await report(driverId, orderId);
            return reply;
          }),
        );

        expect(replies.filter(r => r.status === 201)).toHaveLength(20);
        expect(replies.filter(r => r.status === 409)).toHaveLength(5);
        expect(await h.models.report.countDocuments({ orderId, kind: 'REPORT' })).toBe(20);
      });

      it('a numbering gap left by older rows never blocks the next report', async () => {
        const driverId = await seedDriver(h.models);
        const { orderId } = await heldOrder(driverId);
        // Two rows numbered 1 and 3: the count says the next is 3, which is taken.
        await h.models.report.collection.insertMany(
          [1, 3].map(slot => ({
            orderId,
            driverId,
            establishmentId: new Types.ObjectId(),
            kind: 'REPORT',
            slot,
            reason: 'OTHER',
            note: 'seeded',
            orderStatusAtReport: OrderStatus.DRIVER_ASSIGNED,
            reviewStatus: 'OPEN',
            createdAt: new Date(),
          })),
        );

        const res = await report(driverId, orderId);

        expect(res.status).toBe(201);
        expect(await h.models.report.countDocuments({ orderId })).toBe(3);
      });
    });

    describe('the same clientReportId', () => {
      it('a retry answers 201 with the stored report, unchanged, and stores nothing new', async () => {
        const driverId = await seedDriver(h.models);
        const { orderId } = await heldOrder(driverId);
        const clientReportId = randomUUID();

        const first = await report(driverId, orderId, { clientReportId, note: 'Ring twice' });
        // A retry carrying other values is still the same report.
        const retry = await report(driverId, orderId, {
          clientReportId,
          reason: 'WRONG_ADDRESS',
          note: 'Changed',
        });

        expect(first.status).toBe(201);
        expect((first.body['data'] as Json)['clientReportId']).toBe(clientReportId);
        expect(retry.status).toBe(201);
        expect(retry.body['data']).toEqual(first.body['data']);
        expect(await h.models.report.countDocuments({})).toBe(1);
      });

      it('a retry after the order was delivered still answers the stored report', async () => {
        const driverId = await seedDriver(h.models);
        const { orderId } = await heldOrder(driverId, OrderStatus.OUT_FOR_DELIVERY);
        const clientReportId = randomUUID();
        const first = await report(driverId, orderId, { clientReportId });
        await h.models.order.collection.updateOne(
          { _id: orderId },
          { $set: { status: OrderStatus.DELIVERED } },
        );

        const retry = await report(driverId, orderId, { clientReportId });

        expect(retry.status).toBe(201);
        expect(retry.body['data']).toEqual(first.body['data']);
      });

      it('two copies racing: one row, both answer it', async () => {
        const driverId = await seedDriver(h.models);
        const { orderId } = await heldOrder(driverId);
        const clientReportId = randomUUID();

        const replies = await Promise.all(
          Array.from({ length: 4 }, async () => {
            const reply = await report(driverId, orderId, { clientReportId });
            return reply;
          }),
        );

        expect(replies.map(r => r.status)).toEqual([201, 201, 201, 201]);
        const ids = new Set(replies.map(idOf));
        expect(ids.size).toBe(1);
        expect(await h.models.report.countDocuments({ orderId })).toBe(1);
      });

      it('the loser of the race into the unique index answers the winner', async () => {
        const driverId = await seedDriver(h.models);
        const { orderId } = await heldOrder(driverId);
        const clientReportId = randomUUID();
        // Both copies pass the "already stored?" read before either writes.
        const findOne = h.models.report.findOne.bind(h.models.report) as (
          ...args: unknown[]
        ) => unknown;
        let misses = 2;
        jest.spyOn(h.models.report, 'findOne').mockImplementation(((...args: unknown[]) => {
          if (misses > 0) {
            misses -= 1;
            // `await` of a non-promise resolves to it: "not stored yet".
            return { lean: () => null };
          }
          return findOne(...args);
        }) as never);

        const [a, b] = await Promise.all([
          report(driverId, orderId, { clientReportId }),
          report(driverId, orderId, { clientReportId }),
        ]);

        expect([a.status, b.status]).toEqual([201, 201]);
        expect(idOf(a)).toBe(idOf(b));
        expect(await h.models.report.countDocuments({ orderId })).toBe(1);
      });

      it("another driver's same id is his own report", async () => {
        const driverId = await seedDriver(h.models);
        const other = await seedDriver(h.models);
        const { orderId } = await heldOrder(driverId);
        const { orderId: otherOrder } = await heldOrder(other);
        const clientReportId = randomUUID();

        const mine = await report(driverId, orderId, { clientReportId });
        const theirs = await report(other, otherOrder, { clientReportId });

        expect(theirs.status).toBe(201);
        expect(idOf(theirs)).not.toBe(idOf(mine));
      });

      it('on another order of his is refused with DRIVER_REPORT_ID_REUSED, storing nothing', async () => {
        const driverId = await seedDriver(h.models);
        const { orderId } = await heldOrder(driverId);
        const { orderId: secondOrder } = await heldOrder(driverId, OrderStatus.OUT_FOR_DELIVERY);
        const clientReportId = randomUUID();
        await report(driverId, orderId, { clientReportId });

        const res = await report(driverId, secondOrder, { clientReportId });

        expect(res.status).toBe(409);
        expect(res.body['code']).toBe('DRIVER_REPORT_ID_REUSED');
        expect(await h.models.report.countDocuments({ orderId: secondOrder })).toBe(0);
      });

      it('FAILURE rows and older rows with no id never collide in the index', async () => {
        const driverId = await seedDriver(h.models);
        const { orderId } = await heldOrder(driverId);
        const row = {
          orderId,
          driverId,
          establishmentId: new Types.ObjectId(),
          kind: 'FAILURE',
          reason: 'CUSTOMER_UNREACHABLE',
          orderStatusAtReport: OrderStatus.OUT_FOR_DELIVERY,
          reviewStatus: 'OPEN',
          createdAt: new Date(),
        };

        await h.models.report.collection.insertMany([{ ...row }, { ...row }]);

        expect(await h.models.report.countDocuments({ orderId })).toBe(2);
      });
    });
  });

  // ─── POST /drivers/orders/:id/fail ────────────────────────────────────────

  describe('POST /drivers/orders/:id/fail', () => {
    const fail = async (
      driverId: Types.ObjectId,
      orderId: Types.ObjectId,
      body: Json = {},
    ): Promise<Reply> => {
      const reply = await h.call(
        'POST',
        `/drivers/orders/${orderId.toString()}/fail`,
        asDriver(driverId),
        { reason: 'CUSTOMER_UNREACHABLE', recovery: 'RECOVERABLE_PENDING', ...body },
      );
      return reply;
    };

    it('writes a FAILURE row with the position and distances', async () => {
      const driverId = await seedDriver(h.models);
      const { orderId, storeId } = await heldOrder(driverId, OrderStatus.OUT_FOR_DELIVERY);

      const res = await fail(driverId, orderId, {
        notes: 'No answer after three calls',
        ...SOUTH_OF_PIN,
        accuracyMeters: 8,
      });

      expect(res.status).toBe(201);
      expect(await statusOf(orderId)).toBe(OrderStatus.CANCELLED);
      const rows = await h.models.report.collection.find({ orderId }).toArray();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toEqual(
        expect.objectContaining({
          driverId,
          establishmentId: storeId,
          kind: 'FAILURE',
          reason: 'CUSTOMER_UNREACHABLE',
          note: 'No answer after three calls',
          position: { type: 'Point', coordinates: [SOUTH_OF_PIN.lng, SOUTH_OF_PIN.lat] },
          accuracyMeters: 8,
          distanceToCustomerMeters: TO_PIN_M,
          distanceToStoreMeters: TO_STORE_M,
          orderStatusAtReport: OrderStatus.OUT_FOR_DELIVERY,
          reviewStatus: 'OPEN',
        }),
      );
    });

    it('from an app that sends no position, still writes the row, with no position', async () => {
      const driverId = await seedDriver(h.models);
      const { orderId } = await heldOrder(driverId, OrderStatus.OUT_FOR_DELIVERY);

      const res = await fail(driverId, orderId, { reason: 'CUSTOMER_REFUSED' });

      expect(res.status).toBe(201);
      const row = await h.models.report.collection.findOne({ orderId });
      expect(row).toEqual(
        expect.objectContaining({
          kind: 'FAILURE',
          reason: 'CUSTOMER_REFUSED',
          position: null,
          distanceToCustomerMeters: null,
          distanceToStoreMeters: null,
        }),
      );
    });

    it('refuses half a position with 400, failing nothing', async () => {
      const driverId = await seedDriver(h.models);
      const { orderId } = await heldOrder(driverId, OrderStatus.OUT_FOR_DELIVERY);

      const res = await fail(driverId, orderId, { lat: SOUTH_OF_PIN.lat });

      expect(res.status).toBe(400);
      expect(await statusOf(orderId)).toBe(OrderStatus.OUT_FOR_DELIVERY);
      expect(await h.models.report.countDocuments({})).toBe(0);
    });

    it('a failure refused before pickup writes no row', async () => {
      const driverId = await seedDriver(h.models);
      const { orderId } = await heldOrder(driverId, OrderStatus.DRIVER_ASSIGNED);

      const res = await fail(driverId, orderId, SOUTH_OF_PIN);

      expect(res.status).toBe(404);
      expect(await h.models.report.countDocuments({})).toBe(0);
    });

    it('a failure refused for its recovery writes no row', async () => {
      const driverId = await seedDriver(h.models);
      const { orderId } = await heldOrder(driverId, OrderStatus.OUT_FOR_DELIVERY);

      const res = await fail(driverId, orderId, { reason: 'MERCHANT_FAULT', ...SOUTH_OF_PIN });

      expect(res.status).toBe(400);
      expect(await statusOf(orderId)).toBe(OrderStatus.OUT_FOR_DELIVERY);
      expect(await h.models.report.countDocuments({})).toBe(0);
    });

    it('one transaction: a row that cannot be written leaves the order out for delivery', async () => {
      const driverId = await seedDriver(h.models);
      const { orderId } = await heldOrder(driverId, OrderStatus.OUT_FOR_DELIVERY);
      jest
        .spyOn(h.models.report, 'create')
        .mockRejectedValueOnce(new Error('simulated write failure') as never);

      const res = await fail(driverId, orderId, SOUTH_OF_PIN);

      expect(res.status).toBe(500);
      expect(await statusOf(orderId)).toBe(OrderStatus.OUT_FOR_DELIVERY);
      const order = await h.models.order.collection.findOne({ _id: orderId });
      expect(order).not.toHaveProperty('deliveryFailure');
      expect(await h.models.report.countDocuments({})).toBe(0);
    });

    it('one transaction: a failure after the row is written takes the row back too', async () => {
      const driverId = await seedDriver(h.models);
      const { orderId } = await heldOrder(driverId, OrderStatus.OUT_FOR_DELIVERY);
      const create = h.models.report.create.bind(h.models.report) as (
        ...args: unknown[]
      ) => Promise<unknown>;
      jest.spyOn(h.models.report, 'create').mockImplementationOnce((async (...args: unknown[]) => {
        await create(...args);
        throw new Error('simulated failure after the row');
      }) as never);

      const res = await fail(driverId, orderId, SOUTH_OF_PIN);

      expect(res.status).toBe(500);
      expect(await statusOf(orderId)).toBe(OrderStatus.OUT_FOR_DELIVERY);
      expect(await h.models.report.countDocuments({})).toBe(0);
    });

    it('a blank note is stored as no note', async () => {
      const driverId = await seedDriver(h.models);
      const { orderId } = await heldOrder(driverId, OrderStatus.OUT_FOR_DELIVERY);

      const res = await fail(driverId, orderId, { notes: '   ' });

      expect(res.status).toBe(201);
      const row = await h.models.report.collection.findOne({ orderId });
      expect(row?.['note']).toBeNull();
    });
  });

  // ─── POST /drivers/location (trail) ───────────────────────────────────────

  describe('POST /drivers/location - the order trail', () => {
    const heartbeat = async (driverId: Types.ObjectId, at = SOUTH_OF_PIN): Promise<Reply> => {
      const reply = await h.call('POST', '/drivers/location', asDriver(driverId), at);
      return reply;
    };

    it.each([OrderStatus.DRIVER_ASSIGNED, OrderStatus.OUT_FOR_DELIVERY])(
      'appends a point to the order the driver holds (%s)',
      async status => {
        const driverId = await seedDriver(h.models);
        const { orderId } = await heldOrder(driverId, status);

        const res = await heartbeat(driverId);

        expect(res.status).toBe(204);
        const points = await h.models.trail.collection.find({}).toArray();
        expect(points).toHaveLength(1);
        expect(points[0]).toEqual(
          expect.objectContaining({
            orderId,
            driverId,
            position: { type: 'Point', coordinates: [SOUTH_OF_PIN.lng, SOUTH_OF_PIN.lat] },
          }),
        );
        expect(points[0]?.['at']).toBeInstanceOf(Date);
      },
    );

    it('appends nothing for an idle driver', async () => {
      const driverId = await seedDriver(h.models);

      const res = await heartbeat(driverId);

      expect(res.status).toBe(204);
      expect(await h.models.trail.countDocuments({})).toBe(0);
    });

    it('appends nothing once the order is delivered', async () => {
      const driverId = await seedDriver(h.models);
      await heldOrder(driverId, OrderStatus.DELIVERED);

      await heartbeat(driverId);

      expect(await h.models.trail.countDocuments({})).toBe(0);
    });

    it('skips a point under 20 s after the last one', async () => {
      const driverId = await seedDriver(h.models);
      await heldOrder(driverId);

      await heartbeat(driverId);
      await heartbeat(driverId, CUSTOMER_PIN);

      expect(await h.models.trail.countDocuments({})).toBe(1);
    });

    it('appends again once the last point is 20 s old', async () => {
      const driverId = await seedDriver(h.models);
      const { orderId } = await heldOrder(driverId);
      await h.models.trail.collection.insertOne({
        orderId,
        driverId,
        position: { type: 'Point', coordinates: [STORE.lng, STORE.lat] },
        at: new Date(Date.now() - 20_000),
      });

      await heartbeat(driverId);

      expect(await h.models.trail.countDocuments({ orderId })).toBe(2);
    });

    it("measures from the order's latest point, not its first", async () => {
      const driverId = await seedDriver(h.models);
      const { orderId } = await heldOrder(driverId);
      await h.models.trail.collection.insertMany([
        {
          orderId,
          driverId,
          position: { type: 'Point', coordinates: [STORE.lng, STORE.lat] },
          at: new Date(Date.now() - 5_000),
        },
        {
          orderId,
          driverId,
          position: { type: 'Point', coordinates: [STORE.lng, STORE.lat] },
          at: new Date(Date.now() - 60_000),
        },
      ]);

      await heartbeat(driverId);

      expect(await h.models.trail.countDocuments({ orderId })).toBe(2);
    });

    it("the previous driver's fresh point does not hold the new driver's trail back", async () => {
      const driverId = await seedDriver(h.models);
      const { orderId } = await heldOrder(driverId);
      await h.models.trail.collection.insertOne({
        orderId,
        driverId: new Types.ObjectId(),
        position: { type: 'Point', coordinates: [STORE.lng, STORE.lat] },
        at: new Date(),
      });

      await heartbeat(driverId);

      expect(await h.models.trail.countDocuments({ orderId, driverId })).toBe(1);
    });

    it("another order's fresh point does not hold this order's trail back", async () => {
      const driverId = await seedDriver(h.models);
      const { orderId } = await heldOrder(driverId);
      await h.models.trail.collection.insertOne({
        orderId: new Types.ObjectId(),
        driverId,
        position: { type: 'Point', coordinates: [STORE.lng, STORE.lat] },
        at: new Date(),
      });

      await heartbeat(driverId);

      expect(await h.models.trail.countDocuments({ orderId })).toBe(1);
    });

    // The heartbeat stamps its own clock; the 20 s edge is pinned on the service.
    it.each<[string, number, number]>([
      ['skips a point 1 ms short of 20 s', 19_999, 1],
      ['takes a point exactly 20 s after the last', 20_000, 2],
    ])('%s', async (_label, gapMs, points) => {
      const driverId = await seedDriver(h.models);
      const { orderId } = await heldOrder(driverId);
      const last = new Date('2026-11-11T10:00:00.000Z');
      await h.models.trail.collection.insertOne({
        orderId,
        driverId,
        position: { type: 'Point', coordinates: [STORE.lng, STORE.lat] },
        at: last,
      });

      await h.trail.recordHeartbeat(
        driverId.toString(),
        SOUTH_OF_PIN,
        new Date(last.getTime() + gapMs),
      );

      expect(await h.models.trail.countDocuments({ orderId })).toBe(points);
    });

    it('a trail that cannot be written leaves the heartbeat 204 and the position saved', async () => {
      const driverId = await seedDriver(h.models);
      await heldOrder(driverId);
      jest
        .spyOn(h.models.trail, 'create')
        .mockRejectedValueOnce(new Error('simulated write failure') as never);

      const res = await heartbeat(driverId);

      expect(res.status).toBe(204);
      const profile = await h.models.profile.collection.findOne({ userId: driverId });
      expect(profile?.['lastKnownLocation']).toEqual({
        type: 'Point',
        coordinates: [SOUTH_OF_PIN.lng, SOUTH_OF_PIN.lat],
      });
      expect(await h.models.trail.countDocuments({})).toBe(0);
    });

    it('a driver with no profile is still refused, and nothing is appended', async () => {
      const driverId = await seedUser(h.models, UserRole.DRIVER);
      await heldOrder(driverId);

      const res = await heartbeat(driverId);

      expect(res.status).toBe(404);
      expect(await h.models.trail.countDocuments({})).toBe(0);
    });
  });

  // ─── /admin/driver-reports ────────────────────────────────────────────────

  describe('/admin/driver-reports', () => {
    /** A driver and a customer with names, an order out for delivery, one report. */
    const scenario = async () => {
      const driverId = await seedDriver(h.models, {
        firstName: 'Mehdi',
        lastName: 'Trabelsi',
        phoneNumber: '+21622123456',
      });
      const customerId = await seedUser(h.models, UserRole.CONSUMER, {
        firstName: 'Amel',
        lastName: 'Ben Salah',
        phoneNumber: '+21698765432',
      });
      const { orderId, storeId } = await heldOrder(driverId, OrderStatus.OUT_FOR_DELIVERY, {
        customerId,
      });
      const res = await report(driverId, orderId, { reason: 'WRONG_ADDRESS' });
      const reportId = (res.body['data'] as Json)['id'] as string;
      return { driverId, customerId, orderId, storeId, reportId };
    };

    describe('GET /admin/driver-reports', () => {
      it('lists reports newest first with their order, driver and store resolved', async () => {
        const s = await scenario();
        await report(s.driverId, s.orderId, { reason: 'CUSTOMER_UNREACHABLE' });

        const res = await call('GET', '/admin/driver-reports', asAdmin());

        expect(res.status).toBe(200);
        const rows = res.body['data'] as Json[];
        expect(rows.map(r => r['reason'])).toEqual(['CUSTOMER_UNREACHABLE', 'WRONG_ADDRESS']);
        const order = await h.models.order.collection.findOne({ _id: s.orderId });
        expect(rows[1]).toEqual(
          expect.objectContaining({
            id: s.reportId,
            orderId: s.orderId.toString(),
            orderNumber: order?.['orderNumber'],
            driverName: 'Mehdi Trabelsi',
            storeName: 'Boulangerie du Lac',
            kind: 'REPORT',
            reason: 'WRONG_ADDRESS',
            distanceToCustomerMeters: TO_PIN_M,
            orderStatusAtReport: OrderStatus.OUT_FOR_DELIVERY,
            reviewStatus: 'OPEN',
          }),
        );
        expect(res.body['meta']).toEqual(
          expect.objectContaining({ page: 1, limit: 20, total: 2, totalPages: 1 }),
        );
      });

      it('reads each related collection once for the whole page', async () => {
        const s = await scenario();
        await report(s.driverId, s.orderId);
        const orderFind = jest.spyOn(h.models.order, 'find');
        const userFind = jest.spyOn(h.models.user, 'find');
        const storeFind = jest.spyOn(h.models.establishment, 'find');

        await call('GET', '/admin/driver-reports', asAdmin());

        expect(orderFind).toHaveBeenCalledTimes(1);
        expect(userFind).toHaveBeenCalledTimes(1);
        expect(storeFind).toHaveBeenCalledTimes(1);
        expect(orderFind).toHaveBeenCalledWith({ _id: { $in: [s.orderId] } });
        expect(userFind).toHaveBeenCalledWith({ _id: { $in: [s.driverId] } });
        expect(storeFind).toHaveBeenCalledWith({ _id: { $in: [s.storeId] } });
      });

      it('filters by review status and kind, and pages', async () => {
        const s = await scenario();
        await report(s.driverId, s.orderId);
        await call('PATCH', `/admin/driver-reports/${s.reportId}`, asAdmin(), {
          reviewStatus: 'REVIEWED',
        });

        const open = await call('GET', '/admin/driver-reports?reviewStatus=OPEN', asAdmin());
        const reviewed = await call(
          'GET',
          '/admin/driver-reports?reviewStatus=REVIEWED&kind=REPORT',
          asAdmin(),
        );
        const failures = await call('GET', '/admin/driver-reports?kind=FAILURE', asAdmin());
        const page2 = await call('GET', '/admin/driver-reports?page=2&limit=1', asAdmin());

        expect((open.body['data'] as Json[]).map(r => r['reviewStatus'])).toEqual(['OPEN']);
        expect((reviewed.body['data'] as Json[]).map(r => r['id'])).toEqual([s.reportId]);
        expect(failures.body['data']).toEqual([]);
        expect((page2.body['data'] as Json[]).map(r => r['id'])).toEqual([s.reportId]);
        expect(page2.body['meta']).toEqual(
          expect.objectContaining({ page: 2, limit: 1, total: 2, hasPrev: true, hasNext: false }),
        );
      });

      it('orders reports filed in the same instant by id, newest first', async () => {
        const s = await scenario();
        const second = idOf(await report(s.driverId, s.orderId));
        const third = idOf(await report(s.driverId, s.orderId));
        await h.models.report.collection.updateMany(
          {},
          { $set: { createdAt: new Date('2026-11-11T10:00:00.000Z') } },
        );

        const res = await call('GET', '/admin/driver-reports', asAdmin());

        expect(idsOf(res)).toEqual([third, second, s.reportId]);
      });

      it('skips whole pages: page 2 at 2 a page is the third report', async () => {
        const s = await scenario();
        await report(s.driverId, s.orderId);
        await report(s.driverId, s.orderId);

        const res = await call('GET', '/admin/driver-reports?page=2&limit=2', asAdmin());

        expect(idsOf(res)).toEqual([s.reportId]);
        expect(res.body['meta']).toEqual(expect.objectContaining({ total: 3, totalPages: 2 }));
      });

      it.each<[string, Record<string, unknown>, string | null]>([
        ['a first name alone', { $unset: { lastName: '' } }, 'Mehdi'],
        ['a last name alone', { $unset: { firstName: '' } }, 'Trabelsi'],
        ['no name at all', { $set: { firstName: '', lastName: '' } }, null],
      ])('names a driver with %s', async (_label, update, name) => {
        const s = await scenario();
        await h.models.user.collection.updateOne({ _id: s.driverId }, update);

        const res = await call('GET', '/admin/driver-reports', asAdmin());

        expect((res.body['data'] as Json[])[0]?.['driverName']).toBe(name);
      });

      it('a driver account that is no longer found has no name, and the row still lists', async () => {
        const s = await scenario();
        await h.models.user.collection.deleteOne({ _id: s.driverId });

        const res = await call('GET', '/admin/driver-reports', asAdmin());

        expect(res.status).toBe(200);
        expect((res.body['data'] as Json[])[0]?.['driverName']).toBeNull();
      });

      it('an empty page reads no order, driver or store', async () => {
        const orderFind = jest.spyOn(h.models.order, 'find');
        const userFind = jest.spyOn(h.models.user, 'find');
        const storeFind = jest.spyOn(h.models.establishment, 'find');

        await call('GET', '/admin/driver-reports', asAdmin());

        expect(orderFind).not.toHaveBeenCalled();
        expect(userFind).not.toHaveBeenCalled();
        expect(storeFind).not.toHaveBeenCalled();
      });

      it.each<[string, string]>([
        ['an unknown review status', '?reviewStatus=DONE'],
        ['an unknown kind', '?kind=NOTE'],
        ['a page below 1', '?page=0'],
        ['a limit above 100', '?limit=101'],
      ])('refuses %s with 400', async (_label, query) => {
        const res = await h.call('GET', `/admin/driver-reports${query}`, asAdmin());

        expect(res.status).toBe(400);
      });

      it('an empty list is an empty page', async () => {
        const res = await call('GET', '/admin/driver-reports', asAdmin());

        expect(res.status).toBe(200);
        expect(res.body['data']).toEqual([]);
        expect(res.body['meta']).toEqual(expect.objectContaining({ total: 0 }));
      });
    });

    describe('GET /admin/driver-reports/:id', () => {
      it('answers the report with everything the map and the call need', async () => {
        const s = await scenario();
        const second = await report(s.driverId, s.orderId, { reason: 'ITEMS_MISSING' });
        const secondId = (second.body['data'] as Json)['id'];
        const t0 = Date.now() - 120_000;
        await h.models.trail.collection.insertMany([
          {
            orderId: s.orderId,
            driverId: s.driverId,
            position: { type: 'Point', coordinates: [10.185, 36.805] },
            at: new Date(t0 + 60_000),
          },
          {
            orderId: s.orderId,
            driverId: s.driverId,
            position: { type: 'Point', coordinates: [STORE.lng, STORE.lat] },
            at: new Date(t0),
          },
          // Another order's trail is not this order's.
          {
            orderId: new Types.ObjectId(),
            driverId: s.driverId,
            position: { type: 'Point', coordinates: [0, 0] },
            at: new Date(t0),
          },
          // The driver before a reassignment: his route is not this report's.
          {
            orderId: s.orderId,
            driverId: new Types.ObjectId(),
            position: { type: 'Point', coordinates: [1, 1] },
            at: new Date(t0 + 30_000),
          },
        ]);

        const res = await call('GET', `/admin/driver-reports/${s.reportId}`, asAdmin());

        expect(res.status).toBe(200);
        const data = res.body['data'] as Json;
        expect(data['report']).toEqual(
          expect.objectContaining({ id: s.reportId, reason: 'WRONG_ADDRESS' }),
        );
        expect(data['order']).toEqual(
          expect.objectContaining({
            id: s.orderId.toString(),
            status: OrderStatus.OUT_FOR_DELIVERY,
            deliveryFailure: null,
            driverInstruction: null,
          }),
        );
        expect(data['driver']).toEqual({
          id: s.driverId.toString(),
          name: 'Mehdi Trabelsi',
          phone: '+21622123456',
        });
        expect(data['customer']).toEqual({
          id: s.customerId.toString(),
          firstName: 'Amel',
          phone: '+21698765432',
        });
        expect(data['store']).toEqual({
          id: s.storeId.toString(),
          name: 'Boulangerie du Lac',
          address: { street: '12 Rue du Lac', city: 'Tunis', postalCode: '1053', country: 'TN' },
          position: STORE,
        });
        expect(data['customerPin']).toEqual(CUSTOMER_PIN);
        expect(data['trail']).toEqual([
          { lat: STORE.lat, lng: STORE.lng, at: new Date(t0).toISOString() },
          { lat: 36.805, lng: 10.185, at: new Date(t0 + 60_000).toISOString() },
        ]);
        expect(data['trailTruncated']).toBe(false);
        expect(data['trailExpired']).toBe(false);
        expect((data['otherReports'] as Json[]).map(r => r['id'])).toEqual([secondId]);
      });

      describe('the trail', () => {
        /** `count` points one second apart, the last one a minute ago. */
        const seedTrail = async (
          orderId: Types.ObjectId,
          driverId: Types.ObjectId,
          count: number,
        ): Promise<number> => {
          const last = Date.now() - 60_000;
          await h.models.trail.collection.insertMany(
            Array.from({ length: count }, (_, i) => ({
              orderId,
              driverId,
              position: { type: 'Point', coordinates: [STORE.lng, STORE.lat] },
              at: new Date(last - (count - 1 - i) * 1000),
            })),
          );
          return last;
        };

        const detail = async (reportId: string): Promise<Json> => {
          const res = await call('GET', `/admin/driver-reports/${reportId}`, asAdmin());
          expect(res.status).toBe(200);
          return res.body['data'] as Json;
        };

        it('more than the limit: the latest points, oldest first, marked truncated', async () => {
          const s = await scenario();
          const last = await seedTrail(s.orderId, s.driverId, DRIVER_TRAIL_READ_LIMIT + 1);

          const data = await detail(s.reportId);

          const trail = data['trail'] as Json[];
          expect(trail).toHaveLength(DRIVER_TRAIL_READ_LIMIT);
          // The oldest point is the one left out; the newest is kept, last.
          expect(trail[0]?.['at']).toBe(
            new Date(last - (DRIVER_TRAIL_READ_LIMIT - 1) * 1000).toISOString(),
          );
          expect(trail[trail.length - 1]?.['at']).toBe(new Date(last).toISOString());
          expect(data['trailTruncated']).toBe(true);
        });

        it('exactly the limit: every point, not truncated', async () => {
          const s = await scenario();
          await seedTrail(s.orderId, s.driverId, DRIVER_TRAIL_READ_LIMIT);

          const data = await detail(s.reportId);

          expect(data['trail']).toHaveLength(DRIVER_TRAIL_READ_LIMIT);
          expect(data['trailTruncated']).toBe(false);
        });

        it.each<[string, number, boolean]>([
          ['older than the trail retention: expired', 60, true],
          ['just inside the trail retention: not expired', -60, false],
        ])('a report %s', async (_label, pastRetentionSeconds, expired) => {
          const s = await scenario();
          await h.models.report.collection.updateOne(
            { _id: new Types.ObjectId(s.reportId) },
            {
              $set: {
                createdAt: new Date(
                  Date.now() - (DRIVER_TRAIL_RETENTION_SECONDS + pastRetentionSeconds) * 1000,
                ),
              },
            },
          );

          const data = await detail(s.reportId);

          expect(data['trailExpired']).toBe(expired);
          expect(data['trail']).toEqual([]);
        });
      });

      it("shows a failed delivery's reason and note on the order", async () => {
        const driverId = await seedDriver(h.models);
        const { orderId } = await heldOrder(driverId, OrderStatus.OUT_FOR_DELIVERY);
        await h.call('POST', `/drivers/orders/${orderId.toString()}/fail`, asDriver(driverId), {
          reason: 'CUSTOMER_REFUSED',
          recovery: 'RECOVERABLE_PENDING',
          notes: 'Refused at the door',
        });
        const row = await h.models.report.collection.findOne({ orderId });

        const res = await call('GET', `/admin/driver-reports/${String(row?._id)}`, asAdmin());

        const data = res.body['data'] as Json;
        expect(data['report']).toEqual(
          expect.objectContaining({ kind: 'FAILURE', position: null, note: 'Refused at the door' }),
        );
        expect((data['order'] as Json)['deliveryFailure']).toEqual(
          expect.objectContaining({ reason: 'CUSTOMER_REFUSED', notes: 'Refused at the door' }),
        );
        expect((data['order'] as Json)['status']).toBe(OrderStatus.CANCELLED);
      });

      it('lists the other reports on the order newest first, the same instant by id', async () => {
        const s = await scenario();
        const later = idOf(await report(s.driverId, s.orderId));
        const tieA = idOf(await report(s.driverId, s.orderId));
        const tieB = idOf(await report(s.driverId, s.orderId));
        const filedAt = async (id: string, iso: string): Promise<void> => {
          await h.models.report.collection.updateOne(
            { _id: new Types.ObjectId(id) },
            { $set: { createdAt: new Date(iso) } },
          );
        };
        await filedAt(later, '2026-11-11T10:05:00.000Z');
        await filedAt(tieA, '2026-11-11T10:00:00.000Z');
        await filedAt(tieB, '2026-11-11T10:00:00.000Z');

        const res = await call('GET', `/admin/driver-reports/${s.reportId}`, asAdmin());

        const others = (res.body['data'] as Json)['otherReports'] as Json[];
        expect(others.map(r => r['id'])).toEqual([later, tieB, tieA]);
      });

      it('reads the driver and the customer in one query', async () => {
        const s = await scenario();
        const userFind = jest.spyOn(h.models.user, 'find');

        await call('GET', `/admin/driver-reports/${s.reportId}`, asAdmin());

        expect(userFind).toHaveBeenCalledTimes(1);
        expect(userFind).toHaveBeenCalledWith({ _id: { $in: [s.driverId, s.customerId] } });
      });

      it('a customer whose first name is blank is shown with none', async () => {
        const s = await scenario();
        await h.models.user.collection.updateOne(
          { _id: s.customerId },
          { $set: { firstName: '   ' } },
        );

        const res = await call('GET', `/admin/driver-reports/${s.reportId}`, asAdmin());

        expect(((res.body['data'] as Json)['customer'] as Json)['firstName']).toBeNull();
      });

      it('an unknown report is 404 DRIVER_REPORT_NOT_FOUND', async () => {
        const res = await h.call(
          'GET',
          `/admin/driver-reports/${new Types.ObjectId().toString()}`,
          asAdmin(),
        );

        expect(res.status).toBe(404);
        expect(res.body['code']).toBe('DRIVER_REPORT_NOT_FOUND');
      });

      it('a malformed id is 400 INVALID_ID', async () => {
        const res = await h.call('GET', '/admin/driver-reports/not-an-id', asAdmin());

        expect(res.status).toBe(400);
        expect(res.body['code']).toBe('INVALID_ID');
      });
    });

    describe('PATCH /admin/driver-reports/:id', () => {
      it('marks the report reviewed, by whom and when, with the note', async () => {
        const s = await scenario();

        const res = await call('PATCH', `/admin/driver-reports/${s.reportId}`, asAdmin(), {
          reviewStatus: 'REVIEWED',
          adminNote: 'Called the customer, address fixed',
        });

        expect(res.status).toBe(200);
        expect(res.body['data']).toEqual(
          expect.objectContaining({
            id: s.reportId,
            reviewStatus: 'REVIEWED',
            reviewedBy: adminId.toString(),
            adminNote: 'Called the customer, address fixed',
          }),
        );
        const stored = await h.models.report.collection.findOne({
          _id: new Types.ObjectId(s.reportId),
        });
        expect(stored?.['reviewStatus']).toBe('REVIEWED');
        expect(stored?.['reviewedAt']).toBeInstanceOf(Date);
        expect(await statusOf(s.orderId)).toBe(OrderStatus.OUT_FOR_DELIVERY);
      });

      it('a second review by another admin keeps the first reviewer, time and note', async () => {
        const s = await scenario();
        const first = await call('PATCH', `/admin/driver-reports/${s.reportId}`, asAdmin(), {
          reviewStatus: 'REVIEWED',
          adminNote: 'Called the customer',
        });
        const otherAdmin = await seedUser(h.models, UserRole.ADMIN);

        const second = await call(
          'PATCH',
          `/admin/driver-reports/${s.reportId}`,
          h.as(otherAdmin, UserRole.ADMIN),
          { reviewStatus: 'REVIEWED', adminNote: 'Driver was wrong' },
        );

        expect(second.status).toBe(200);
        expect(second.body['data']).toEqual(first.body['data']);
        const stored = await h.models.report.collection.findOne({
          _id: new Types.ObjectId(s.reportId),
        });
        expect(stored?.['reviewedBy']).toEqual(adminId);
        expect(stored?.['adminNote']).toBe('Called the customer');
      });

      it('two admins in parallel: one review wins, both answer it', async () => {
        const s = await scenario();
        const admins = await Promise.all([
          seedUser(h.models, UserRole.ADMIN),
          seedUser(h.models, UserRole.ADMIN),
        ]);

        const replies = await Promise.all(
          admins.map(async (id, i) => {
            const reply = await call(
              'PATCH',
              `/admin/driver-reports/${s.reportId}`,
              h.as(id, UserRole.ADMIN),
              { reviewStatus: 'REVIEWED', adminNote: `note ${i}` },
            );
            return reply;
          }),
        );

        expect(replies.map(r => r.status)).toEqual([200, 200]);
        expect(replies[0]?.body['data']).toEqual(replies[1]?.body['data']);
        const stored = await h.models.report.collection.findOne({
          _id: new Types.ObjectId(s.reportId),
        });
        const winner = admins.findIndex(id => id.equals(stored?.['reviewedBy'] as Types.ObjectId));
        expect(winner).toBeGreaterThanOrEqual(0);
        expect(stored?.['adminNote']).toBe(`note ${winner}`);
        expect((replies[0]?.body['data'] as Json)['adminNote']).toBe(`note ${winner}`);
      });

      it('a second review without a note keeps the first note', async () => {
        const s = await scenario();
        await call('PATCH', `/admin/driver-reports/${s.reportId}`, asAdmin(), {
          reviewStatus: 'REVIEWED',
          adminNote: 'Called the customer',
        });

        const res = await call('PATCH', `/admin/driver-reports/${s.reportId}`, asAdmin(), {
          reviewStatus: 'REVIEWED',
        });

        expect(res.status).toBe(200);
        expect((res.body['data'] as Json)['adminNote']).toBe('Called the customer');
      });

      it.each<[string, Json]>([
        ['back to OPEN', { reviewStatus: 'OPEN' }],
        ['no status', { adminNote: 'x' }],
        ['a note over 1000 characters', { reviewStatus: 'REVIEWED', adminNote: 'x'.repeat(1001) }],
      ])('refuses %s with 400', async (_label, body) => {
        const s = await scenario();

        const res = await h.call('PATCH', `/admin/driver-reports/${s.reportId}`, asAdmin(), body);

        expect(res.status).toBe(400);
        const stored = await h.models.report.collection.findOne({
          _id: new Types.ObjectId(s.reportId),
        });
        expect(stored?.['reviewStatus']).toBe('OPEN');
      });

      it('an unknown report is 404 DRIVER_REPORT_NOT_FOUND', async () => {
        const res = await h.call(
          'PATCH',
          `/admin/driver-reports/${new Types.ObjectId().toString()}`,
          asAdmin(),
          { reviewStatus: 'REVIEWED' },
        );

        expect(res.status).toBe(404);
        expect(res.body['code']).toBe('DRIVER_REPORT_NOT_FOUND');
      });
    });

    describe('who may use them', () => {
      it.each([UserRole.DRIVER, UserRole.MERCHANT, UserRole.CONSUMER, UserRole.MODERATOR])(
        'refuses a %s with 403 on every route',
        async role => {
          const s = await scenario();
          const user = h.as(new Types.ObjectId(), role);

          const list = await h.call('GET', '/admin/driver-reports', user);
          const detail = await h.call('GET', `/admin/driver-reports/${s.reportId}`, user);
          const patch = await h.call('PATCH', `/admin/driver-reports/${s.reportId}`, user, {
            reviewStatus: 'REVIEWED',
          });

          expect([list.status, detail.status, patch.status]).toEqual([403, 403, 403]);
          const stored = await h.models.report.collection.findOne({
            _id: new Types.ObjectId(s.reportId),
          });
          expect(stored?.['reviewStatus']).toBe('OPEN');
        },
      );
    });
  });
});
