/**
 * An order is history: editing, ending and reactivating its offer never
 * changes it, against a real MongoDB replica set
 * (`.claude/work/merchant-offer-shortcuts.md`, PR B, order history).
 *
 * Reactivation reuses the offer's `_id`, so every past order keeps pointing
 * at a record whose title, price, image and window have since changed. The
 * money, the pickup code and the expiry were copied onto the order at
 * creation, and the image and weight now are too; this proves none of them
 * moves, and that the completed order's settlement row stays as it was.
 *
 * A pending order holds a reservation, and the reservation refuses the
 * merchant's edit and the reactivation (`OFFER_HAS_RESERVATIONS`): asserted,
 * with the pending order untouched. It then ends through a real path (the
 * merchant cancels it), and the edit and the reactivation go through.
 *
 * Real: OffersController and OffersService over HTTP (edit, status, reactivate)
 * with RolesGuard, the validation pipe, filter and envelope;
 * OrdersService.create, confirmPickup and cancel and CommissionService on the
 * database. The order routes are called through the service: their
 * controller's dependencies are not under test here. Stand-ins: the JWT
 * guard, storage, caches, streaks, the event bus and notifications.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/orders/__tests__/offer-reactivation-order-history
 */
import { UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { EstablishmentsService } from '../../establishments/establishments.service';
import {
  EstablishmentSchema,
  EstablishmentStatus,
} from '../../establishments/schemas/establishment.schema';
import { OffersController } from '../../offers/offers.controller';
import { OffersService } from '../../offers/offers.service';
import { OfferSchema, OfferStatus, type OfferDocument } from '../../offers/schemas/offer.schema';
import { CommissionLedgerSchema } from '../../payments/schemas/commission-ledger.schema';
import { PaymentSchema } from '../../payments/schemas/payment.schema';
import { PlatformTransactionSchema } from '../../payments/schemas/platform-transaction.schema';
import { CommissionService } from '../../payments/services/commission.service';
import { UserSchema } from '../../users/schemas/user.schema';
import type { CreateOrderDto } from '../DTO/create-order.dto';
import { OrdersService } from '../order.service';
import { OrderSchema, OrderStatus, type OrderDocument } from '../schemas/order.schema';

const HOUR = 3_600_000;
const SLOT = { startTime: '17:00', endTime: '18:00' };

type Json = Record<string, unknown>;

/** The fields cancelling the pending order legitimately writes. */
const CANCEL_FIELDS = [
  'status',
  'cancelledAt',
  'cancelledBy',
  'cancellationReason',
  'merchantNotes',
  'updatedAt',
];

describe('editing, ending and reactivating an offer leaves its orders as they were (real MongoDB)', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let offerModel: Model<OfferDocument>;
  let orders: OrdersService;
  let app: INestApplication;
  let base: string;

  const owner = new Types.ObjectId();
  const shop = new Types.ObjectId();
  const OWNER = { userId: owner.toHexString(), role: UserRole.MERCHANT, email: 'o@test.tn' };
  const noop = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      ctx.switchToHttp().getRequest<{ user?: unknown }>().user = OWNER;
      return true;
    },
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(requireMongoTestUri(), {
      dbName: `offer_reactivation_order_history_${process.pid}_${Date.now()}`,
    });
    await connection.asPromise();
    const model = <T>(name: string, schema: mongoose.Schema) =>
      connection.model(name, schema) as unknown as Model<T>;
    orderModel = model<OrderDocument>('Order', OrderSchema);
    offerModel = model<OfferDocument>('Offer', OfferSchema);
    const userModel = model<unknown>('User', UserSchema);
    const establishmentModel = model<unknown>('Establishment', EstablishmentSchema);
    const paymentModel = model<unknown>('Payment', PaymentSchema);
    const ledgerModel = model<unknown>('CommissionLedger', CommissionLedgerSchema);
    const platformTxModel = model<unknown>('PlatformTransaction', PlatformTransactionSchema);
    // Collections must exist before a transaction writes to them.
    for (const m of [
      orderModel,
      offerModel,
      userModel,
      establishmentModel,
      paymentModel,
      ledgerModel,
      platformTxModel,
    ] as unknown as Model<never>[]) {
      await m.createCollection();
      await m.syncIndexes();
    }

    const commission = Object.create(CommissionService.prototype) as CommissionService;
    Object.assign(commission, {
      establishmentModel,
      ledgerModel,
      orderModel,
      platformTxModel,
      configService: {
        get: (key: string) =>
          key === 'COMMISSION_MODEL_EFFECTIVE_AT' ? '2026-01-01T00:00:00+01:00' : undefined,
      },
      logger: noop(),
    });

    orders = Object.create(OrdersService.prototype) as OrdersService;
    Object.assign(orders, {
      orderModel,
      offerModel,
      userModel,
      establishmentModel,
      paymentModel,
      commissionService: commission,
      payoutService: { findByOrderId: jest.fn(), createLedgerEntry: jest.fn() },
      konnectOrderService: { processPickupConfirmation: jest.fn() },
      configService: { get: (_key: string, fallback?: unknown) => fallback },
      appLogger: noop(),
      logger: noop(),
      cacheService: { delByPrefix: jest.fn().mockResolvedValue(undefined) },
      eventEmitter: { emit: jest.fn() },
      eventBus: { emit: jest.fn().mockResolvedValue(undefined) },
      notifyMerchantNewOrder: jest.fn().mockResolvedValue(undefined),
      schedulePickupReminder: jest.fn().mockResolvedValue(undefined),
    });

    const establishmentsService = Object.create(
      EstablishmentsService.prototype,
    ) as EstablishmentsService;
    Object.assign(establishmentsService, { establishmentModel });
    const offers = Object.create(OffersService.prototype) as OffersService;
    Object.assign(offers, {
      offerModel,
      establishmentsService,
      cacheService: { invalidateNamespace: jest.fn().mockResolvedValue(undefined) },
      streakService: { recordListing: jest.fn().mockResolvedValue(undefined) },
      logger: noop(),
    });
    const moduleRef = await Test.createTestingModule({
      controllers: [OffersController],
      providers: [
        { provide: OffersService, useValue: offers },
        { provide: SupabaseStorageService, useValue: { uploadFiles: jest.fn() } },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(signedIn)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();

    await connection.collection('users').insertOne({
      _id: owner,
      email: 'owner@example.test',
      firstName: 'Karim',
      role: 'merchant',
      // ACTIVE: order creation refuses a shop whose owner is not.
      status: 'active',
    });
    await establishmentModel.collection.insertOne({
      _id: shop,
      ownerId: owner,
      name: 'Boulangerie du Lac',
      phoneNumber: '+21671000000',
      type: 'bakery',
      status: EstablishmentStatus.ACTIVE,
      isActive: true,
      isDeleted: false,
      subscriptionStatus: 'paid',
      // A paid store with no period end is stopped (storeStopCode), as the scan stops it.
      subscriptionExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      commissionDue: 0,
      address: {
        street: '1 Rue de Marseille',
        city: 'Tunis',
        postalCode: '1000',
        country: 'TN',
        coordinates: { type: 'Point', coordinates: [10.18, 36.8] },
      },
    } as never);
  }, 60_000);

  afterAll(async () => {
    await app.close();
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

  const place = async (offerId: Types.ObjectId): Promise<OrderDocument> => {
    const order = await orders.create(
      {
        items: [{ offerId: offerId.toHexString(), quantity: 2 }],
        establishmentId: shop.toHexString(),
        pickupTimeSlot: SLOT,
        pickupDate: new Date(Date.now() + 2 * HOUR).toISOString(),
        paymentMethod: 'cash_on_pickup',
      } as CreateOrderDto,
      await customer(),
    );
    return order;
  };

  async function send(method: 'PATCH', path: string, body: Json) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as Json;
    return { status: res.status, code: json['code'] };
  }

  /** The stored document, raw. */
  const raw = async (collection: string, filter: Json): Promise<Json[]> => {
    const rows = await connection.collection(collection).find(filter).toArray();
    return rows as unknown as Json[];
  };
  const orderDoc = async (id: unknown): Promise<Json> => {
    const [doc] = await raw('orders', { _id: id });
    return doc ?? {};
  };
  const without = (doc: Json, fields: readonly string[]): Json =>
    Object.fromEntries(Object.entries(doc).filter(([key]) => !fields.includes(key)));

  it('keeps every order field, the pickup code and the settlement row', async () => {
    const offerId = new Types.ObjectId();
    await offerModel.collection.insertOne({
      _id: offerId,
      title: 'Panier du jour',
      description: 'Invendus du jour.',
      merchantId: owner,
      establishmentId: shop,
      type: 'surprise_bag',
      status: OfferStatus.ACTIVE,
      isActive: true,
      isDeleted: false,
      pricing: { originalPrice: 30, discountedPrice: 12, discountPercentage: 60, currency: 'TND' },
      totalQuantity: 6,
      reservedQuantity: 0,
      soldQuantity: 0,
      images: ['https://img.test/old.jpg'],
      estimatedWeight: '1.5 kg',
      pickupTimeSlots: [{ ...SLOT, maxOrders: 6, currentOrders: 0 }],
      availableFrom: new Date(Date.now() - HOUR),
      availableUntil: new Date(Date.now() + 6 * HOUR),
    } as never);

    // A completed order (picked up, so settled) and a pending one.
    const completed = await place(offerId);
    const pending = await place(offerId);
    const placed = await orderDoc(completed._id);
    const pickup = placed['pickupDetails'] as Json;
    await orders.confirmPickup(
      String(completed._id),
      { pickupCode: String(pickup['pickupCode']), qrCode: String(pickup['qrCode']) } as never,
      owner.toHexString(),
      UserRole.MERCHANT,
    );

    const completedBefore = await orderDoc(completed._id);
    const pendingBefore = await orderDoc(pending._id);
    const ledgerBefore = await raw('commission_ledger', { orderId: completed._id });
    const platformBefore = await raw('platform_transactions', {});
    const [shopBefore] = await raw('establishments', { _id: shop });
    expect(completedBefore['status']).toBe(OrderStatus.PICKED_UP);
    expect(completedBefore['commission']).toBeDefined();
    expect(ledgerBefore.length).toBeGreaterThan(0);
    expect(pendingBefore['status']).toBe(OrderStatus.RESERVED);
    // Both lines carry the copies taken at ordering.
    for (const doc of [completedBefore, pendingBefore]) {
      expect((doc['items'] as Json[])[0]).toMatchObject({
        offerTitle: 'Panier du jour',
        unitPrice: 12,
        originalPrice: 30,
        totalPrice: 24,
        offerImage: 'https://img.test/old.jpg',
        estimatedWeight: '1.5 kg',
      });
    }

    const edit = {
      title: 'Panier du soir',
      pricing: { originalPrice: 40, discountedPrice: 10 },
      images: ['https://img.test/new.jpg'],
      estimatedWeight: '4 kg',
    };
    const path = `/offers/${offerId.toHexString()}`;
    const reactivation = {
      availableFrom: new Date(Date.now() + HOUR).toISOString(),
      availableUntil: new Date(Date.now() + 5 * HOUR).toISOString(),
      pickupTimeSlots: [{ startTime: '19:00', endTime: '20:00', maxOrders: 6 }],
      totalQuantity: 6,
    };

    // While the pending order holds its reservation: the edit and the
    // reactivation are refused, and the pending order does not move.
    expect(await send('PATCH', path, edit)).toEqual({
      status: 400,
      code: 'OFFER_HAS_RESERVATIONS',
    });
    expect(await send('PATCH', `${path}/status`, { status: OfferStatus.SOLD_OUT })).toMatchObject({
      status: 200,
    });
    expect(await send('PATCH', `${path}/reactivate`, reactivation)).toEqual({
      status: 400,
      code: 'OFFER_HAS_RESERVATIONS',
    });
    expect(await orderDoc(pending._id)).toEqual(pendingBefore);
    expect(await orderDoc(completed._id)).toEqual(completedBefore);

    // The pending order ends through its real path: the merchant cancels it.
    await orders.cancel(
      String(pending._id),
      { reason: 'Plus de stock ce soir' },
      owner.toHexString(),
      UserRole.MERCHANT,
    );
    expect((await orderDoc(pending._id))['status']).toBe(OrderStatus.CANCELLED);

    // Now the edit goes through (it puts the sold-out offer, which has bags
    // left again, back on sale), the merchant ends it, and reactivates it.
    expect(await send('PATCH', path, edit)).toEqual({ status: 200, code: undefined });
    expect(await send('PATCH', `${path}/status`, { status: OfferStatus.SOLD_OUT })).toEqual({
      status: 200,
      code: undefined,
    });
    expect(await send('PATCH', `${path}/reactivate`, reactivation)).toEqual({
      status: 200,
      code: undefined,
    });
    const offerAfter = (await raw('offers', { _id: offerId }))[0] ?? {};
    expect(offerAfter).toMatchObject({
      title: 'Panier du soir',
      status: OfferStatus.ACTIVE,
      images: ['https://img.test/new.jpg'],
      estimatedWeight: '4 kg',
      reservedQuantity: 0,
      soldQuantity: 0,
    });
    expect((offerAfter['pricing'] as Json)['discountedPrice']).toBe(10);

    // Every field of both orders is as it was, but what the cancel wrote.
    expect(without(await orderDoc(completed._id), ['updatedAt'])).toEqual(
      without(completedBefore, ['updatedAt']),
    );
    expect(without(await orderDoc(pending._id), CANCEL_FIELDS)).toEqual(
      without(pendingBefore, CANCEL_FIELDS),
    );
    // And the completed order's settlement is untouched.
    expect(await raw('commission_ledger', { orderId: completed._id })).toEqual(ledgerBefore);
    expect(await raw('platform_transactions', {})).toEqual(platformBefore);
    const [shopAfter] = await raw('establishments', { _id: shop });
    expect(shopAfter?.['commissionDue']).toEqual(shopBefore?.['commissionDue']);
  });
});
