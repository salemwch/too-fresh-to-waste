/**
 * Stock belongs to an establishment: whoever works on that point (its owner,
 * its location manager, an administrator) runs it, nobody else does. Over
 * HTTP against a real MongoDB (`test/helpers/location-manager-points.ts`: one
 * owner with Sousse and Monastir, another owner with Nabeul).
 *
 * What was wrong:
 * - Every inventory route was MERCHANT (and ADMIN) only, so the manager of a
 *   point could not run its stock at all.
 * - Nothing checked whose stock it was: any merchant listed, read, changed,
 *   reserved and sold any establishment's items, and `GET /inventory` or
 *   `/inventory/analytics/overview` with no `establishmentId` answered for
 *   the whole platform. `GET /inventory` and `GET /inventory/:id` were open
 *   to every signed-in role.
 * - Bulk update wrote item by item, so a list holding one foreign item was
 *   half applied before it failed.
 *
 * - Then (review of the location-manager scope): an item could be created
 *   for an offer of another point, or for an establishment that does not
 *   exist; `confirm-sale` had no DTO, so a negative or non-number quantity
 *   was written and an order of another point was accepted; bulk update
 *   checked first but wrote outside a transaction, so an item vanishing
 *   mid-batch left the list half applied, and an uppercase id that exists
 *   was answered 404.
 *
 * Now each route resolves the caller's establishments with
 * `resolveEstablishmentScope`; naming an establishment outside it is refused
 * (403), never replaced by the caller's own. A moderator is refused (least
 * privilege: stock is not moderation work).
 *
 * Real: InventoryController with RolesGuard, the app's validation pipe,
 * filter and envelope; InventoryService on the database. Stand-ins: the JWT
 * guard (`x-test-user`), the cron lock.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/inventory/__tests__/location-manager-inventory-scope
 */
import { UserRole } from '@foodwaste/shared';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import {
  asUser,
  createPointsFixture,
  headerAuthGuard,
  httpCall,
  scopeActors,
  seedPoints,
} from '../../../test/helpers/location-manager-points';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { OrderSchema } from '../../orders/schemas/order.schema';
import { InventoryController } from '../inventory.controller';
import { InventoryService } from '../inventory.service';
import { InventoryItemSchema } from '../schemas/inventory-item.schema';

const MONGO_URI = requireMongoTestUri();
const DAY_MS = 24 * 60 * 60 * 1000;

type Json = Record<string, unknown>;

describe('stock is run by whoever works on its point - HTTP, real MongoDB', () => {
  let connection: Connection;
  let inventoryModel: Model<never>;
  let app: INestApplication;
  let base: string;

  const f = createPointsFixture();
  const actors = scopeActors(f);

  const items = {
    sousse: new Types.ObjectId(),
    monastir: new Types.ObjectId(),
    nabeul: new Types.ObjectId(),
  };
  const ALL = Object.values(items);
  /** An offer and an order of each of the owner's two points (never written). */
  const offers = { sousse: new Types.ObjectId(), monastir: new Types.ObjectId() };
  const orders = { sousse: new Types.ObjectId(), monastir: new Types.ObjectId() };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `location_manager_inventory_scope_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    inventoryModel = connection.model(
      'InventoryItem',
      InventoryItemSchema,
    ) as unknown as Model<never>;
    const establishmentModel = connection.model('Establishment', EstablishmentSchema);
    const offerModel = connection.model('Offer', OfferSchema);
    const orderModel = connection.model('Order', OrderSchema);
    await seedPoints(connection, f);
    await connection.collection('offers').insertMany([
      { _id: offers.sousse, establishmentId: f.sousse, name: 'Panier Sousse' },
      { _id: offers.monastir, establishmentId: f.monastir, name: 'Panier Monastir' },
    ]);
    // The order schema's indexes are built before the insert, not raced by it,
    // so each fixture order carries its own value of every non-partial unique
    // key (`orderNumber`, `pickupDetails.qrCode`).
    await orderModel.init();
    await connection.collection('orders').insertMany([
      {
        _id: orders.sousse,
        orderNumber: 'ORD-LM-SOUSSE',
        pickupDetails: { qrCode: 'QR-LM-SOUSSE' },
        establishmentId: f.sousse,
        status: 'confirmed',
      },
      {
        _id: orders.monastir,
        orderNumber: 'ORD-LM-MONASTIR',
        pickupDetails: { qrCode: 'QR-LM-MONASTIR' },
        establishmentId: f.monastir,
        status: 'confirmed',
      },
    ]);

    const service = Object.create(InventoryService.prototype) as InventoryService;
    Object.assign(service, {
      inventoryModel,
      establishmentModel,
      offerModel,
      orderModel,
      cronLock: { runExclusive: jest.fn() },
      logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    });

    const moduleRef = await Test.createTestingModule({
      controllers: [InventoryController],
      providers: [{ provide: InventoryService, useValue: service }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(headerAuthGuard)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  const item = (_id: Types.ObjectId, establishmentId: Types.ObjectId) => ({
    _id,
    offerId: new Types.ObjectId(),
    establishmentId,
    name: `Pain ${_id.toString().slice(-4)}`,
    currentStock: 4,
    initialStock: 10,
    reservedStock: 2,
    availableStock: 2,
    lowStockThreshold: 5,
    status: 'available',
    expiryDate: new Date(Date.now() + DAY_MS),
    originalPrice: 10,
    discountedPrice: 4,
    isActive: true,
    stockHistory: [],
    alerts: [
      {
        type: 'LOW_STOCK',
        threshold: 5,
        currentLevel: 4,
        message: 'Low stock',
        createdAt: new Date(),
        acknowledged: false,
      },
    ],
    totalSold: 0,
    totalRevenue: 0,
    createdAt: new Date(),
  });

  beforeEach(async () => {
    await inventoryModel.collection.deleteMany({});
    await inventoryModel.collection.insertMany([
      item(items.sousse, f.sousse),
      item(items.monastir, f.monastir),
      item(items.nabeul, f.nabeul),
    ] as never[]);
  });

  const stock = async (id: Types.ObjectId): Promise<Json> => {
    const doc = (await inventoryModel.collection.findOne({ _id: id } as never)) as unknown as Json;
    return {
      currentStock: doc['currentStock'],
      reservedStock: doc['reservedStock'],
      totalSold: doc['totalSold'],
      history: (doc['stockHistory'] as unknown[]).length,
    };
  };

  const listed = (text: string): string[] =>
    ALL.filter(id => text.includes(id.toString()))
      .map(String)
      .sort();

  interface ActorRow {
    name: string;
    user: string;
    /** The items a list shows them, or null when they are refused (403). */
    sees: Types.ObjectId[] | null;
    /** Whether they work on Sousse. */
    onSousse: boolean;
  }

  const ROWS: ActorRow[] = [
    {
      name: 'the manager of Sousse',
      user: actors.ownPointManager,
      sees: [items.sousse],
      onSousse: true,
    },
    {
      name: 'the manager of Monastir (same owner)',
      user: actors.otherPointManager,
      sees: [items.monastir],
      onSousse: false,
    },
    { name: 'an unassigned manager', user: actors.unassignedManager, sees: null, onSousse: false },
    {
      name: 'the owner',
      user: actors.owner,
      sees: [items.sousse, items.monastir],
      onSousse: true,
    },
    { name: 'another merchant', user: actors.otherMerchant, sees: [], onSousse: false },
    { name: 'an admin', user: actors.admin, sees: ALL, onSousse: true },
  ];

  describe.each(ROWS)('as $name', row => {
    const expectedIds = (row.sees ?? []).map(String).sort();

    it.each([
      ['GET /inventory', '/inventory?limit=50'],
      ['GET /inventory/alerts/active', '/inventory/alerts/active'],
      ['GET /inventory/reports/low-stock', '/inventory/reports/low-stock'],
      ['GET /inventory/reports/expiring', '/inventory/reports/expiring?days=3'],
    ])('%s lists the items of their points only', async (_route, path) => {
      const res = await httpCall(base, 'GET', path, row.user);

      expect(res.status).toBe(row.sees === null ? 403 : 200);
      expect(listed(res.text)).toEqual(expectedIds);
    });

    it('GET /inventory/analytics/overview counts their points only', async () => {
      const res = await httpCall(base, 'GET', '/inventory/analytics/overview', row.user);

      expect(res.status).toBe(row.sees === null ? 403 : 200);
      if (row.sees !== null) {
        const data = res.body['data'] as Json;
        expect(data['totalItems'] ?? 0).toBe(row.sees.length);
      }
    });

    it('naming Sousse is answered for Sousse, or refused - never replaced', async () => {
      const res = await httpCall(base, 'GET', `/inventory?establishmentId=${f.sousse}`, row.user);

      expect(res.status).toBe(row.onSousse ? 200 : 403);
      expect(listed(res.text)).toEqual(row.onSousse ? [items.sousse.toString()] : []);
    });

    it.each([
      ['GET /inventory/alerts/active', '/inventory/alerts/active?'],
      ['GET /inventory/reports/low-stock', '/inventory/reports/low-stock?'],
      ['GET /inventory/reports/expiring', '/inventory/reports/expiring?days=3&'],
    ])('%s naming Sousse lists Sousse only, or is refused', async (_route, path) => {
      const res = await httpCall(base, 'GET', `${path}establishmentId=${f.sousse}`, row.user);

      expect(res.status).toBe(row.onSousse ? 200 : 403);
      expect(listed(res.text)).toEqual(row.onSousse ? [items.sousse.toString()] : []);
    });

    it('GET /inventory/analytics/overview naming Sousse counts Sousse only, or is refused', async () => {
      const res = await httpCall(
        base,
        'GET',
        `/inventory/analytics/overview?establishmentId=${f.sousse}`,
        row.user,
      );

      expect(res.status).toBe(row.onSousse ? 200 : 403);
      if (row.onSousse) {
        expect((res.body['data'] as Json)['totalItems']).toBe(1);
      }
    });

    it.each([
      ['GET /inventory/:id', `/inventory/${items.sousse}`],
      ['GET /inventory/:id/history', `/inventory/${items.sousse}/history`],
    ])('%s on a Sousse item', async (_route, path) => {
      const res = await httpCall(base, 'GET', path, row.user);

      expect(res.status).toBe(row.onSousse ? 200 : 403);
    });

    it.each([
      ['PATCH /inventory/:id/stock', 'PATCH', 'stock', { quantity: 3, reason: 'restocked' }],
      [
        'POST /inventory/:id/release',
        'POST',
        'release',
        { quantity: 1, reason: 'order_cancelled' },
      ],
      [
        'POST /inventory/:id/confirm-sale',
        'POST',
        'confirm-sale',
        { quantity: 1, orderId: orders.sousse.toString() },
      ],
      [
        'POST /inventory/:id/reserve',
        'POST',
        'reserve',
        { quantity: 1, orderId: new Types.ObjectId().toString() },
      ],
    ] as const)('%s on a Sousse item', async (_route, method, action, body) => {
      const before = await stock(items.sousse);
      const res = await httpCall(
        base,
        method,
        `/inventory/${items.sousse}/${action}`,
        row.user,
        body,
      );

      if (row.onSousse) {
        expect(res.status).toBeLessThan(300);
        expect(await stock(items.sousse)).not.toEqual(before);
      } else {
        expect(res.status).toBe(403);
        expect(await stock(items.sousse)).toEqual(before);
      }
    });

    it('POST /inventory creates an item at Sousse, or nothing', async () => {
      const res = await httpCall(base, 'POST', '/inventory', row.user, {
        offerId: offers.sousse.toString(),
        establishmentId: f.sousse.toString(),
        name: 'Croissants du matin',
        initialStock: 12,
        expiryDate: new Date(Date.now() + DAY_MS).toISOString(),
        originalPrice: 2,
        discountedPrice: 1,
      });

      const created = await inventoryModel.collection.countDocuments({
        name: 'Croissants du matin',
      } as never);
      expect({ status: res.status, created }).toEqual(
        row.onSousse ? { status: 201, created: 1 } : { status: 403, created: 0 },
      );
    });
  });

  it.each([
    ['GET /inventory', '/inventory'],
    ['GET /inventory/analytics/overview', '/inventory/analytics/overview'],
    ['GET /inventory/:id', `/inventory/${items.sousse}`],
  ])('a moderator is refused %s (403): stock is not moderation work', async (_route, path) => {
    const moderator = asUser(new Types.ObjectId(), UserRole.MODERATOR);
    const res = await httpCall(base, 'GET', path, moderator);

    expect(res.status).toBe(403);
    expect(res.body['data']).toBeUndefined();
  });

  describe('POST /inventory: the establishment exists and the offer is one of its own', () => {
    const create = (overrides: Json) => ({
      offerId: offers.sousse.toString(),
      establishmentId: f.sousse.toString(),
      name: 'Brioches',
      initialStock: 6,
      expiryDate: new Date(Date.now() + DAY_MS).toISOString(),
      originalPrice: 2,
      discountedPrice: 1,
      ...overrides,
    });
    const brioches = async (): Promise<number> => {
      const count = await inventoryModel.collection.countDocuments({ name: 'Brioches' } as never);
      return count;
    };

    it.each([
      [
        'an offer of Monastir for Sousse, by the owner',
        actors.owner,
        { offerId: offers.monastir.toString() },
        { status: 400, code: 'OFFER_NOT_YOURS' },
      ],
      [
        'an offer of Monastir for Sousse, by the manager of Sousse',
        actors.ownPointManager,
        { offerId: offers.monastir.toString() },
        { status: 400, code: 'OFFER_NOT_YOURS' },
      ],
      [
        'an offer of Monastir for Sousse, by an admin',
        actors.admin,
        { offerId: offers.monastir.toString() },
        { status: 400, code: 'OFFER_NOT_YOURS' },
      ],
      [
        'an offer that does not exist',
        actors.owner,
        { offerId: new Types.ObjectId().toString() },
        { status: 404, code: 'OFFER_NOT_FOUND' },
      ],
      [
        'an establishment that does not exist, by an admin',
        actors.admin,
        { establishmentId: new Types.ObjectId().toString() },
        { status: 404, code: 'ESTABLISHMENT_NOT_FOUND' },
      ],
    ])('%s: refused, nothing written', async (_case, user, overrides, expected) => {
      const res = await httpCall(base, 'POST', '/inventory', user, create(overrides));

      expect({ status: res.status, code: res.body['code'] }).toEqual(expected);
      expect(await brioches()).toBe(0);
    });

    it('an offer id written in uppercase is still the offer of Sousse', async () => {
      const res = await httpCall(
        base,
        'POST',
        '/inventory',
        actors.owner,
        create({ offerId: offers.sousse.toString().toUpperCase() }),
      );

      expect(res.status).toBe(201);
      expect(await brioches()).toBe(1);
      await inventoryModel.collection.deleteMany({ name: 'Brioches' } as never);
    });
  });

  describe('POST /inventory/:id/confirm-sale: a whole quantity, for an order of this point', () => {
    const confirm = async (user: string, body: unknown) => {
      const reply = await httpCall(
        base,
        'POST',
        `/inventory/${items.sousse}/confirm-sale`,
        user,
        body,
      );
      return reply;
    };

    it.each([
      ['a negative quantity', { quantity: -1, orderId: orders.sousse.toString() }],
      ['a zero quantity', { quantity: 0, orderId: orders.sousse.toString() }],
      ['a fractional quantity', { quantity: 1.5, orderId: orders.sousse.toString() }],
      ['a quantity that is not a number', { quantity: 'abc', orderId: orders.sousse.toString() }],
      ['no quantity', { orderId: orders.sousse.toString() }],
      ['an order id that is not an id', { quantity: 1, orderId: 'not-an-id' }],
      ['no order id', { quantity: 1 }],
    ])('%s: 400, nothing written', async (_case, body) => {
      const before = await stock(items.sousse);
      const res = await confirm(actors.owner, body);

      expect(res.status).toBe(400);
      expect(await stock(items.sousse)).toEqual(before);
    });

    it.each([
      [
        'an order of Monastir',
        orders.monastir,
        { status: 400, code: 'ORDER_NOT_YOURS' },
        actors.owner,
      ],
      [
        'an order of Monastir, by an admin',
        orders.monastir,
        { status: 400, code: 'ORDER_NOT_YOURS' },
        actors.admin,
      ],
      [
        'an order that does not exist',
        new Types.ObjectId(),
        { status: 404, code: 'ORDER_NOT_FOUND' },
        actors.ownPointManager,
      ],
    ])('%s: refused, nothing written', async (_case, orderId, expected, user) => {
      const before = await stock(items.sousse);
      const res = await confirm(user, { quantity: 1, orderId: orderId.toString() });

      expect({ status: res.status, code: res.body['code'] }).toEqual(expected);
      expect(await stock(items.sousse)).toEqual(before);
    });

    it('an order of Sousse sells from the reservation', async () => {
      const res = await confirm(actors.ownPointManager, {
        quantity: 2,
        orderId: orders.sousse.toString(),
      });

      expect(res.status).toBe(201);
      expect(await stock(items.sousse)).toEqual({
        currentStock: 2,
        reservedStock: 0,
        totalSold: 2,
        history: 1,
      });
    });
  });

  describe('POST /inventory/bulk-update', () => {
    const bulk = (ids: Types.ObjectId[]) => ({
      inventoryItemIds: ids.map(String),
      quantity: 5,
      reason: 'restocked',
    });

    it('the manager of Sousse restocks Sousse', async () => {
      const res = await httpCall(
        base,
        'POST',
        '/inventory/bulk-update',
        actors.ownPointManager,
        bulk([items.sousse]),
      );

      expect(res.status).toBeLessThan(300);
      expect((await stock(items.sousse))['currentStock']).toBe(9);
    });

    it.each([
      ['the manager of Sousse, with a Monastir item in the list', actors.ownPointManager],
      ['an unassigned manager', actors.unassignedManager],
      ['another merchant', actors.otherMerchant],
    ])('%s: refused, and no item of the list is written', async (_who, user) => {
      const before = { s: await stock(items.sousse), m: await stock(items.monastir) };
      const res = await httpCall(
        base,
        'POST',
        '/inventory/bulk-update',
        user,
        bulk([items.sousse, items.monastir]),
      );

      expect(res.status).toBe(403);
      expect({ s: await stock(items.sousse), m: await stock(items.monastir) }).toEqual(before);
    });

    it.each([
      ['the owner', actors.owner],
      ['an admin', actors.admin],
    ])('%s restocks both of the points', async (_who, user) => {
      const res = await httpCall(
        base,
        'POST',
        '/inventory/bulk-update',
        user,
        bulk([items.sousse, items.monastir]),
      );

      expect(res.status).toBeLessThan(300);
      expect((await stock(items.sousse))['currentStock']).toBe(9);
      expect((await stock(items.monastir))['currentStock']).toBe(9);
    });

    it('an unknown id in the list refuses it all (404), even for an admin: Sousse is not written', async () => {
      const before = await stock(items.sousse);
      const res = await httpCall(
        base,
        'POST',
        '/inventory/bulk-update',
        actors.admin,
        bulk([items.sousse, new Types.ObjectId()]),
      );

      expect(res.status).toBe(404);
      expect(await stock(items.sousse)).toEqual(before);
    });

    it('an existing item named by an uppercase id is found and restocked', async () => {
      const res = await httpCall(base, 'POST', '/inventory/bulk-update', actors.owner, {
        ...bulk([]),
        inventoryItemIds: [items.sousse.toString().toUpperCase(), items.monastir.toString()],
      });

      expect(res.status).toBeLessThan(300);
      expect((await stock(items.sousse))['currentStock']).toBe(9);
      expect((await stock(items.monastir))['currentStock']).toBe(9);
    });

    it('a list written down to zero answers each item as written and raises its out-of-stock alert', async () => {
      const res = await httpCall(base, 'POST', '/inventory/bulk-update', actors.owner, {
        inventoryItemIds: [items.monastir.toString(), items.sousse.toString()],
        quantity: -4,
        reason: 'damaged',
      });

      expect(res.status).toBeLessThan(300);
      const answered = (res.body['data'] as Json[]).map(row => [
        String(row['_id']),
        row['currentStock'],
      ]);
      expect(answered).toEqual([
        [items.monastir.toString(), 0],
        [items.sousse.toString(), 0],
      ]);
      const doc = (await inventoryModel.collection.findOne({
        _id: items.sousse,
      } as never)) as unknown as Json;
      expect((doc['alerts'] as Json[]).map(alert => alert['type'])).toEqual([
        'LOW_STOCK',
        'OUT_OF_STOCK',
      ]);
    });

    it('an item that vanishes after the check rolls the whole list back: Sousse is not written', async () => {
      const before = await stock(items.sousse);
      const original = inventoryModel.findByIdAndUpdate.bind(inventoryModel);
      let vanished = false;
      // The first write deletes Monastir (outside the request), as a
      // concurrent delete between the check and the second write would.
      const spy = jest.spyOn(inventoryModel, 'findByIdAndUpdate').mockImplementation((async (
        ...args: Parameters<typeof original>
      ) => {
        if (!vanished) {
          vanished = true;
          await inventoryModel.collection.deleteOne({ _id: items.monastir } as never);
        }
        const result = await original(...args);
        return result;
      }) as never);
      try {
        const res = await httpCall(
          base,
          'POST',
          '/inventory/bulk-update',
          actors.owner,
          bulk([items.sousse, items.monastir]),
        );

        expect(vanished).toBe(true);
        expect(res.status).toBe(404);
        expect(await stock(items.sousse)).toEqual(before);
      } finally {
        spy.mockRestore();
      }
    });
  });

  it('a consumer still reserves stock at any point (unchanged: not scoped to an establishment)', async () => {
    const consumer = asUser(new Types.ObjectId(), UserRole.CONSUMER);
    const res = await httpCall(base, 'POST', `/inventory/${items.nabeul}/reserve`, consumer, {
      quantity: 1,
      orderId: new Types.ObjectId().toString(),
    });

    expect(res.status).toBeLessThan(300);
    expect((await stock(items.nabeul))['reservedStock']).toBe(3);
  });
});
