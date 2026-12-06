/**
 * An order line keeps the offer's first image and estimated weight as they
 * were when the order was placed (`items.offerImage`, `items.estimatedWeight`),
 * against a real MongoDB replica set.
 *
 * Both used to be read live from the offer, so a new photo changed past order
 * cards. Orders placed before the copy have neither field and still read the
 * live offer (`.claude/work/merchant-offer-shortcuts.md`, PR B).
 *
 * The line also carries its environmental impact (`items.impact`), so the
 * merchant's sustainability figures stay what they were when the order was
 * placed whatever the offer becomes
 * (`.claude/work/historical-sustainability-integrity.md`).
 *
 * Both reach the client: the customer's and the merchant's order list and
 * detail send them over HTTP (the order card's image reads
 * `items[].offerImage` first, `getOfferImage` in @foodwaste/shared).
 *
 * Real: OrdersService.create (transaction, stock, order), OrdersController's
 * list and detail routes with RolesGuard, the response DTOs, the app's
 * validation pipe, filter and envelope, AnalyticsService's sustainability
 * aggregation. Stand-ins: the JWT guard (`x-test-user`), the rate limiters,
 * the payment services, the event bus, notifications, caches and logging.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/orders/__tests__/order-item-offer-copy
 */
import { UserRole } from '@foodwaste/shared';
import type { CanActivate, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { asUser, headerAuthGuard } from '../../../test/helpers/location-manager-points';
import { insertActiveShopOwner } from '../../../test/helpers/active-shop-owner';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { AnalyticsService } from '../../analytics/services/analytics.service';
import { itemImpactOf } from '../../analytics/utils/item-impact.util';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { AppVersionGuard } from '../../common/guards/app-version.guard';
import { QueryComplexityGuard } from '../../common/guards/query-complexity.guard';
import { UserThrottlerGuard } from '../../common/guards/user-throttler.guard';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { AppLoggerService } from '../../common/services/logger.service';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { MerchantSalesService } from '../../merchant-sales/merchant-sales.service';
import { OfferSchema, OfferStatus, type OfferDocument } from '../../offers/schemas/offer.schema';
import { KonnectOrderService } from '../../payments/services/konnect-order.service';
import { UnpaidOrderService } from '../../payments/services/unpaid-order.service';
import { UserSchema } from '../../users/schemas/user.schema';
import type { CreateOrderDto } from '../DTO/create-order.dto';
import { PickupThrottlerGuard } from '../guards/pickup-throttler.guard';
import { OrdersController } from '../order.controller';
import { OrdersService } from '../order.service';
import { OrderSchema, OrderStatus, type OrderDocument } from '../schemas/order.schema';

const HOUR = 3_600_000;
const SLOT = { startTime: '17:00', endTime: '18:00' };

type Json = Record<string, unknown>;

interface Figures {
  foodSaved: number;
  carbonReduced: number;
  waterSaved: number;
  totalOrders: number;
}

interface PrivateMetrics {
  calculateSustainabilityMetrics: (f: {
    dateRange: { startDate: Date; endDate: Date };
    establishmentIds: string[];
    granularity: { period: string };
  }) => Promise<Figures>;
}

describe('an order line keeps the offer image and weight it was placed with (real MongoDB)', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let offerModel: Model<OfferDocument>;
  let orders: OrdersService;
  let analytics: PrivateMetrics;
  const noop = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

  beforeAll(async () => {
    connection = mongoose.createConnection(requireMongoTestUri(), {
      dbName: `order_item_offer_copy_${process.pid}_${Date.now()}`,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;
    const userModel = connection.model('User', UserSchema);
    const establishmentModel = connection.model('Establishment', EstablishmentSchema);
    for (const m of [
      orderModel,
      offerModel,
      userModel,
      establishmentModel,
    ] as unknown as Model<never>[]) {
      await m.createCollection();
      await m.syncIndexes();
    }
    orders = Object.create(OrdersService.prototype) as OrdersService;
    Object.assign(orders, {
      orderModel,
      offerModel,
      userModel,
      establishmentModel,
      configService: { get: (_key: string, fallback?: unknown) => fallback },
      appLogger: noop(),
      logger: noop(),
      cacheService: { delByPrefix: jest.fn().mockResolvedValue(undefined) },
      eventEmitter: { emit: jest.fn() },
      eventBus: { emit: jest.fn().mockResolvedValue(undefined) },
      notifyMerchantNewOrder: jest.fn().mockResolvedValue(undefined),
      schedulePickupReminder: jest.fn().mockResolvedValue(undefined),
    });
    const service = Object.create(AnalyticsService.prototype) as AnalyticsService;
    Object.assign(service, {
      orderModel,
      cacheEnabled: false,
      logger: noop(),
      eventEmitter: { emit: jest.fn() },
    });
    analytics = service as unknown as PrivateMetrics;
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  const customer = async (): Promise<string> => {
    const id = new Types.ObjectId();
    await connection.collection('users').insertOne({
      _id: id,
      email: `c-${id.toHexString()}@example.test`,
      firstName: 'Amira',
      lastName: 'Ben Salah',
      phoneNumber: '+21620123456',
    });
    return id.toHexString();
  };

  const shop = async (): Promise<Types.ObjectId> => {
    const id = new Types.ObjectId();
    await connection.collection('establishments').insertOne({
      _id: id,
      name: 'Patisserie Test',
      ownerId: await insertActiveShopOwner(connection),
      phoneNumber: '+21671000000',
      type: 'bakery',
      address: {
        street: '1 Rue de Test',
        city: 'Tunis',
        coordinates: { type: 'Point', coordinates: [10.18, 36.8] },
      },
    });
    return id;
  };

  /** An offer on sale now; `extra` sets its images and weight. */
  const bag = async (
    establishmentId: Types.ObjectId,
    extra: Json = {},
  ): Promise<Types.ObjectId> => {
    const id = new Types.ObjectId();
    await offerModel.collection.insertOne({
      _id: id,
      establishmentId,
      title: 'Surprise bag',
      type: 'surprise_bag',
      status: OfferStatus.ACTIVE,
      isActive: true,
      totalQuantity: 5,
      reservedQuantity: 0,
      soldQuantity: 0,
      pricing: { originalPrice: 30, discountedPrice: 12 },
      availableFrom: new Date(Date.now() - HOUR),
      availableUntil: new Date(Date.now() + 6 * HOUR),
      pickupTimeSlots: [{ ...SLOT, currentOrders: 0 }],
      ...extra,
    } as never);
    return id;
  };

  const place = async (offerId: Types.ObjectId, establishmentId: Types.ObjectId) => {
    const order = await orders.create(
      {
        items: [{ offerId: offerId.toHexString(), quantity: 1 }],
        establishmentId: establishmentId.toHexString(),
        pickupTimeSlot: SLOT,
        pickupDate: new Date(Date.now() + 2 * HOUR).toISOString(),
        paymentMethod: 'cash_on_pickup',
      } as CreateOrderDto,
      await customer(),
    );
    return order;
  };

  const storedItem = async (orderId: unknown): Promise<Json> => {
    const doc = (await orderModel.collection.findOne({ _id: orderId } as never)) as unknown as {
      items: Json[];
    };
    return doc.items[0] ?? {};
  };

  describe('a new order carries the copies', () => {
    it('the first image and the weight', async () => {
      const where = await shop();
      const offer = await bag(where, {
        images: ['https://img.test/first.jpg', 'https://img.test/second.jpg'],
        estimatedWeight: '2 kg',
      });

      const order = await place(offer, where);

      expect(await storedItem(order._id)).toMatchObject({
        offerImage: 'https://img.test/first.jpg',
        estimatedWeight: '2 kg',
      });
    });

    it.each([
      ['no images and no weight', {}],
      ['an empty image list', { images: [] }],
      ['an empty first image', { images: ['', 'https://img.test/second.jpg'] }],
    ])('no image copy, and an empty weight, for an offer with %s', async (_name, extra) => {
      const where = await shop();
      const order = await place(await bag(where, extra), where);

      const item = await storedItem(order._id);
      expect(item).not.toHaveProperty('offerImage');
      expect(item['estimatedWeight']).toBe('');
    });
  });

  describe('the order list and detail send the copies (HTTP)', () => {
    let app: INestApplication;
    let base: string;
    const allow: CanActivate = { canActivate: () => true };

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        controllers: [OrdersController],
        providers: [
          { provide: OrdersService, useValue: orders },
          { provide: AppLoggerService, useValue: noop() },
          { provide: KonnectOrderService, useValue: {} },
          { provide: MerchantSalesService, useValue: { cutoff: () => new Date('2026-01-01') } },
          { provide: UnpaidOrderService, useValue: {} },
        ],
      })
        .overrideGuard(JwtAuthGuard)
        .useValue(headerAuthGuard)
        .overrideGuard(PickupThrottlerGuard)
        .useValue(allow)
        .overrideGuard(UserThrottlerGuard)
        .useValue(allow)
        .overrideGuard(QueryComplexityGuard)
        .useValue(allow)
        .overrideGuard(AppVersionGuard)
        .useValue(allow)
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
    });

    /** A new order from an offer with an image and a weight, and who is on each side of it. */
    const placed = async (): Promise<{ id: string; customer: string; merchant: string }> => {
      const where = await shop();
      const offer = await bag(where, {
        images: ['https://img.test/copied.jpg'],
        estimatedWeight: '1.5 kg',
      });
      const order = await place(offer, where);
      const stored = (await orderModel.collection.findOne({
        _id: order._id,
      } as never)) as unknown as { customerId: Types.ObjectId; merchantId: Types.ObjectId };
      // The detail joins the merchant's user row; an order whose merchant has none reads as no one's.
      // The shop's owner row is on file already (`insertActiveShopOwner`): named here.
      await connection.collection('users').updateOne(
        { _id: stored.merchantId },
        {
          $set: {
            email: `m-${stored.merchantId.toHexString()}@example.test`,
            firstName: 'Sami',
            lastName: 'Merchant',
            role: 'merchant',
          },
        },
        { upsert: true },
      );
      return {
        id: String(order._id),
        customer: asUser(stored.customerId, UserRole.CONSUMER),
        merchant: asUser(stored.merchantId, UserRole.MERCHANT),
      };
    };

    const get = async (path: string, user: string): Promise<{ status: number; data: unknown }> => {
      const res = await fetch(`${base}${path}`, { headers: { 'x-test-user': user } });
      const body = (await res.json()) as Json;
      return { status: res.status, data: body['data'] };
    };

    const firstItemOf = (order: unknown): Json =>
      (order as { items?: Json[] } | undefined)?.items?.[0] ?? {};

    const rowOf = (rows: unknown, id: string): unknown =>
      (rows as Array<{ _id: string }>).find(r => r._id === id);

    it.each([
      ["the customer's list", 'customer', () => '/orders/my-orders?limit=50', true],
      ["the customer's detail", 'customer', (id: string) => `/orders/${id}`, false],
      ["the merchant's list", 'merchant', () => '/orders/merchant-orders?limit=50', true],
      ["the merchant's detail", 'merchant', (id: string) => `/orders/${id}`, false],
    ] as const)('%s', async (_name, side, path, isList) => {
      const order = await placed();

      const res = await get(path(order.id), order[side]);

      expect(res.status).toBe(200);
      const read = isList ? rowOf(res.data, order.id) : res.data;
      expect(firstItemOf(read)).toMatchObject({
        offerImage: 'https://img.test/copied.jpg',
        estimatedWeight: '1.5 kg',
      });
    });
  });

  describe('the impact is fixed when the order is placed', () => {
    const MEAT_BAG = {
      title: 'Panier boucherie',
      description: 'Viandes du jour, environ 2 kg.',
      type: 'surprise_bag',
      categories: ['Meat'],
    };

    const figuresOf = async (establishmentId: Types.ObjectId): Promise<Figures> => {
      const result = await analytics.calculateSustainabilityMetrics.call(analytics, {
        dateRange: {
          startDate: new Date(Date.now() - 24 * HOUR),
          endDate: new Date(Date.now() + 24 * HOUR),
        },
        establishmentIds: [establishmentId.toHexString()],
        granularity: { period: 'day' },
      });
      expect(result.totalOrders).toBe(1);
      return result;
    };

    it('the line stores the order-time impact of the offer', async () => {
      const where = await shop();
      const order = await place(await bag(where, MEAT_BAG), where);

      expect((await storedItem(order._id))['impact']).toEqual(itemImpactOf(MEAT_BAG));
      expect(itemImpactOf(MEAT_BAG)).toMatchObject({ kgPerUnit: 2, weightSource: 'description' });
    });

    it('editing the offer afterwards leaves kg, CO2 and water as they were', async () => {
      const where = await shop();
      const offerId = await bag(where, MEAT_BAG);
      const order = await place(offerId, where);
      await orderModel.collection.updateOne({ _id: order._id } as never, {
        $set: { status: OrderStatus.PICKED_UP, paymentStatus: 'paid' },
      });
      const before = await figuresOf(where);

      await offerModel.collection.updateOne({ _id: offerId } as never, {
        $set: {
          title: 'Panier 10 kg',
          description: 'Fruits, environ 8 kg.',
          estimatedWeight: '9 kg',
          type: 'meal_deal',
          categories: ['Fruit'],
        },
      });

      expect(before.foodSaved).toBeCloseTo(2, 2);
      expect(await figuresOf(where)).toEqual(before);
    });
  });
});
