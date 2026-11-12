/**
 * `GET /establishments/:id` shows a never-approved establishment only to the
 * people it belongs to, and owner contact and private records only to the
 * owner and staff, over real HTTP against a real MongoDB, through the real
 * exception filter and pipes.
 *
 * `findByIdWithOwner` returned the whole stored document to anyone signed in,
 * whatever its status, with the owner's first and last name, email and phone
 * looked up: legal documents (the owner's identity document included),
 * outstanding commission, subscription and payment references, admin
 * scheduling metadata. No web or mobile screen calls this route today.
 *
 * - Owner, administrator, moderator: the whole document and the owner's contact.
 * - The location manager assigned there: the whole document, the owner's name
 *   without their email or phone.
 * - Anyone else: the public card (what a shop page shows) if the establishment
 *   was ever approved; for a PENDING or REJECTED one, the 404 an unknown id gets.
 *
 * The lookup is cached per establishment, shared by every caller (Redis,
 * JSON). The cache holds the full document; each caller's view is cut from
 * it per request, so one caller's view can never be served to another.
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
  'trialEndsAt',
  'metadata',
  'rejectionReason',
  'googlePlaceId',
];

describe('GET /establishments/:id shows each caller only what is theirs to see (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let app: INestApplication;
  let base: string;
  let caller: Caller;
  /** Stands in for Redis: shared by every caller, values round-trip through JSON. */
  const cache = new Map<string, string>();

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { email: 'caller@test.tn', ...caller };
      return true;
    },
  };

  const owner = new Types.ObjectId();
  const otherMerchant = new Types.ObjectId();
  const manager = new Types.ObjectId();
  const byStatus: Record<string, Types.ObjectId> = {
    [EstablishmentStatus.PENDING]: new Types.ObjectId(),
    [EstablishmentStatus.REJECTED]: new Types.ObjectId(),
    [EstablishmentStatus.ACTIVE]: new Types.ObjectId(),
    [EstablishmentStatus.SUSPENDED]: new Types.ObjectId(),
    [EstablishmentStatus.INACTIVE]: new Types.ObjectId(),
  };
  const id = (status: EstablishmentStatus): Types.ObjectId => {
    const found = byStatus[status];
    if (found === undefined) {
      throw new Error(`no establishment seeded as ${status}`);
    }
    return found;
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `establishment_detail_visibility_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    const establishmentModel = connection.model(Establishment.name, EstablishmentSchema);
    const userModel = connection.model('User', UserSchema);

    const service = Object.create(EstablishmentsService.prototype) as EstablishmentsService;
    Object.assign(service, {
      establishmentModel,
      cacheService: {
        getOrSet: async <T>(key: string, load: () => Promise<T>): Promise<T> => {
          const hit = cache.get(key);
          if (hit !== undefined) {
            return JSON.parse(hit) as T;
          }
          const value = await load();
          cache.set(key, JSON.stringify(value));
          return value;
        },
      },
    });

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

    await userModel.collection.insertOne({
      _id: owner,
      role: 'merchant',
      firstName: 'Amel',
      lastName: 'Owner',
      email: 'amel.private@test.tn',
      phoneNumber: '+21698000001',
    } as never);

    await establishmentModel.collection.insertMany(
      Object.entries(byStatus).map(([status, _id]) => ({
        _id,
        ownerId: owner,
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
        acceptsReservations: true,
        googlePlaceId: 'ChIJ-test',
        legalDocuments: {
          vatNumber: '1234567A',
          ownerIdDocumentUrl: 'https://storage.test/id-card.pdf',
        },
        commissionDue: 42.5,
        commissionCollecting: 30,
        subscriptionStatus: 'paid',
        subscriptionTier: 'pro',
        lastPaymentRef: 'KONNECT-REF-1',
        trialEndsAt: new Date(),
        metadata: { scheduledReactivation: { scheduledByAdminEmail: 'admin@test.tn' } },
        rejectionReason:
          status === EstablishmentStatus.REJECTED ? 'Documents illisibles' : undefined,
      })) as never[],
    );
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  async function view(
    establishmentId: Types.ObjectId,
    as: Caller,
  ): Promise<{ status: number; json: Json; data: Json }> {
    caller = as;
    const res = await fetch(`${base}/establishments/${establishmentId.toHexString()}`);
    const json = (await res.json()) as Json;
    return { status: res.status, json, data: (json['data'] ?? {}) as Json };
  }

  const as = (
    role: UserRole,
    userId = new Types.ObjectId(),
    assigned?: Types.ObjectId,
  ): Caller => ({
    userId: userId.toHexString(),
    role,
    ...(assigned ? { assignedEstablishmentId: assigned.toHexString() } : {}),
  });

  const outsiders: Array<[string, (assignedTo: Types.ObjectId) => Caller]> = [
    ['a consumer', () => as(UserRole.CONSUMER)],
    ['a driver', () => as(UserRole.DRIVER)],
    ['another merchant', () => as(UserRole.MERCHANT, otherMerchant)],
    [
      "another establishment's location manager",
      () => as(UserRole.LOCATION_MANAGER, new Types.ObjectId(), new Types.ObjectId()),
    ],
  ];

  const insiders: Array<[string, (assignedTo: Types.ObjectId) => Caller]> = [
    ['its owner', () => as(UserRole.MERCHANT, owner)],
    ['its location manager', assignedTo => as(UserRole.LOCATION_MANAGER, manager, assignedTo)],
    ['an admin', () => as(UserRole.ADMIN)],
    ['a moderator', () => as(UserRole.MODERATOR)],
  ];

  describe.each([EstablishmentStatus.PENDING, EstablishmentStatus.REJECTED])(
    'a %s establishment, never approved',
    status => {
      it.each(outsiders)('%s gets the same 404 an unknown id gets', async (_who, who) => {
        const unknown = await view(new Types.ObjectId(), who(id(status)));
        const { status: http, json } = await view(id(status), who(id(status)));

        expect(unknown.status).toBe(404);
        expect(http).toBe(404);
        expect(json['code']).toBe('ESTABLISHMENT_NOT_FOUND');
        expect(json['code']).toBe(unknown.json['code']);
        expect(json['message']).toBe(unknown.json['message']);
        expect(json['data']).toBeUndefined();
      });

      it.each(insiders)('%s sees it', async (_who, who) => {
        const { status: http, data } = await view(id(status), who(id(status)));

        expect(http).toBe(200);
        expect(data['status']).toBe(status);
      });
    },
  );

  describe.each([
    EstablishmentStatus.ACTIVE,
    EstablishmentStatus.SUSPENDED,
    EstablishmentStatus.INACTIVE,
  ])('an establishment that was approved (%s)', status => {
    it.each(outsiders)('%s gets the public card only', async (_who, who) => {
      const { status: http, data } = await view(id(status), who(id(status)));

      expect(http).toBe(200);
      expect(data).toMatchObject({
        _id: id(status).toHexString(),
        name: `Boulangerie ${status}`,
        status,
        phoneNumber: '+21670000001',
        email: 'shop@test.tn',
        images: ['https://img.test/shop.jpg'],
        averageRating: 4.5,
        address: expect.objectContaining({ city: 'Tunis' }) as unknown,
      });
      for (const field of PRIVATE_FIELDS) {
        expect(data).not.toHaveProperty(field);
      }
      expect(JSON.stringify(data)).not.toContain('amel.private@test.tn');
    });
  });

  describe("the owner's contact and the private records", () => {
    it.each([
      ['its owner', as(UserRole.MERCHANT, owner)],
      ['an admin', as(UserRole.ADMIN)],
      ['a moderator', as(UserRole.MODERATOR)],
    ])('are shown to %s', async (_who, viewer) => {
      const { data } = await view(id(EstablishmentStatus.ACTIVE), viewer);

      expect(data['ownerId']).toMatchObject({
        firstName: 'Amel',
        email: 'amel.private@test.tn',
        phoneNumber: '+21698000001',
      });
      expect(data['legalDocuments']).toMatchObject({ vatNumber: '1234567A' });
      expect(data['commissionDue']).toBe(42.5);
    });

    it('the assigned location manager gets the records and the owner name, not their contact', async () => {
      const establishment = id(EstablishmentStatus.ACTIVE);
      const { data } = await view(
        establishment,
        as(UserRole.LOCATION_MANAGER, manager, establishment),
      );

      expect(data['ownerId']).toMatchObject({ firstName: 'Amel', lastName: 'Owner' });
      expect(data['ownerId']).not.toHaveProperty('email');
      expect(data['ownerId']).not.toHaveProperty('phoneNumber');
      expect(data['commissionDue']).toBe(42.5);
    });
  });

  describe('the shared cache', () => {
    it("never serves the owner's view to the next caller, nor the public card to the owner", async () => {
      cache.clear();
      const establishment = id(EstablishmentStatus.ACTIVE);

      const first = await view(establishment, as(UserRole.MERCHANT, owner));
      const second = await view(establishment, as(UserRole.CONSUMER));
      const third = await view(establishment, as(UserRole.MERCHANT, owner));

      expect(cache.size).toBe(1);
      expect(first.data['ownerId']).toMatchObject({ email: 'amel.private@test.tn' });
      expect(second.data).not.toHaveProperty('ownerId');
      expect(third.data['ownerId']).toMatchObject({ email: 'amel.private@test.tn' });
    });

    it('decides a never-approved establishment from a cached copy the same way', async () => {
      cache.clear();
      const pending = id(EstablishmentStatus.PENDING);

      const ownerView = await view(pending, as(UserRole.MERCHANT, owner));
      const outsider = await view(pending, as(UserRole.CONSUMER));

      expect(ownerView.status).toBe(200);
      expect(outsider.status).toBe(404);
    });
  });
});
