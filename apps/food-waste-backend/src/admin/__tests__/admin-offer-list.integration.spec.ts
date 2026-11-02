/**
 * `GET /admin/offers` lists every offer the stats count (real MongoDB, HTTP).
 *
 * On 2026-11-02 the admin Offer Management page showed "Active offers: 1" in
 * its stats and no active offer in its list, under "Active" and under "All
 * statuses". The one active offer was featured, and the list read an absent
 * `featured` as `false` ("featured offers excluded"): the route's own
 * `strictValidation()` ran the DTO transform a second time, after the global
 * pipe had left `featured: undefined` on the query
 * (`common/decorators/query-boolean.decorator.ts`). Both pipes run here, as in
 * `main.ts`.
 */

import { UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { OffersService } from '../../offers/offers.service';
import {
  Offer,
  OfferSchema,
  OfferStatus,
  type OfferDocument,
} from '../../offers/schemas/offer.schema';
import { OfferManagementController } from '../controllers/offer-management.controller';
import { AdminAuditService } from '../services/admin-audit.service';
import { OfferManagementService } from '../services/offer-management.service';

const MONGO_URI = requireMongoTestUri();

describe('GET /admin/offers lists what the stats count (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let offerModel: Model<OfferDocument>;
  let app: INestApplication;
  let base: string;

  const admin: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = {
        userId: new Types.ObjectId().toHexString(),
        email: 'admin@test.tn',
        role: UserRole.ADMIN,
      };
      return true;
    },
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `admin_offer_list_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;

    const moduleRef = await Test.createTestingModule({
      controllers: [OfferManagementController],
      providers: [
        OfferManagementService,
        { provide: getModelToken(Offer.name), useValue: offerModel },
        { provide: AdminAuditService, useValue: { createAuditLog: jest.fn() } },
        { provide: OffersService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(admin)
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

  const shop = new Types.ObjectId();
  const merchant = new Types.ObjectId();

  async function put(
    title: string,
    status: OfferStatus,
    featured: { manual?: boolean; auto?: boolean } = {},
  ): Promise<string> {
    const _id = new Types.ObjectId();
    await offerModel.collection.insertOne({
      _id,
      title,
      merchantId: merchant,
      establishmentId: shop,
      type: 'surprise_bag',
      status,
      isActive: true,
      isDeleted: false,
      isFeaturedManual: featured.manual ?? false,
      isFeaturedAuto: featured.auto ?? false,
      pricing: { originalPrice: 20, discountedPrice: 6, discountPercentage: 70, currency: 'TND' },
      totalQuantity: 5,
      soldQuantity: 0,
      reservedQuantity: 0,
      availableFrom: new Date(),
      availableUntil: new Date(Date.now() + 3_600_000),
      createdAt: new Date(),
    } as never);
    return _id.toHexString();
  }

  async function list(query = ''): Promise<{ status: number; ids: string[]; total: unknown }> {
    const res = await fetch(`${base}/admin/offers${query}`);
    const body = (await res.json()) as { data?: Array<{ _id: string }>; meta?: { total?: number } };
    return {
      status: res.status,
      ids: (body.data ?? []).map(o => o._id).sort(),
      total: body.meta?.total,
    };
  }

  let featuredActive: string;
  let plainActive: string;
  let expired: string;
  let autoFeaturedExpired: string;

  beforeAll(async () => {
    featuredActive = await put('Panier surprise gourmand', OfferStatus.ACTIVE, { manual: true });
    plainActive = await put('Pain du jour', OfferStatus.ACTIVE);
    expired = await put('Delicious Surprise Bag', OfferStatus.EXPIRED);
    autoFeaturedExpired = await put('Viennoiseries', OfferStatus.EXPIRED, { auto: true });
  });

  it('with no filter, lists every offer, featured ones included', async () => {
    const all = [featuredActive, plainActive, expired, autoFeaturedExpired].sort();
    expect(await list()).toEqual({ status: 200, ids: all, total: 4 });
    expect(await list('?page=1&limit=20')).toEqual({ status: 200, ids: all, total: 4 });
  });

  it('"Active" lists every active offer, featured or not', async () => {
    expect(await list('?page=1&limit=20&status=active')).toEqual({
      status: 200,
      ids: [featuredActive, plainActive].sort(),
      total: 2,
    });
  });

  it.each([
    ['true', () => [featuredActive, autoFeaturedExpired]],
    ['false', () => [plainActive, expired]],
  ])('featured=%s filters on it', async (value, expected) => {
    expect(await list(`?featured=${value}`)).toEqual({
      status: 200,
      ids: expected().sort(),
      total: 2,
    });
  });

  it('a featured value that is not a boolean is refused, not read as false', async () => {
    expect((await list('?featured=maybe')).status).toBe(400);
  });

  it('the list total matches the stats for every status', async () => {
    const res = await fetch(`${base}/admin/offers/stats`);
    const stats = ((await res.json()) as { data: { countByStatus: Record<string, number> } }).data;
    for (const [status, count] of Object.entries(stats.countByStatus)) {
      expect({ status, total: (await list(`?status=${status}`)).total }).toEqual({
        status,
        total: count,
      });
    }
  });
});
