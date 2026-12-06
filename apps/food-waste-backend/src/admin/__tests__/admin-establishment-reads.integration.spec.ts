/**
 * The admin establishment reads the admin website shows (`/admin/establishments`
 * overview, pending approvals, search, detail, stats, activity), over real
 * HTTP against a real MongoDB replica set. Every 2xx body is held to
 * `packages/shared/openapi.json` (`assertFetchContract`), so the website's
 * generated types describe what the routes send.
 *
 * Each value is read from an establishment stored as the schema stores it
 * (`phoneNumber`, a GeoJSON point, `isVerified`, `averageRating`): the website
 * used to mirror these routes by hand with fields none of them sent, and the
 * mapper read names the schema does not have, so the owner, contact, rating,
 * verification and most stats showed blank.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/admin/__tests__/admin-establishment-reads
 */
import { UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { assertFetchContract } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { RegexSecurityUtil } from '../../common/utils/regex-security.util';
import {
  Establishment,
  EstablishmentSchema,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { OrderSchema } from '../../orders/schemas/order.schema';
import { EstablishmentManagementController } from '../controllers/establishment-management.controller';
import { AdminAction } from '../interfaces/admin-analytics.interface';
import { AdminAuditLog, AdminAuditLogSchema } from '../schemas/admin-audit-log.schema';
import { AdminAuditService } from '../services/admin-audit.service';
import { EstablishmentManagementService } from '../services/establishment-management.service';

const MONGO_URI = requireMongoTestUri();

type Json = Record<string, unknown>;

describe('Admin establishment reads (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let establishmentModel: Model<EstablishmentDocument>;
  let app: INestApplication;
  let base: string;

  const admin = new Types.ObjectId();
  const owner = new Types.ObjectId();
  const shop = new Types.ObjectId();
  const lastLogin = new Date('2026-11-30T08:00:00.000Z');
  const verifiedAt = new Date('2026-10-01T09:00:00.000Z');
  const paidUntil = new Date('2027-01-01T00:00:00.000Z');

  const signedInAdmin: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { userId: admin.toHexString(), role: UserRole.ADMIN, email: 'ops@test.tn' };
      return true;
    },
  };

  const noop = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `admin_establishment_reads_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    establishmentModel = connection.model(
      Establishment.name,
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    const auditService = Object.create(AdminAuditService.prototype) as AdminAuditService;
    Object.assign(auditService, {
      auditLogModel: connection.model(AdminAuditLog.name, AdminAuditLogSchema),
      logger: noop(),
    });

    // The real constructor (its query builder is a field it sets); the
    // collaborators these reads never call are left out.
    const management = new EstablishmentManagementService(
      establishmentModel,
      connection.model('Order', OrderSchema) as never,
      connection.model('Offer', OfferSchema) as never,
      auditService,
      undefined as never,
      undefined as never,
      new RegexSecurityUtil(),
      undefined as never,
      undefined as never,
      undefined as never,
      undefined as never, // defaultBag: reads only
    );

    const moduleRef = await Test.createTestingModule({
      controllers: [EstablishmentManagementController],
      providers: [{ provide: EstablishmentManagementService, useValue: management }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(signedInAdmin)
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

  beforeEach(async () => {
    for (const name of ['establishments', 'users', 'offers', 'orders', 'admin_audit_logs']) {
      await connection.collection(name).deleteMany({});
    }
    await connection.collection('users').insertMany([
      {
        _id: owner,
        role: 'merchant',
        firstName: 'Amel',
        lastName: 'Ben Salah',
        email: 'amel@example.com',
        phoneNumber: '+21698000000',
        lastLoginAt: lastLogin,
      },
      { _id: admin, role: 'admin', firstName: 'Salma', email: 'ops@test.tn' },
    ]);
  });

  /** An establishment as the schema stores it; an `undefined` in `extra` leaves the field out. */
  async function stored(_id: Types.ObjectId, extra: Json = {}): Promise<void> {
    const doc: Json = {
      _id,
      ownerId: owner,
      name: 'Boulangerie du Lac',
      description: 'Pains et viennoiseries',
      type: 'bakery',
      status: 'active',
      isActive: true,
      isDeleted: false,
      email: 'contact@lac.tn',
      phoneNumber: '+21671000000',
      isVerified: true,
      verifiedAt,
      averageRating: 4.5,
      totalReviews: 12,
      locationSource: 'google_places',
      subscriptionStatus: 'paid',
      subscriptionTier: 'pro',
      subscriptionCycle: 'monthly',
      subscriptionExpiresAt: paidUntil,
      address: {
        street: '1 Rue du Lac',
        city: 'Tunis',
        postalCode: '1053',
        country: 'TN',
        coordinates: { type: 'Point', coordinates: [10.23, 36.84] },
      },
      createdAt: new Date('2026-09-01T10:00:00.000Z'),
      updatedAt: new Date(),
      ...extra,
    };
    await establishmentModel.collection.insertOne(
      Object.fromEntries(Object.entries(doc).filter(([, value]) => value !== undefined)) as never,
    );
  }

  async function get(path: string): Promise<{ status: number; data: unknown }> {
    const res = await fetch(`${base}${path}`);
    if (res.ok) {
      await assertFetchContract('GET', path, res);
    }
    const json = (await res.json()) as Json;
    return { status: res.status, data: json['data'] };
  }

  /** The establishment each read sends for `stored(shop)`, dates as JSON sends them. */
  const SHOP = {
    id: shop.toHexString(),
    name: 'Boulangerie du Lac',
    description: 'Pains et viennoiseries',
    email: 'contact@lac.tn',
    phone: '+21671000000',
    type: 'bakery',
    locationSource: 'google_places',
    address: {
      street: '1 Rue du Lac',
      city: 'Tunis',
      postalCode: '1053',
      country: 'TN',
      coordinates: { latitude: 36.84, longitude: 10.23 },
    },
    isVerified: true,
    verifiedAt: verifiedAt.toISOString(),
    averageRating: 4.5,
    totalReviews: 12,
    ownerId: owner.toHexString(),
    owner: {
      id: owner.toHexString(),
      firstName: 'Amel',
      lastName: 'Ben Salah',
      email: 'amel@example.com',
    },
    subscriptionStatus: 'paid',
    subscriptionTier: 'pro',
    subscriptionCycle: 'monthly',
    subscriptionExpiresAt: paidUntil.toISOString(),
  };

  it('the detail sends the stored contact, place, rating, verification, owner and plan', async () => {
    await stored(shop);

    const r = await get(`/admin/establishments/${shop.toHexString()}`);

    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({
      ...SHOP,
      status: 'active',
      ownerLastLoginAt: lastLogin.toISOString(),
      lastActivityAt: lastLogin.toISOString(),
      publishingStop: null,
    });
  });

  it('an owner whose account is gone: owner null, ownerId still names it', async () => {
    const gone = new Types.ObjectId();
    await stored(shop, { ownerId: gone });

    const r = await get(`/admin/establishments/${shop.toHexString()}`);

    expect(r.data).toMatchObject({ ownerId: gone.toHexString(), owner: null });
    expect(r.data).not.toHaveProperty('ownerLastLoginAt');
  });

  it('an establishment stored with no place, rating or plan reads zeros and leaves the dates out', async () => {
    await stored(shop, {
      address: { street: '2 Rue', city: 'Sfax', postalCode: '3000', country: 'TN' },
      averageRating: undefined,
      totalReviews: undefined,
      verifiedAt: undefined,
      subscriptionTier: undefined,
      subscriptionCycle: undefined,
      subscriptionExpiresAt: undefined,
    });

    const r = await get(`/admin/establishments/${shop.toHexString()}`);
    const data = r.data as Json;

    expect(data).toMatchObject({
      address: { coordinates: { latitude: 0, longitude: 0 } },
      averageRating: 0,
      totalReviews: 0,
    });
    for (const key of [
      'verifiedAt',
      'subscriptionTier',
      'subscriptionCycle',
      'subscriptionExpiresAt',
    ]) {
      expect(data).not.toHaveProperty(key);
    }
  });

  it('the search and the pending approvals send the same establishment, owner included', async () => {
    await stored(shop, { status: 'pending' });

    const search = await get('/admin/establishments/search');
    const pending = await get('/admin/establishments/pending-approvals');

    expect(search.data).toMatchObject({ total: 1, page: 1, totalPages: 1 });
    expect((search.data as { establishments: unknown[] }).establishments).toEqual([
      expect.objectContaining({ ...SHOP, status: 'pending' }),
    ]);
    expect(pending.data).toEqual([expect.objectContaining({ ...SHOP, status: 'pending' })]);
  });

  it('the overview counts by status', async () => {
    await stored(shop);
    await stored(new Types.ObjectId(), { status: 'pending' });
    await stored(new Types.ObjectId(), { status: 'suspended' });

    const r = await get('/admin/establishments/overview');

    expect(r.data).toEqual({
      total: 3,
      pending: 1,
      active: 1,
      suspended: 1,
      rejected: 0,
      activeLastThirtyDays: 1,
    });
  });

  it('the stats count the orders and offers of the period by outcome', async () => {
    await stored(shop);
    const now = new Date();
    const offer = (status: string): Json => ({
      _id: new Types.ObjectId(),
      establishmentId: shop,
      title: `Panier ${status}`,
      status,
      createdAt: now,
    });
    await connection
      .collection('offers')
      .insertMany(['active', 'sold_out', 'sold_out', 'expired', 'cancelled'].map(offer));
    const order = (status: string, total: number): Json => ({
      _id: new Types.ObjectId(),
      establishmentId: shop,
      userId: new Types.ObjectId(),
      orderNumber: `ORD-${status}`,
      pickupDetails: { qrCode: `QR-${status}` },
      status,
      pricing: { subtotal: total, total },
      createdAt: now,
    });
    await connection
      .collection('orders')
      .insertMany([order('completed', 12), order('picked_up', 8), order('cancelled', 4)]);

    const r = await get(`/admin/establishments/${shop.toHexString()}/stats`);

    expect(r.data).toMatchObject({
      totalOrders: 3,
      completedOrders: 2,
      cancelledOrders: 1,
      completionRate: 66.67,
      totalRevenue: 24,
      averageOrderValue: 8,
      totalOffers: 5,
      activeOffers: 1,
      soldOutOffers: 2,
      expiredOffers: 1,
    });
  });

  it('the activity sends each audit entry as the audit log does, newest first', async () => {
    await stored(shop);
    const entry = (action: AdminAction, at: string, extra: Json = {}): Json => ({
      adminId: admin,
      adminEmail: 'ops@test.tn',
      action,
      targetType: 'establishment',
      targetId: shop.toHexString(),
      ipAddress: '127.0.0.1',
      userAgent: 'jest',
      timestamp: new Date(at),
      ...extra,
    });
    await connection.collection('admin_audit_logs').insertMany([
      entry(AdminAction.ESTABLISHMENT_APPROVED, '2026-11-01T10:00:00.000Z'),
      entry(AdminAction.ESTABLISHMENT_SUSPENDED, '2026-11-20T10:00:00.000Z', {
        reason: 'Hygiene report',
      }),
    ]);

    const r = await get(`/admin/establishments/${shop.toHexString()}/activity`);

    expect(r.data).toEqual([
      expect.objectContaining({
        id: expect.any(String),
        adminId: admin.toHexString(),
        adminEmail: 'ops@test.tn',
        adminFirstName: 'Salma',
        action: AdminAction.ESTABLISHMENT_SUSPENDED,
        reason: 'Hygiene report',
        timestamp: '2026-11-20T10:00:00.000Z',
      }),
      expect.objectContaining({ action: AdminAction.ESTABLISHMENT_APPROVED }),
    ]);
    expect((r.data as Json[])[1]).not.toHaveProperty('reason');
  });
});
