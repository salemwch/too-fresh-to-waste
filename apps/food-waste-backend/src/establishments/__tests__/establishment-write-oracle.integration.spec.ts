/**
 * The establishment write routes and `GET /establishments/:id/stats` answer a
 * caller who may not even see the establishment exactly as they answer an
 * unknown id, and refuse before anything is uploaded or written, over real
 * HTTP against a real MongoDB, through the real `RolesGuard`, exception
 * filter and pipes.
 *
 * Each route found the establishment, then refused anyone but its owner or an
 * administrator with 403 ESTABLISHMENT_NOT_YOURS, while an unknown id got 404:
 * the answer told any signed-in caller that an establishment still awaiting
 * approval existed, which `GET /establishments/:id` hides (404). `PATCH /:id`
 * and `POST /:id/documents` also uploaded the caller's files to storage before
 * that check ran.
 *
 * Only the owner and an administrator change an establishment - and, for its
 * settings and figures (`PATCH /:id`, `GET /:id/stats`), the location
 * manager assigned to it (owner rule 2026-11-05). Anyone else gets 403 on one
 * they can see, and the 404 an unknown id gets on one they cannot (a PENDING
 * or REJECTED establishment that is not theirs).
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Collection, Connection, Types } from 'mongoose';

import { ESTABLISHMENT_IMAGES_MAX } from '@foodwaste/shared';

import { assertFetchContract } from '../../../test/helpers/api-contract';
import { defaultBagListingStub } from '../../../test/helpers/default-bag-listing-stub';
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

interface Answer {
  status: number;
  code: unknown;
}

describe('Establishment writes do not reveal what the caller may not see (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let app: INestApplication;
  let base: string;
  let caller: Caller;
  let establishments: Collection;
  const uploadFiles = jest.fn();
  /** Releases photos uploaded for a shop that filled up meanwhile. */
  const deleteFiles = jest.fn();
  /** Deletes the stored file of a photo the shop removed. */
  const deleteFile = jest.fn();
  const uploadFile = jest.fn();
  /** Legal documents go to the private bucket. */
  const uploadPrivateFile = jest.fn();

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { email: 'caller@test.tn', ...caller };
      return true;
    },
  };

  const owner = new Types.ObjectId();
  const otherMerchant = new Types.ObjectId();
  const pending = new Types.ObjectId();
  const active = new Types.ObjectId();
  const theirs = new Types.ObjectId();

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
  const OWNER = as(UserRole.MERCHANT, owner);

  /** May not see `pending`: it was never approved and is not theirs. */
  const OUTSIDERS: Array<[string, Caller]> = [
    ['a consumer', as(UserRole.CONSUMER)],
    ['a driver', as(UserRole.DRIVER)],
    ['another merchant', as(UserRole.MERCHANT, otherMerchant)],
    ["another shop's location manager", as(UserRole.LOCATION_MANAGER, undefined, theirs)],
    ['an unassigned location manager', as(UserRole.LOCATION_MANAGER)],
  ];
  const POINT_MANAGER: [string, Caller] = [
    'its location manager',
    as(UserRole.LOCATION_MANAGER, undefined, pending),
  ];
  /** May see `pending`, may not change it (its manager: owner work only). */
  const readersOf = (route: Route): Array<[string, Caller]> => [
    ['a moderator', as(UserRole.MODERATOR)],
    ...(route.pointWork ? [] : [POINT_MANAGER]),
  ];
  /** May change `pending`. */
  const writersOf = (route: Route): Array<[string, Caller]> => [
    ['the owner', OWNER],
    ['an admin', ADMIN],
    ...(route.pointWork ? [POINT_MANAGER] : []),
  ];

  function pdf(): FormData {
    const form = new FormData();
    form.append('documentType', 'business_license');
    form.append('document', new Blob(['%PDF-1.4'], { type: 'application/pdf' }), 'licence.pdf');
    return form;
  }
  function image(): FormData {
    const form = new FormData();
    form.append('images', new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }), 'a.jpg');
    return form;
  }

  interface Route {
    name: string;
    method: string;
    path: (id: Types.ObjectId) => string;
    body?: () => Json | FormData;
    /** The stored document is unchanged after a refusal. */
    unchanged: (doc: Json) => void;
    /** The point's settings or figures: its location manager may too. */
    pointWork?: true;
  }

  const PHOTO = 'https://cdn.test/storefront.jpg';

  const untouched = (doc: Json) => {
    expect(doc['description']).toBe('Pain et viennoiseries du jour.');
    expect(doc['images']).toEqual([PHOTO]);
    expect(doc['isDeleted']).toBe(false);
    expect((doc['legalDocuments'] as Json)['businessLicenseUrl']).toBe(
      'https://storage.test/licence.pdf',
    );
  };

  const ROUTES: Route[] = [
    {
      name: 'PATCH /:id',
      method: 'PATCH',
      path: id => `/establishments/${id.toHexString()}`,
      body: () => ({ description: 'Rewritten by someone else.' }),
      unchanged: untouched,
      pointWork: true,
    },
    {
      name: 'PATCH /:id with images',
      method: 'PATCH',
      path: id => `/establishments/${id.toHexString()}`,
      body: image,
      unchanged: untouched,
      pointWork: true,
    },
    {
      name: 'DELETE /:id/images',
      method: 'DELETE',
      path: id => `/establishments/${id.toHexString()}/images?url=${encodeURIComponent(PHOTO)}`,
      unchanged: untouched,
      pointWork: true,
    },
    {
      name: 'DELETE /:id',
      method: 'DELETE',
      path: id => `/establishments/${id.toHexString()}`,
      unchanged: untouched,
    },
    {
      name: 'POST /:id/documents',
      method: 'POST',
      path: id => `/establishments/${id.toHexString()}/documents`,
      body: pdf,
      unchanged: untouched,
    },
    {
      name: 'DELETE /:id/documents/:type',
      method: 'DELETE',
      path: id => `/establishments/${id.toHexString()}/documents/business_license`,
      unchanged: untouched,
    },
    {
      name: 'GET /:id/stats',
      method: 'GET',
      path: id => `/establishments/${id.toHexString()}/stats`,
      unchanged: untouched,
      pointWork: true,
    },
  ];

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `establishment_write_oracle_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    const establishmentModel = connection.model(Establishment.name, EstablishmentSchema);
    establishments = establishmentModel.collection;
    const userModel = connection.model('User', UserSchema);

    const service = Object.create(EstablishmentsService.prototype) as EstablishmentsService;
    Object.assign(service, {
      defaultBag: defaultBagListingStub(),
      establishmentModel,
      regexUtil: new RegexSecurityUtil(),
      cacheService: {
        del: jest.fn().mockResolvedValue(undefined),
        delByPrefix: jest.fn().mockResolvedValue(undefined),
        getOrSet: async <T>(_key: string, load: () => Promise<T>): Promise<T> => {
          const value = await load();
          return value;
        },
      },
      eventEmitter: { emit: jest.fn() },
      logger: { log: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() },
    });

    const moduleRef = await Test.createTestingModule({
      controllers: [EstablishmentsController],
      providers: [
        { provide: EstablishmentsService, useValue: service },
        {
          provide: SupabaseStorageService,
          useValue: { uploadFiles, uploadFile, uploadPrivateFile, deleteFiles, deleteFile },
        },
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
      { _id: owner, role: 'merchant', firstName: 'Amel', lastName: 'Owner' },
      { _id: otherMerchant, role: 'merchant', firstName: 'Bilel', lastName: 'Other' },
    ] as never[]);
  }, 60_000);

  beforeEach(async () => {
    uploadFiles.mockReset();
    uploadFiles.mockResolvedValue([{ downloadURL: 'https://cdn.test/new.jpg' }]);
    deleteFiles.mockReset();
    deleteFiles.mockResolvedValue(undefined);
    deleteFile.mockReset();
    deleteFile.mockResolvedValue(undefined);
    uploadFile.mockReset();
    uploadFile.mockResolvedValue({
      downloadURL: 'https://storage.test/new-licence.pdf',
      fileName: 'licence.pdf',
      size: 8,
      mimeType: 'application/pdf',
    });
    uploadPrivateFile.mockReset();
    uploadPrivateFile.mockResolvedValue({
      path: `establishments/${pending.toHexString()}/documents/licence_1_ab.pdf`,
      size: 8,
      mimeType: 'application/pdf',
    });
    await establishments.deleteMany({});
    const shop = (_id: Types.ObjectId, ownerId: Types.ObjectId, status: EstablishmentStatus) => ({
      _id,
      ownerId,
      name: `Boulangerie ${status}`,
      description: 'Pain et viennoiseries du jour.',
      type: 'bakery',
      status,
      isActive: status === EstablishmentStatus.ACTIVE,
      isDeleted: false,
      phoneNumber: '+21670000001',
      email: 'shop@test.tn',
      images: [PHOTO],
      address: {
        street: '1 Rue de Marseille',
        city: 'Tunis',
        postalCode: '1000',
        country: 'TN',
        coordinates: { type: 'Point', coordinates: [10.18, 36.8] },
      },
      legalDocuments: { businessLicenseUrl: 'https://storage.test/licence.pdf' },
      totalOffers: 3,
      completedOrders: 5,
      averageRating: 4.5,
      totalReviews: 12,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await establishments.insertMany([
      shop(pending, owner, EstablishmentStatus.PENDING),
      shop(active, owner, EstablishmentStatus.ACTIVE),
      shop(theirs, otherMerchant, EstablishmentStatus.ACTIVE),
    ] as never[]);
  });

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  async function call(route: Route, id: Types.ObjectId, who: Caller): Promise<Answer> {
    caller = who;
    const init: RequestInit = { method: route.method };
    const body = route.body?.();
    if (body instanceof FormData) {
      init.body = body;
    } else if (body) {
      init.body = JSON.stringify(body);
      init.headers = { 'content-type': 'application/json' };
    }
    const res = await fetch(`${base}${route.path(id)}`, init);
    const text = await res.text();
    const json = (text ? JSON.parse(text) : {}) as Json;
    return { status: res.status, code: json['code'] };
  }

  async function stored(id: Types.ObjectId): Promise<Json> {
    const doc = await establishments.findOne({ _id: id });
    if (!doc) {
      throw new Error(`establishment ${id.toHexString()} is gone`);
    }
    return doc as unknown as Json;
  }

  describe.each(ROUTES)('$name', route => {
    it.each(OUTSIDERS)(
      '%s gets for a pending establishment what an unknown id gets, and nothing happens',
      async (_who, who) => {
        const hidden = await call(route, pending, who);
        const unknown = await call(route, new Types.ObjectId(), who);
        expect(hidden).toEqual(unknown);
        expect(hidden.status).not.toBeLessThan(400);
        expect(uploadFiles).not.toHaveBeenCalled();
        expect(uploadFile).not.toHaveBeenCalled();
        expect(uploadPrivateFile).not.toHaveBeenCalled();
        route.unchanged(await stored(pending));
      },
    );

    it.each(readersOf(route))(
      '%s, who can see it, is refused and nothing happens',
      async (_who, who) => {
        const a = await call(route, pending, who);
        expect(a.status).toBe(403);
        expect(uploadFiles).not.toHaveBeenCalled();
        expect(uploadFile).not.toHaveBeenCalled();
        expect(uploadPrivateFile).not.toHaveBeenCalled();
        route.unchanged(await stored(pending));
      },
    );

    it('another merchant is refused an approved shop with 403, and nothing happens', async () => {
      const a = await call(route, active, as(UserRole.MERCHANT, otherMerchant));
      expect(a).toEqual({ status: 403, code: 'ESTABLISHMENT_NOT_YOURS' });
      expect(uploadFiles).not.toHaveBeenCalled();
      expect(uploadFile).not.toHaveBeenCalled();
      expect(uploadPrivateFile).not.toHaveBeenCalled();
      route.unchanged(await stored(active));
    });

    it.each(writersOf(route))('%s may', async (_who, who) => {
      const a = await call(route, pending, who);
      expect(a.code).toBeUndefined();
      expect(a.status).toBeLessThan(300);
    });
  });

  // Clearing a field (PATCH /:id): left out keeps it; the website is removed
  // with null or ''; a field every shop must have refuses both.
  describe('PATCH /:id clearing a field', () => {
    const patch = async (body: Json): Promise<{ status: number; body: Json }> => {
      caller = OWNER;
      const res = await fetch(`${base}/establishments/${active.toHexString()}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
        headers: { 'content-type': 'application/json' },
      });
      return { status: res.status, body: (await res.json()) as Json };
    };

    beforeEach(async () => {
      await establishments.updateOne(
        { _id: active },
        { $set: { website: 'https://boulangerie.tn' } },
      );
    });

    it.each<[string, string, unknown]>([
      ['website', 'null', null],
      ['website', 'an empty string', ''],
      ['website', 'blank text', '   '],
      ['email', 'null', null],
      ['email', 'an empty string', ''],
      ['email', 'blank text', '   '],
    ])('%s %s removes it, and the answer has none', async (field, _what, value) => {
      const answer = await patch({ [field]: value });

      expect(answer.status).toBe(200);
      expect(answer.body['data']).not.toHaveProperty(field);
      expect(await stored(active)).not.toHaveProperty(field);
    });

    it('an email left out is kept, and a new one replaces it', async () => {
      expect((await patch({ website: null })).status).toBe(200);
      expect((await stored(active))['email']).toBe('shop@test.tn');

      expect((await patch({ email: ' Contact@Pain.TN ' })).status).toBe(200);
      expect((await stored(active))['email']).toBe('contact@pain.tn');
    });

    it('an email that is not one is refused, and the shop keeps its own', async () => {
      const answer = await patch({ email: 'not-an-email' });

      expect(answer.status).toBe(400);
      expect((await stored(active))['email']).toBe('shop@test.tn');
    });

    it('a website left out is kept, and a new one replaces it', async () => {
      expect((await patch({ description: 'Pain au levain chaque matin.' })).status).toBe(200);
      expect((await stored(active))['website']).toBe('https://boulangerie.tn');

      expect((await patch({ website: ' https://pain.tn ' })).status).toBe(200);
      expect((await stored(active))['website']).toBe('https://pain.tn');
    });

    it.each<[string, unknown]>([
      ['description', null],
      ['description', ''],
      ['phoneNumber', null],
      ['phoneNumber', ''],
      ['name', null],
    ])('%s %p is refused with 400, and the shop keeps its value', async (field, value) => {
      const before = (await stored(active))[field];

      const answer = await patch({ [field]: value });

      expect(answer.status).toBe(400);
      expect(answer.body['code']).toBe('VALIDATION_FAILED');
      expect((await stored(active))[field]).toEqual(before);
    });
  });

  // The shop profile save (owner answers 2026-12-04, Q19).
  describe('PATCH /:id keeps what it was not asked to change', () => {
    const send = async (
      method: string,
      path: string,
      body?: Json | FormData,
    ): Promise<{ status: number; body: Json }> => {
      caller = OWNER;
      const res = await fetch(`${base}${path}`, {
        method,
        ...(body instanceof FormData
          ? { body }
          : body
            ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }
            : {}),
      });
      const text = await res.text();
      return { status: res.status, body: (text ? JSON.parse(text) : {}) as Json };
    };
    const shopPath = `/establishments/${active.toHexString()}`;
    const photos = (n: number): string[] =>
      Array.from({ length: n }, (_, i) => `https://cdn.test/photo-${i}.jpg`);

    it('new photos are added after the stored ones, never in their place', async () => {
      const answer = await send('PATCH', shopPath, image());

      expect(answer.status).toBe(200);
      expect((await stored(active))['images']).toEqual([PHOTO, 'https://cdn.test/new.jpg']);
      expect((answer.body['data'] as Json)['images']).toEqual([PHOTO, 'https://cdn.test/new.jpg']);
      expect(uploadFiles).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({ folder: 'establishments', makePublic: true }),
      );
    });

    it('a shop with room for exactly the photos sent takes them, up to the cap', async () => {
      const held = photos(ESTABLISHMENT_IMAGES_MAX - 1);
      await establishments.updateOne({ _id: active }, { $set: { images: held } });

      const answer = await send('PATCH', shopPath, image());

      expect(answer.status).toBe(200);
      expect((await stored(active))['images']).toEqual([...held, 'https://cdn.test/new.jpg']);
    });

    it('a shop filled by another upload meanwhile refuses, keeps its photos and releases the new files', async () => {
      const filled = photos(ESTABLISHMENT_IMAGES_MAX);
      uploadFiles.mockImplementationOnce(async () => {
        // The other upload lands between the room check and this write.
        await establishments.updateOne({ _id: active }, { $set: { images: filled } });
        return [{ downloadURL: 'https://cdn.test/new.jpg' }];
      });

      const answer = await send('PATCH', shopPath, image());

      expect(answer.status).toBe(409);
      expect(answer.body['code']).toBe('ESTABLISHMENT_PHOTOS_LIMIT_REACHED');
      expect((await stored(active))['images']).toEqual(filled);
      expect(deleteFiles).toHaveBeenCalledWith(['https://cdn.test/new.jpg']);
    });

    it('a field sent is stored and answered, the others kept', async () => {
      const answer = await send('PATCH', shopPath, { name: 'Boulangerie du Lac' });

      expect(answer.status).toBe(200);
      expect((answer.body['data'] as Json)['name']).toBe('Boulangerie du Lac');
      const doc = await stored(active);
      expect(doc['name']).toBe('Boulangerie du Lac');
      untouched(doc);
    });

    it(`photos past ${ESTABLISHMENT_IMAGES_MAX} are refused before any upload, and the shop keeps its own`, async () => {
      await establishments.updateOne(
        { _id: active },
        { $set: { images: photos(ESTABLISHMENT_IMAGES_MAX) } },
      );

      const answer = await send('PATCH', shopPath, image());

      expect(answer.status).toBe(409);
      expect(answer.body['code']).toBe('ESTABLISHMENT_PHOTOS_LIMIT_REACHED');
      expect(uploadFiles).not.toHaveBeenCalled();
      expect((await stored(active))['images']).toEqual(photos(ESTABLISHMENT_IMAGES_MAX));
    });

    it('a list of photos sent as text is refused: photos change only by upload or removal', async () => {
      const answer = await send('PATCH', shopPath, { images: ['https://elsewhere.test/x.jpg'] });

      expect(answer.status).toBe(400);
      expect((await stored(active))['images']).toEqual([PHOTO]);
    });

    it('DELETE /:id/images removes the one photo named, and answers the shop', async () => {
      await establishments.updateOne({ _id: active }, { $set: { images: photos(3) } });
      const path = `${shopPath}/images?url=${encodeURIComponent(photos(3)[1] ?? '')}`;

      caller = OWNER;
      const res = await fetch(`${base}${path}`, { method: 'DELETE' });
      expect(res.status).toBe(200);
      await assertFetchContract('DELETE', `${shopPath}/images`, res);
      const answer = ((await res.json()) as Json)['data'] as Json;

      const kept = [photos(3)[0], photos(3)[2]];
      expect((await stored(active))['images']).toEqual(kept);
      expect(answer['images']).toEqual(kept);
      expect(deleteFile).toHaveBeenCalledTimes(1);
      expect(deleteFile).toHaveBeenCalledWith(photos(3)[1]);
    });

    it('DELETE /:id/images still answers 200 when the stored file cannot be deleted', async () => {
      deleteFile.mockRejectedValueOnce(new Error('storage down'));

      const answer = await send('DELETE', `${shopPath}/images?url=${encodeURIComponent(PHOTO)}`);

      expect(answer.status).toBe(200);
      expect((answer.body['data'] as Json)['images']).toEqual([]);
      expect((await stored(active))['images']).toEqual([]);
      expect(deleteFile).toHaveBeenCalledWith(PHOTO);
    });

    it.each<[string, Caller, number]>([
      ['another merchant', as(UserRole.MERCHANT, otherMerchant), 403],
      ["another shop's location manager", as(UserRole.LOCATION_MANAGER, undefined, theirs), 403],
      ['a consumer', as(UserRole.CONSUMER), 403],
    ])('DELETE /:id/images refused to %s deletes no stored file', async (_who, who, status) => {
      caller = who;
      const res = await fetch(`${base}${shopPath}/images?url=${encodeURIComponent(PHOTO)}`, {
        method: 'DELETE',
      });

      expect(res.status).toBe(status);
      expect((await stored(active))['images']).toEqual([PHOTO]);
      expect(deleteFile).not.toHaveBeenCalled();
    });

    it('DELETE /:id/images for a photo of another shop deletes no stored file', async () => {
      await establishments.updateOne(
        { _id: theirs },
        { $set: { images: ['https://cdn.test/theirs.jpg'] } },
      );

      const answer = await send(
        'DELETE',
        `${shopPath}/images?url=${encodeURIComponent('https://cdn.test/theirs.jpg')}`,
      );

      expect(answer.status).toBe(200);
      expect(deleteFile).not.toHaveBeenCalled();
      expect((await stored(theirs))['images']).toEqual(['https://cdn.test/theirs.jpg']);
    });

    it('DELETE /:id/images for a photo the shop does not have changes nothing', async () => {
      const answer = await send(
        'DELETE',
        `${shopPath}/images?url=${encodeURIComponent('https://cdn.test/other.jpg')}`,
      );

      expect(answer.status).toBe(200);
      expect((await stored(active))['images']).toEqual([PHOTO]);
      expect(deleteFile).not.toHaveBeenCalled();
    });

    it('DELETE /:id/images without a photo address is refused', async () => {
      const answer = await send('DELETE', `${shopPath}/images`);

      expect(answer.status).toBe(400);
      expect((await stored(active))['images']).toEqual([PHOTO]);
      expect(deleteFile).not.toHaveBeenCalled();
    });

    it('legal details sent replace only themselves: the documents and the other details stay', async () => {
      await establishments.updateOne(
        { _id: active },
        {
          $set: {
            'legalDocuments.siret': 'SIRET-1',
            'legalDocuments.vatNumber': 'TN-OLD',
            'legalDocuments.businessLicenseMetadata': { verified: true },
          },
        },
      );

      const answer = await send('PATCH', shopPath, {
        legalDocuments: { vatNumber: 'TN-NEW', license: null },
      });

      expect(answer.status).toBe(200);
      expect((await stored(active))['legalDocuments']).toEqual({
        businessLicenseUrl: 'https://storage.test/licence.pdf',
        businessLicenseMetadata: { verified: true },
        siret: 'SIRET-1',
        vatNumber: 'TN-NEW',
      });
    });

    it('a legal detail sent as null removes that one detail', async () => {
      await establishments.updateOne({ _id: active }, { $set: { 'legalDocuments.siret': 'X' } });

      expect((await send('PATCH', shopPath, { legalDocuments: { siret: null } })).status).toBe(200);

      const legal = (await stored(active))['legalDocuments'] as Json;
      expect(legal).not.toHaveProperty('siret');
      expect(legal['businessLicenseUrl']).toBe('https://storage.test/licence.pdf');
    });

    it('legalDocuments: null is refused, and the documents stay', async () => {
      const answer = await send('PATCH', shopPath, { legalDocuments: null });

      expect(answer.status).toBe(400);
      untouched(await stored(active));
    });

    it('the place id is not part of a shop edit: refused, and the stored one stays', async () => {
      await establishments.updateOne({ _id: active }, { $set: { googlePlaceId: 'ChIJ-own' } });

      const answer = await send('PATCH', shopPath, { googlePlaceId: 'ChIJ-someone-else' });

      expect(answer.status).toBe(400);
      expect((await stored(active))['googlePlaceId']).toBe('ChIJ-own');
    });
  });

  // The web puts the answer of an edit in place as the merchant's shop.
  describe('PATCH /:id answers the shop as GET /establishments/my-establishment sends it', () => {
    const INTERNAL = ['ownerId', 'owner', 'isActive', 'isDeleted', 'totalOffers', 'createdAt'];

    it.each<[string, () => Json | FormData]>([
      ['an edit of its settings', () => ({ description: 'Pain au levain.' })],
      ['new photos', image],
    ])('%s: the documented shop, the same row the dashboard lists', async (_what, body) => {
      const path = `/establishments/${active.toHexString()}`;
      caller = OWNER;
      const sent = body();
      const res = await fetch(`${base}${path}`, {
        method: 'PATCH',
        body: sent instanceof FormData ? sent : JSON.stringify(sent),
        ...(sent instanceof FormData ? {} : { headers: { 'content-type': 'application/json' } }),
      });
      expect(res.status).toBe(200);
      await assertFetchContract('PATCH', path, res);
      const answered = ((await res.json()) as Json)['data'] as Json;

      const listed = (
        ((await (await fetch(`${base}/establishments/my-establishment`)).json()) as Json)[
          'data'
        ] as Json[]
      ).find(row => row['_id'] === active.toHexString());

      expect(answered).toEqual(listed);
      expect(answered['ordersState']).toMatchObject({ paused: false, canPause: true });
      for (const field of INTERNAL) {
        expect(answered).not.toHaveProperty(field);
      }
    });
  });
});
