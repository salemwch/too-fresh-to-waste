/**
 * `GET /establishments` and `GET /establishments/nearby` list only approved,
 * open shops to anyone but staff, and show each row as the caller may see it,
 * over real HTTP against a real MongoDB, through the real exception filter
 * and pipes.
 *
 * `findAll` applied whatever `status` the query string carried (none meant
 * every status), so any signed-in caller could list establishments still
 * awaiting approval or rejected, and every row carried the whole stored
 * document with the owner's email and phone looked up: legal documents,
 * outstanding commission, subscription and payment references. `/nearby`
 * listed only active shops but still returned whole documents.
 *
 * - Administrator / moderator: any status they ask for (all when they name
 *   none), whole rows.
 * - Anyone else: ACTIVE and open (`isActive`) only, as `/nearby` already
 *   was; a shop whose trial or subscription lapsed stays ACTIVE with
 *   `isActive: false` and used to be listed (a request for another status
 *   lists nothing);
 *   their own establishment as `GET /establishments/:id` would show it to
 *   them, every other one as the public card.
 *
 * Mobile `DiscountClaimModal` is the only client of the list today; it reads
 * `_id`, `name`, `type`, `images`, `address.city` and `meta.total`.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { RegexSecurityUtil } from '../../common/utils/regex-security.util';
import { UserSchema } from '../../users/schemas/user.schema';
import { EstablishmentsController } from '../establishments.controller';
import { EstablishmentsService } from '../establishments.service';
import {
  Establishment,
  EstablishmentSchema,
  EstablishmentStatus,
} from '../schemas/establishment.schema';

const MONGO_URI = requireMongoTestUri();

type Json = Record<string, unknown>;

interface Caller {
  userId: string;
  role: UserRole;
  assignedEstablishmentId?: string;
}

/** Fields only the owner and staff may read; the public card carries none of them. */
const PRIVATE_FIELDS = [
  'ownerId',
  'organizationId',
  'legalDocuments',
  'commissionDue',
  'commissionCollecting',
  'subscriptionStatus',
  'subscriptionTier',
  'lastPaymentRef',
  'metadata',
  'rejectionReason',
  'googlePlaceId',
];

describe('Establishment lists show each caller only what is theirs to see (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let app: INestApplication;
  let base: string;
  let caller: Caller;

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { email: 'caller@test.tn', ...caller };
      return true;
    },
  };

  const owner = new Types.ObjectId();
  const otherMerchant = new Types.ObjectId();

  // The owner has one shop in every status; the other merchant one active shop.
  const mine: Record<EstablishmentStatus, Types.ObjectId> = {
    [EstablishmentStatus.PENDING]: new Types.ObjectId(),
    [EstablishmentStatus.REJECTED]: new Types.ObjectId(),
    [EstablishmentStatus.ACTIVE]: new Types.ObjectId(),
    [EstablishmentStatus.SUSPENDED]: new Types.ObjectId(),
    [EstablishmentStatus.INACTIVE]: new Types.ObjectId(),
  };
  const theirs = new Types.ObjectId();
  /** ACTIVE, but closed: the other merchant's trial lapsed. */
  const lapsed = new Types.ObjectId();
  const ACTIVE_IDS = [mine[EstablishmentStatus.ACTIVE], theirs].map(i => i.toHexString()).sort();
  const ALL_IDS = [...Object.values(mine), theirs, lapsed].map(i => i.toHexString()).sort();

  const as = (
    role: UserRole,
    userId: Types.ObjectId = new Types.ObjectId(),
    assigned?: Types.ObjectId,
  ): Caller => ({
    userId: userId.toHexString(),
    role,
    ...(assigned ? { assignedEstablishmentId: assigned.toHexString() } : {}),
  });

  const ADMIN = as(UserRole.ADMIN);
  const MODERATOR = as(UserRole.MODERATOR);
  const OWNER = as(UserRole.MERCHANT, owner);
  const MANAGER = as(UserRole.LOCATION_MANAGER, undefined, mine[EstablishmentStatus.ACTIVE]);

  /** Everyone who is neither staff nor works on the active shop of `owner`. */
  const OUTSIDERS: Array<[string, Caller]> = [
    ['a consumer', as(UserRole.CONSUMER)],
    ['a driver', as(UserRole.DRIVER)],
    ['another merchant', as(UserRole.MERCHANT, otherMerchant)],
    ["another shop's location manager", as(UserRole.LOCATION_MANAGER, undefined, theirs)],
    ['an unassigned location manager', as(UserRole.LOCATION_MANAGER)],
  ];
  const NON_STAFF: Array<[string, Caller]> = [
    ['its owner', OWNER],
    ['its location manager', MANAGER],
    ...OUTSIDERS,
  ];
  const STAFF: Array<[string, Caller]> = [
    ['an admin', ADMIN],
    ['a moderator', MODERATOR],
  ];

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `establishment_list_visibility_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    const establishmentModel = connection.model(Establishment.name, EstablishmentSchema);
    const userModel = connection.model('User', UserSchema);
    // `$geoNear` needs the 2dsphere index the schema declares.
    await establishmentModel.collection.createIndex({ 'address.coordinates': '2dsphere' });

    const service = Object.create(EstablishmentsService.prototype) as EstablishmentsService;
    Object.assign(service, { establishmentModel, regexUtil: new RegexSecurityUtil() });

    const moduleRef = await Test.createTestingModule({
      controllers: [EstablishmentsController],
      providers: [
        { provide: EstablishmentsService, useValue: service },
        { provide: SupabaseStorageService, useValue: {} },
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

    await userModel.collection.insertMany([
      {
        _id: owner,
        role: 'merchant',
        firstName: 'Amel',
        lastName: 'Owner',
        email: 'amel.private@test.tn',
        phoneNumber: '+21698000001',
      },
      {
        _id: otherMerchant,
        role: 'merchant',
        firstName: 'Bilel',
        lastName: 'Other',
        email: 'bilel.private@test.tn',
        phoneNumber: '+21698000002',
      },
    ] as never[]);

    const shop = (_id: Types.ObjectId, ownerId: Types.ObjectId, status: EstablishmentStatus) => ({
      _id,
      ownerId,
      organizationId: new Types.ObjectId(),
      name: `Boulangerie ${status}`,
      description: 'Pain et viennoiseries du jour.',
      type: 'bakery',
      status,
      isActive: status === EstablishmentStatus.ACTIVE,
      isVerified: status === EstablishmentStatus.ACTIVE,
      isDeleted: false,
      phoneNumber: '+21670000001',
      email: 'shop@test.tn',
      images: ['https://img.test/shop.jpg'],
      cuisineTypes: [],
      address: {
        street: '1 Rue de Marseille',
        city: 'Tunis',
        postalCode: '1000',
        country: 'TN',
        coordinates: { type: 'Point', coordinates: [10.18, 36.8] },
      },
      averageRating: 4.5,
      totalReviews: 12,
      googlePlaceId: 'ChIJ-test',
      legalDocuments: { vatNumber: '1234567A', ownerIdDocumentUrl: 'https://storage.test/id.pdf' },
      commissionDue: 42.5,
      commissionCollecting: 30,
      subscriptionStatus: 'paid',
      subscriptionTier: 'pro',
      lastPaymentRef: 'KONNECT-REF-1',
      metadata: { scheduledReactivation: { scheduledByAdminEmail: 'admin@test.tn' } },
      rejectionReason: status === EstablishmentStatus.REJECTED ? 'Documents illisibles' : undefined,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await establishmentModel.collection.insertMany([
      ...Object.entries(mine).map(([status, _id]) =>
        shop(_id, owner, status as EstablishmentStatus),
      ),
      shop(theirs, otherMerchant, EstablishmentStatus.ACTIVE),
      {
        ...shop(lapsed, otherMerchant, EstablishmentStatus.ACTIVE),
        isActive: false,
        subscriptionStatus: 'suspended',
      },
    ] as never[]);
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  async function list(
    path: string,
    who: Caller,
  ): Promise<{ status: number; rows: Json[]; total: unknown }> {
    caller = who;
    const res = await fetch(`${base}${path}`);
    const json = (await res.json()) as Json;
    const data = json['data'];
    // `/nearby` answers `{ establishments, total }` inside `data`.
    const rows = (
      Array.isArray(data) ? data : ((data as Json | undefined)?.['establishments'] ?? [])
    ) as Json[];
    return { status: res.status, rows, total: (json['meta'] as Json | undefined)?.['total'] };
  }

  const ids = (rows: Json[]) => rows.map(r => String(r['_id'])).sort();
  const row = (rows: Json[], id: Types.ObjectId): Json => {
    const found = rows.find(r => String(r['_id']) === id.toHexString());
    if (!found) {
      throw new Error(`row ${id.toHexString()} missing`);
    }
    return found;
  };
  const privateKeysOf = (r: Json) => PRIVATE_FIELDS.filter(k => r[k] !== undefined);

  describe('GET /establishments', () => {
    it.each(NON_STAFF)('%s lists active shops only', async (_who, who) => {
      const { status, rows, total } = await list('/establishments?limit=50', who);
      expect(status).toBe(200);
      expect(ids(rows)).toEqual(ACTIVE_IDS);
      expect(total).toBe(ACTIVE_IDS.length);
    });

    it.each(NON_STAFF)('%s asking for pending shops lists none', async (_who, who) => {
      const { status, rows, total } = await list('/establishments?status=pending', who);
      expect(status).toBe(200);
      expect(rows).toEqual([]);
      expect(total).toBe(0);
    });

    it.each(OUTSIDERS)("%s sees the owner's shop as the public card", async (_who, who) => {
      const { rows } = await list('/establishments?status=active', who);
      expect(privateKeysOf(row(rows, mine[EstablishmentStatus.ACTIVE]))).toEqual([]);
    });

    it('a consumer still gets what DiscountClaimModal renders', async () => {
      const { rows, total } = await list(
        '/establishments?status=active&search=Boulangerie&page=1&limit=20',
        as(UserRole.CONSUMER),
      );
      expect(total).toBe(2);
      for (const r of rows) {
        expect(r).toEqual(
          expect.objectContaining({
            _id: expect.any(String),
            name: expect.any(String),
            type: 'bakery',
            images: ['https://img.test/shop.jpg'],
            address: expect.objectContaining({ city: 'Tunis' }),
          }),
        );
      }
    });

    it('the owner sees their own row whole and the other merchant’s as the public card', async () => {
      const { rows } = await list('/establishments', OWNER);
      const own = row(rows, mine[EstablishmentStatus.ACTIVE]);
      expect(own['commissionDue']).toBe(42.5);
      expect((own['ownerId'] as Json)['email']).toBe('amel.private@test.tn');
      expect(privateKeysOf(row(rows, theirs))).toEqual([]);
    });

    it('the location manager sees their shop with the owner’s name and no contact', async () => {
      const { rows } = await list('/establishments', MANAGER);
      const own = row(rows, mine[EstablishmentStatus.ACTIVE]);
      expect(own['ownerId']).toEqual({
        _id: owner.toHexString(),
        firstName: 'Amel',
        lastName: 'Owner',
      });
      expect(privateKeysOf(row(rows, theirs))).toEqual([]);
    });

    it.each(STAFF)('%s lists every status, whole rows', async (_who, who) => {
      const { rows, total } = await list('/establishments?limit=50', who);
      expect(ids(rows)).toEqual(ALL_IDS);
      expect(total).toBe(ALL_IDS.length);
      expect((row(rows, theirs)['ownerId'] as Json)['email']).toBe('bilel.private@test.tn');
    });

    it.each(STAFF)('%s filters by any status', async (_who, who) => {
      const { rows } = await list('/establishments?status=pending', who);
      expect(ids(rows)).toEqual([mine[EstablishmentStatus.PENDING].toHexString()]);
    });
  });

  describe('GET /establishments/nearby', () => {
    const NEAR = '/establishments/nearby?longitude=10.18&latitude=36.8&maxDistance=1000';

    it.each(OUTSIDERS)(
      "%s gets the owner's shop as the public card, with its distance",
      async (_who, who) => {
        const { status, rows } = await list(NEAR, who);
        expect(status).toBe(200);
        expect(ids(rows)).toEqual(ACTIVE_IDS);
        expect(privateKeysOf(row(rows, mine[EstablishmentStatus.ACTIVE]))).toEqual([]);
        for (const r of rows) {
          expect(typeof r['distance']).toBe('number');
        }
      },
    );

    it('the owner sees their own shop whole', async () => {
      const { rows } = await list(NEAR, OWNER);
      expect(row(rows, mine[EstablishmentStatus.ACTIVE])['commissionDue']).toBe(42.5);
      expect(privateKeysOf(row(rows, theirs))).toEqual([]);
    });
  });
});
