/**
 * The driver and admin driver-report routes over real HTTP against a real
 * MongoDB replica set, shared by the estimate and report specs.
 *
 * Real: DriversController, DriverReportsAdminController, DriversService,
 * DriverCashService, CommissionService, DriverReportsService,
 * DriverTrailService, the validation pipe, RolesGuard, the driver-view and
 * envelope interceptors and the exception filter. Stand-ins: the JWT check
 * (the caller is named in `x-test-user: <id>:<role>`), the delayed-job queue,
 * notifications, events and the stats cache.
 */
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { UnauthorizedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { UserRole } from '@foodwaste/shared';

import { requireMongoTestUri } from './mongo-test-uri';
import { JwtAuthGuard } from '../../src/auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../src/common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../src/common/filters/all-exceptions.filter';
import { AppVersionGuard } from '../../src/common/guards/app-version.guard';
import { TransformInterceptor } from '../../src/common/interceptors/transFormInterceptor';
import {
  EstablishmentSchema,
  type EstablishmentDocument,
} from '../../src/establishments/schemas/establishment.schema';
import { OfferSchema, type OfferDocument } from '../../src/offers/schemas/offer.schema';
import {
  OrderSchema,
  OrderStatus,
  type OrderDocument,
} from '../../src/orders/schemas/order.schema';
import {
  CommissionLedgerSchema,
  type CommissionLedgerDocument,
} from '../../src/payments/schemas/commission-ledger.schema';
import { PaymentSchema, type PaymentDocument } from '../../src/payments/schemas/payment.schema';
import { PlatformTransactionSchema } from '../../src/payments/schemas/platform-transaction.schema';
import { CommissionService } from '../../src/payments/services/commission.service';
import { UserSchema, type UserDocument } from '../../src/users/schemas/user.schema';
import { DriverReportsAdminController } from '../../src/drivers/driver-reports-admin.controller';
import { DriversController } from '../../src/drivers/drivers.controller';
import { DriversService } from '../../src/drivers/drivers.service';
import {
  DriverCashHandoverSchema,
  type DriverCashHandoverDocument,
} from '../../src/drivers/schemas/driver-cash-handover.schema';
import {
  DriverDeliveryCashSchema,
  type DriverDeliveryCashDocument,
} from '../../src/drivers/schemas/driver-delivery-cash.schema';
import {
  DriverFloatMovementSchema,
  type DriverFloatMovementDocument,
} from '../../src/drivers/schemas/driver-float-movement.schema';
import {
  DriverProfileSchema,
  type DriverProfileDocument,
} from '../../src/drivers/schemas/driver-profile.schema';
import {
  DriverReportSchema,
  type DriverReportDocument,
} from '../../src/drivers/schemas/driver-report.schema';
import {
  DriverTrailPointSchema,
  type DriverTrailPointDocument,
} from '../../src/drivers/schemas/driver-trail-point.schema';
import { DriverCashService } from '../../src/drivers/services/driver-cash.service';
import { DriverReportsService } from '../../src/drivers/services/driver-reports.service';
import { DriverTrailService } from '../../src/drivers/services/driver-trail.service';

export type Json = Record<string, unknown>;
export interface Reply {
  status: number;
  body: Json;
}

export interface DriverHttpModels {
  order: Model<OrderDocument>;
  establishment: Model<EstablishmentDocument>;
  user: Model<UserDocument>;
  profile: Model<DriverProfileDocument>;
  report: Model<DriverReportDocument>;
  trail: Model<DriverTrailPointDocument>;
  ledger: Model<CommissionLedgerDocument>;
}

export interface DriverHttpApp {
  models: DriverHttpModels;
  /** The trail service the app runs, for the clock-sensitive cases HTTP cannot pin. */
  trail: DriverTrailService;
  /** The drivers service the app runs, for what no route triggers (the timeout sweep). */
  drivers: DriversService;
  /** `x-test-user` value for this caller. */
  as: (id: Types.ObjectId | string, role: UserRole) => string;
  call: (
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    user: string,
    body?: unknown,
  ) => Promise<Reply>;
  /** Sets COMMISSION_MODEL_EFFECTIVE_AT as the services read it (undefined: unset). */
  setCutoff: (cutoff: string | undefined) => void;
  close: () => Promise<void>;
}

const noopLogger = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

/** The caller named in `x-test-user`, as JwtStrategy would put it on the request. */
const testAuth: CanActivate = {
  canActivate: (context: ExecutionContext) => {
    const req = context.switchToHttp().getRequest<{
      headers: Record<string, string | undefined>;
      user?: unknown;
    }>();
    const [userId, role] = (req.headers['x-test-user'] ?? '').split(':');
    if (!userId || !role) {
      throw new UnauthorizedException();
    }
    req.user = { userId, role, email: `${userId}@test.tn` };
    return true;
  },
};

const allow: CanActivate = { canActivate: () => true };

export async function startDriverHttpApp(dbPrefix: string): Promise<DriverHttpApp> {
  const connection: Connection = mongoose.createConnection(requireMongoTestUri(), {
    dbName: `${dbPrefix}_${process.pid}_${Date.now()}`,
    serverSelectionTimeoutMS: 8000,
  });
  await connection.asPromise();

  const model = <T>(name: string, schema: mongoose.Schema): Model<T> =>
    connection.model(name, schema) as unknown as Model<T>;
  const models: DriverHttpModels = {
    order: model<OrderDocument>('Order', OrderSchema),
    establishment: model<EstablishmentDocument>('Establishment', EstablishmentSchema),
    user: model<UserDocument>('User', UserSchema),
    profile: model<DriverProfileDocument>('DriverProfile', DriverProfileSchema),
    report: model<DriverReportDocument>('DriverReport', DriverReportSchema),
    trail: model<DriverTrailPointDocument>('DriverTrailPoint', DriverTrailPointSchema),
    ledger: model<CommissionLedgerDocument>('CommissionLedger', CommissionLedgerSchema),
  };
  const cashModel = model<DriverDeliveryCashDocument>(
    'DriverDeliveryCash',
    DriverDeliveryCashSchema,
  );
  const handoverModel = model<DriverCashHandoverDocument>(
    'DriverCashHandover',
    DriverCashHandoverSchema,
  );
  const floatModel = model<DriverFloatMovementDocument>(
    'DriverFloatMovement',
    DriverFloatMovementSchema,
  );
  const paymentModel = model<PaymentDocument>('Payment', PaymentSchema);
  const offerModel = model<OfferDocument>('Offer', OfferSchema);
  const platformTxModel = connection.model('PlatformTransaction', PlatformTransactionSchema);

  // As the release step builds them: the 2dsphere index the pool's $near
  // needs, and the report and trail indexes under test. A transaction cannot
  // create a collection on every server version, so each exists first.
  await Promise.all(
    [
      models.order,
      models.report,
      models.trail,
      models.ledger,
      models.establishment,
      cashModel,
      paymentModel,
      offerModel,
      platformTxModel,
    ].map(async m => {
      await (m as Model<unknown>).createCollection();
      await (m as Model<unknown>).syncIndexes();
    }),
  );

  const settings: Record<string, string | undefined> = {};
  const configService = { get: (key: string) => settings[key] };

  const commission = Object.create(CommissionService.prototype) as CommissionService;
  Object.assign(commission, {
    establishmentModel: models.establishment,
    ledgerModel: models.ledger,
    orderModel: models.order,
    platformTxModel,
    configService,
    logger: noopLogger(),
  });

  const driverCash = new DriverCashService(
    connection,
    models.order,
    cashModel,
    handoverModel,
    floatModel,
    paymentModel,
    commission,
    offerModel,
  );
  const trail = new DriverTrailService(models.trail, models.order);
  const reports = new DriverReportsService(
    models.report,
    models.order,
    models.user,
    models.establishment,
    trail,
  );
  const drivers = new DriversService(
    models.order,
    models.profile,
    {
      add: jest.fn().mockResolvedValue(undefined),
      getJob: jest.fn().mockResolvedValue(null),
    } as never,
    configService as never,
    {
      notifyCustomerDriverAssigned: jest.fn(),
      notifyCustomerOrderPickedUp: jest.fn(),
      notifyCustomerOrderDelivered: jest.fn(),
    } as never,
    driverCash,
    { emit: jest.fn().mockResolvedValue(undefined) } as never,
    { delByPrefix: jest.fn().mockResolvedValue(0) } as never,
    commission,
    reports,
    trail,
  );

  const moduleRef = await Test.createTestingModule({
    controllers: [DriversController, DriverReportsAdminController],
    providers: [
      { provide: DriversService, useValue: drivers },
      { provide: DriverReportsService, useValue: reports },
    ],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue(testAuth)
    .overrideGuard(AppVersionGuard)
    .useValue(allow)
    .compile();
  const app: INestApplication = moduleRef.createNestApplication({ logger: false });
  app.useGlobalFilters(new AllExceptionsFilter());
  app.useGlobalInterceptors(new TransformInterceptor());
  app.useGlobalPipes(createAppValidationPipe());
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();

  const call = async (
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    user: string,
    body?: unknown,
  ): Promise<Reply> => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-test-user': user },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, body: text ? (JSON.parse(text) as Json) : {} };
  };

  return {
    models,
    trail,
    drivers,
    as: (id, role) => `${id.toString()}:${role}`,
    call,
    setCutoff: cutoff => {
      settings['COMMISSION_MODEL_EFFECTIVE_AT'] = cutoff;
    },
    close: async () => {
      await app.close();
      await connection.dropDatabase();
      await connection.close();
    },
  };
}

// ─── Fixtures ────────────────────────────────────────────────────────────────

/** A store's position, its order snapshot shape: GeoJSON `[lng, lat]`. */
export const STORE = { lat: 36.8, lng: 10.19 };
/** The customer's checkout pin: `{ lat, lng }`. */
export const CUSTOMER_PIN = { lat: 36.81, lng: 10.18 };

export async function seedEstablishment(
  models: DriverHttpModels,
  opts: { commissionDue?: number; commissionCollecting?: number; name?: string } = {},
): Promise<Types.ObjectId> {
  const id = new Types.ObjectId();
  await models.establishment.collection.insertOne({
    _id: id,
    name: opts.name ?? 'Boulangerie du Lac',
    ownerId: new Types.ObjectId(),
    commissionDue: opts.commissionDue ?? 0,
    commissionCollecting: opts.commissionCollecting ?? 0,
    address: { street: '12 Rue du Lac', city: 'Tunis', postalCode: '1053', country: 'TN' },
  } as never);
  return id;
}

export async function seedUser(
  models: DriverHttpModels,
  role: UserRole,
  opts: { firstName?: string; lastName?: string; phoneNumber?: string } = {},
): Promise<Types.ObjectId> {
  const id = new Types.ObjectId();
  await models.user.collection.insertOne({
    _id: id,
    email: `${id.toString()}@test.tn`,
    firstName: opts.firstName ?? 'Test',
    lastName: opts.lastName ?? 'User',
    phoneNumber: opts.phoneNumber ?? '+21620000000',
    role,
  } as never);
  return id;
}

/** An online driver with a profile, as the admin provisions one. */
export async function seedDriver(
  models: DriverHttpModels,
  opts: { firstName?: string; lastName?: string; phoneNumber?: string } = {},
): Promise<Types.ObjectId> {
  const id = await seedUser(models, UserRole.DRIVER, opts);
  await models.profile.collection.insertOne({
    userId: id,
    idCardNumber: '12345678',
    address: 'Tunis',
    isOnline: true,
  } as never);
  return id;
}

export interface SeedOrderOpts {
  establishmentId: Types.ObjectId;
  status?: OrderStatus;
  driverId?: Types.ObjectId | null;
  customerId?: Types.ObjectId;
  subtotal?: number;
  /** `null`: an order from before `paymentControl` existed. */
  controlledBy?: 'TFTW' | 'MERCHANT' | null;
  /** `null`: no checkout pin stored. */
  customerPin?: { lat: number; lng: number } | null;
  /** `null`: no store position stored. */
  store?: { lat: number; lng: number } | null;
  createdAt?: Date;
}

/** A delivery order. CONFIRMED and unassigned by default: in the pool now. */
export async function seedOrder(
  models: DriverHttpModels,
  opts: SeedOrderOpts,
): Promise<Types.ObjectId> {
  const id = new Types.ObjectId();
  const now = Date.now();
  const subtotal = opts.subtotal ?? 10;
  const controlledBy = opts.controlledBy === undefined ? 'TFTW' : opts.controlledBy;
  const store = opts.store === undefined ? STORE : opts.store;
  const pin = opts.customerPin === undefined ? CUSTOMER_PIN : opts.customerPin;
  await models.order.collection.insertOne({
    _id: id,
    orderNumber: `ORD-${id.toString().slice(-8)}`,
    customerId: opts.customerId ?? new Types.ObjectId(),
    merchantId: new Types.ObjectId(),
    establishmentId: opts.establishmentId,
    driverId: opts.driverId ?? null,
    status: opts.status ?? OrderStatus.CONFIRMED,
    deliveryMode: 'delivery',
    paymentDetails: { method: 'pay_on_delivery', amount: subtotal + 4, currency: 'TND' },
    ...(controlledBy ? { paymentControl: { controlledBy, collector: 'DRIVER' } } : {}),
    pricing: {
      subtotal,
      discountAmount: 0,
      taxAmount: 0,
      deliveryFee: 4,
      total: subtotal + 4,
      currency: 'TND',
    },
    deliveryFee: 4,
    driverEarnings: 3.2,
    platformDeliveryCommission: 0.8,
    items: [],
    establishmentAddress: {
      street: '12 Rue du Lac',
      city: 'Tunis',
      postalCode: '1053',
      country: 'TN',
      ...(store ? { coordinates: { type: 'Point', coordinates: [store.lng, store.lat] } } : {}),
    },
    ...(pin ? { deliveryAddress: { city: 'Tunis', coordinates: pin } } : {}),
    collectionStartTime: new Date(now - 60_000),
    collectionEndTime: new Date(now + 3 * 3_600_000),
    pickupDetails: { pickupCode: id.toString().slice(-4), qrCode: `QR-${id.toString()}` },
    createdAt: opts.createdAt ?? new Date(),
    updatedAt: new Date(),
  } as never);
  return id;
}
