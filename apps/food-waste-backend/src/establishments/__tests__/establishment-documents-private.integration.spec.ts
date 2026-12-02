/**
 * Legal documents (licences, insurance, tax certificate, the owner's identity
 * document) are private, over real HTTP against a real MongoDB, through the
 * real storage service and the Supabase client it builds.
 *
 * `POST /establishments/:id/documents` asked the storage service for a
 * private file (`makePublic: false`), which it ignored: every document landed
 * in the PUBLIC bucket and its public URL was stored on the establishment, so
 * anyone holding the link read the owner's identity document. Now the file
 * goes to the private bucket (`SUPABASE_PRIVATE_BUCKET`), the establishment
 * keeps its object path, and `GET /establishments/:id/documents/:type/url`
 * answers a short-lived signed URL to exactly those who see the documents on
 * `GET /establishments/:id`: owner, administrator, moderator, and the location
 * manager assigned to it. Only a private path of the establishment's own
 * folder is ever signed, and the signed URL is never logged.
 *
 * Stubbed: sign-in (the caller is set per test), the cache and events, and
 * Supabase's storage API itself (requests to the project host are answered
 * here and kept).
 *
 *   docker compose up -d mongodb mongo-init
 *   pnpm --filter @foodwaste/backend test:db:local <this file>
 */
import { DocumentType, UserRole } from '@foodwaste/shared';
import {
  Logger,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import mongoose, { Collection, Connection, Types } from 'mongoose';

import { assertFetchContract } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { TEST_SUPABASE_URL, ownStorageUrl } from '../../../test/helpers/own-storage';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { RegexSecurityUtil } from '../../common/utils/regex-security.util';
import { EstablishmentsController } from '../establishments.controller';
import { EstablishmentsService } from '../establishments.service';
import {
  Establishment,
  EstablishmentSchema,
  EstablishmentStatus,
} from '../schemas/establishment.schema';
import {
  DOCUMENT_LINK_TTL_SECONDS,
  isEstablishmentDocumentPath,
} from '../utils/establishment-document-path.util';

const MONGO_URI = requireMongoTestUri();
const PRIVATE_BUCKET = 'tftw-private';
const TOKEN = 'signed-token-abc123';

type Json = Record<string, unknown>;

interface Caller {
  userId: string;
  role: UserRole;
  assignedEstablishmentId?: string;
}

interface StorageRequest {
  url: string;
  method: string;
  body: Buffer;
}

function urlOf(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') {
    return input;
  }
  return input instanceof URL ? input.href : input.url;
}

function bodyOf(body: unknown): Buffer {
  if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
    return Buffer.from(body);
  }
  return typeof body === 'string' ? Buffer.from(body) : Buffer.alloc(0);
}

const CONFIG: Record<string, string> = {
  SUPABASE_URL: TEST_SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
  SUPABASE_STORAGE_BUCKET: 'uploads',
  SUPABASE_PRIVATE_BUCKET: PRIVATE_BUCKET,
};

describe('Legal documents are private (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let app: INestApplication;
  let base: string;
  let caller: Caller;
  let establishments: Collection;
  const storageRequests: StorageRequest[] = [];
  const storedAtDelete: Json[] = [];
  let failDeletes = false;
  let emit: jest.Mock;
  let service: EstablishmentsService;

  /** Private object paths whose sign request answers "Object not found", as Supabase does. */
  const missingObjects = new Set<string>();
  const realFetch = global.fetch;
  const logged: string[] = [];

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { email: 'caller@test.tn', ...caller };
      return true;
    },
  };

  const owner = new Types.ObjectId();
  const otherMerchant = new Types.ObjectId();
  const active = new Types.ObjectId();
  const pending = new Types.ObjectId();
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

  const pathIn = (id: Types.ObjectId, name = 'licence_1700000000000_ab12.pdf'): string =>
    `establishments/${id.toHexString()}/documents/${name}`;

  /** Each shop's additional documents, by shop: one private, one legacy public URL. */
  const extras = new Map<string, Types.ObjectId>();
  const extraOf = (id: Types.ObjectId, kind = 'private'): Types.ObjectId => {
    const key = `${id.toHexString()}:${kind}`;
    const known = extras.get(key) ?? new Types.ObjectId();
    extras.set(key, known);
    return known;
  };
  const legacyExtraOf = (id: Types.ObjectId): Types.ObjectId => extraOf(id, 'legacy');

  /** Supabase's storage API answers here; every other request goes out as usual. */
  function answerStorageApi(): void {
    jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = urlOf(input);
      if (!url.startsWith(TEST_SUPABASE_URL)) {
        const res = await realFetch(input, init);
        return res;
      }
      const method = init?.method ?? 'GET';
      storageRequests.push({ url, method, body: bodyOf(init?.body) });
      const json = (body: unknown, status = 200): Response =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' },
        });
      if (method === 'DELETE') {
        // What the database holds when the old object is removed.
        storedAtDelete.push(
          (await establishments.findOne({ _id: active }))?.['legalDocuments'] as Json,
        );
        return failDeletes
          ? json({ statusCode: '500', error: 'internal', message: 'storage down' }, 500)
          : json([]);
      }
      const signed = url.split('/storage/v1/object/sign/')[1];
      if (signed !== undefined && missingObjects.has(signed.slice(PRIVATE_BUCKET.length + 1))) {
        return json({ statusCode: '404', error: 'not_found', message: 'Object not found' }, 400);
      }
      if (signed !== undefined) {
        return json({ signedURL: `/object/sign/${signed}?token=${TOKEN}` });
      }
      if (url.includes('/storage/v1/bucket/')) {
        return json({ id: PRIVATE_BUCKET, public: false });
      }
      return json({ Id: 'object-id', Key: url.split('/storage/v1/object/')[1] ?? '' });
    });
  }

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `establishment_documents_private_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    const establishmentModel = connection.model(Establishment.name, EstablishmentSchema);
    // Built before any test: `collMod` is refused while an index build runs on
    // the collection, which the full suite's load made long enough to hit.
    await establishmentModel.init();
    establishments = establishmentModel.collection;

    service = Object.create(EstablishmentsService.prototype) as EstablishmentsService;
    emit = jest.fn();
    Object.assign(service, {
      establishmentModel,
      regexUtil: new RegexSecurityUtil(),
      cacheService: { del: jest.fn().mockResolvedValue(undefined) },
      eventEmitter: { emit },
      logger: { log: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() },
    });

    const moduleRef = await Test.createTestingModule({
      controllers: [EstablishmentsController],
      providers: [
        { provide: EstablishmentsService, useValue: service },
        SupabaseStorageService,
        {
          provide: ConfigService,
          useValue: { get: (key: string, fallback?: unknown) => CONFIG[key] ?? fallback },
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(signedIn)
      .compile();

    answerStorageApi();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  }, 60_000);

  afterAll(async () => {
    jest.restoreAllMocks();
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    // Set again per test: the shared jest config restores every spy before each.
    answerStorageApi();
    storageRequests.length = 0;
    storedAtDelete.length = 0;
    failDeletes = false;
    missingObjects.clear();
    Object.assign(service, { cacheService: { del: jest.fn().mockResolvedValue(undefined) } });
    logged.length = 0;
    for (const level of ['log', 'error', 'warn', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(' '));
      });
    }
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
      address: {
        street: '1 Rue de Marseille',
        city: 'Tunis',
        postalCode: '1000',
        country: 'TN',
        coordinates: { type: 'Point', coordinates: [10.18, 36.8] },
      },
      legalDocuments: {
        businessLicenseUrl: pathIn(_id),
        // Not moved yet: the release step moves it.
        foodSafetyLicenseUrl: ownStorageUrl(pathIn(_id, 'food_1_cd.pdf')),
        // Another establishment's document, written by hand.
        insuranceDocumentUrl: pathIn(theirs, 'insurance_1_ef.pdf'),
        taxCertificateUrl: `${pathIn(_id, '')}../../${theirs.toHexString()}/documents/tax.pdf`,
        additionalDocuments: [
          { _id: extraOf(_id), type: 'Lease', url: pathIn(_id, 'lease_1_aa.pdf') },
          // Not moved yet.
          { _id: legacyExtraOf(_id), type: 'Old', url: ownStorageUrl(pathIn(_id, 'old_1_bb.pdf')) },
        ],
      },
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await establishments.insertMany([
      shop(active, owner, EstablishmentStatus.ACTIVE),
      shop(pending, owner, EstablishmentStatus.PENDING),
      shop(theirs, otherMerchant, EstablishmentStatus.ACTIVE),
    ] as never[]);
  });

  async function read(res: Response): Promise<{ status: number; json: Json }> {
    const text = await res.text();
    return { status: res.status, json: (text ? JSON.parse(text) : {}) as Json };
  }

  async function link(
    id: Types.ObjectId,
    type: string,
    who: Caller,
    documentId?: string,
  ): Promise<{ status: number; json: Json }> {
    caller = who;
    const path = `/establishments/${id.toHexString()}/documents/${type}/url`;
    const query = documentId === undefined ? '' : `?documentId=${documentId}`;
    const res = await fetch(`${base}${path}${query}`);
    if (res.status === 200) {
      await assertFetchContract('GET', path, res);
    }
    const reply = await read(res);
    return reply;
  }

  // ── upload ────────────────────────────────────────────────────────────────

  it('stores an uploaded document in the private bucket and keeps its path, never a URL', async () => {
    caller = as(UserRole.MERCHANT, owner);
    const form = new FormData();
    form.append('documentType', DocumentType.OWNER_ID_DOCUMENT);
    form.append(
      'document',
      new Blob(['%PDF-1.4\n%test\n'], { type: 'application/pdf' }),
      'carte identite.pdf',
    );

    const res = await fetch(`${base}/establishments/${active.toHexString()}/documents`, {
      method: 'POST',
      body: form,
    });
    const reply = await read(res);

    expect(reply.status).toBe(201);
    const uploads = storageRequests.filter(r => r.method === 'POST');
    expect(uploads).toHaveLength(1);
    const folder = `${TEST_SUPABASE_URL}/storage/v1/object/${PRIVATE_BUCKET}/establishments/${active.toHexString()}/documents/`;
    expect(uploads[0]?.url.startsWith(folder)).toBe(true);
    expect(uploads[0]?.body.toString()).toContain('%PDF-1.4');

    const doc = await establishments.findOne({ _id: active });
    const stored = (doc?.['legalDocuments'] as Json)['ownerIdDocumentUrl'] as string;
    expect(stored).toMatch(
      new RegExp(
        `^establishments/${active.toHexString()}/documents/carte_identite_\\d+_[0-9a-f]+\\.pdf$`,
      ),
    );
    const document = (reply.json['data'] as Json)['document'] as Json;
    expect(document['path']).toBe(stored);
    expect(document).not.toHaveProperty('url');
    expect(JSON.stringify(reply.json)).not.toContain('/object/public/');
    // Its event names the stored path, not a URL.
    const event = emit.mock.calls.find(([name]) => name === 'establishment.document.uploaded');
    expect(event?.[1]).toMatchObject({ documentPath: stored });
    expect(event?.[1]).not.toHaveProperty('documentUrl');
  });

  // ── replaced or removed: the old private object goes ──────────────────────

  async function upload(
    type: DocumentType,
    notes?: string,
  ): Promise<{ status: number; json: Json }> {
    const form = new FormData();
    form.append('documentType', type);
    if (notes !== undefined) {
      form.append('notes', notes);
    }
    form.append('document', new Blob(['%PDF-1.4\n%new\n'], { type: 'application/pdf' }), 'new.pdf');
    const res = await fetch(`${base}/establishments/${active.toHexString()}/documents`, {
      method: 'POST',
      body: form,
    });
    const reply = await read(res);
    return reply;
  }

  async function remove(type: string): Promise<{ status: number; json: Json }> {
    const res = await fetch(`${base}/establishments/${active.toHexString()}/documents/${type}`, {
      method: 'DELETE',
    });
    const reply = await read(res);
    return reply;
  }

  /** The object paths each storage delete asked the private bucket to remove. */
  function privateDeletes(): string[][] {
    return storageRequests
      .filter(r => r.method === 'DELETE')
      .map(r => {
        expect(r.url).toBe(`${TEST_SUPABASE_URL}/storage/v1/object/${PRIVATE_BUCKET}`);
        return (JSON.parse(r.body.toString()) as { prefixes: string[] }).prefixes;
      });
  }

  it('a replaced document: its old private object is deleted once the new path is stored', async () => {
    caller = as(UserRole.MERCHANT, owner);

    const reply = await upload(DocumentType.BUSINESS_LICENSE);

    expect(reply.status).toBe(201);
    const stored = (reply.json['data'] as Json)['document'] as Json;
    expect(privateDeletes()).toEqual([[pathIn(active)]]);
    // Deleted after the write: the establishment already held the new path.
    expect(storedAtDelete[0]?.['businessLicenseUrl']).toBe(stored['path']);
  });

  it.each<[string, DocumentType]>([
    ['a legacy public URL (the release step moves it)', DocumentType.FOOD_SAFETY_LICENSE],
    ["another establishment's path written by hand", DocumentType.INSURANCE_DOCUMENT],
    ['nothing stored before', DocumentType.OWNER_ID_DOCUMENT],
  ])('replacing %s deletes nothing', async (_label, type) => {
    caller = as(UserRole.MERCHANT, owner);

    const reply = await upload(type);

    expect(reply.status).toBe(201);
    expect(privateDeletes()).toEqual([]);
  });

  it('an added additional document deletes nothing and can be opened by its id', async () => {
    caller = as(UserRole.MERCHANT, owner);

    const reply = await upload(DocumentType.ADDITIONAL, 'Lease renewal');

    expect(reply.status).toBe(201);
    expect(privateDeletes()).toEqual([]);
    const doc = await establishments.findOne({ _id: active });
    const added = ((doc?.['legalDocuments'] as Json)['additionalDocuments'] as Json[])[2];
    expect(added).toMatchObject({
      type: 'Lease renewal',
      url: ((reply.json['data'] as Json)['document'] as Json)['path'],
    });
    const id = (added?.['_id'] as Types.ObjectId).toHexString();
    const opened = await link(active, DocumentType.ADDITIONAL, as(UserRole.ADMIN), id);
    expect(opened.status).toBe(200);
  });

  it('a removed document: its private object is deleted once the field is cleared', async () => {
    caller = as(UserRole.MERCHANT, owner);

    const reply = await remove(DocumentType.BUSINESS_LICENSE);

    expect(reply.status).toBe(200);
    expect(privateDeletes()).toEqual([[pathIn(active)]]);
    expect(storedAtDelete[0]).not.toHaveProperty('businessLicenseUrl');
  });

  it('removing a legacy public URL deletes nothing from the private bucket', async () => {
    caller = as(UserRole.ADMIN);

    const reply = await remove(DocumentType.FOOD_SAFETY_LICENSE);

    expect(reply.status).toBe(200);
    expect(privateDeletes()).toEqual([]);
  });

  it('a failed delete is only logged: the write stands, and no signed URL reaches the log', async () => {
    caller = as(UserRole.MERCHANT, owner);
    failDeletes = true;

    const replaced = await upload(DocumentType.BUSINESS_LICENSE);
    const removed = await remove(DocumentType.BUSINESS_LICENSE);

    expect(replaced.status).toBe(201);
    expect(removed.status).toBe(200);
    expect(privateDeletes()).toHaveLength(2);
    const doc = await establishments.findOne({ _id: active });
    expect(doc?.['legalDocuments']).not.toHaveProperty('businessLicenseUrl');
    const log = logged.join('\n');
    expect(log).toContain(pathIn(active));
    expect(log).not.toContain('/object/sign/');
    expect(log).not.toContain('token=');
  });

  it('a refused removal deletes nothing', async () => {
    caller = as(UserRole.MERCHANT, otherMerchant);

    const reply = await remove(DocumentType.BUSINESS_LICENSE);

    expect(reply.status).toBe(403);
    expect(privateDeletes()).toEqual([]);
  });

  // ── who may open a document ──────────────────────────────────────────────

  it.each<[string, Caller]>([
    ['its owner', as(UserRole.MERCHANT, owner)],
    ['an admin', as(UserRole.ADMIN)],
    ['a moderator', as(UserRole.MODERATOR)],
    ['its location manager', as(UserRole.LOCATION_MANAGER, undefined, active)],
  ])('%s gets a short-lived signed link to the private object', async (_who, who) => {
    const reply = await link(active, DocumentType.BUSINESS_LICENSE, who);

    expect(reply.status).toBe(200);
    expect(reply.json['data']).toEqual({
      url: `${TEST_SUPABASE_URL}/storage/v1/object/sign/${PRIVATE_BUCKET}/${pathIn(active)}?token=${TOKEN}`,
      expiresInSeconds: DOCUMENT_LINK_TTL_SECONDS,
    });
    const signs = storageRequests.filter(r => r.url.includes('/object/sign/'));
    expect(signs).toHaveLength(1);
    expect(JSON.parse(signs[0]?.body.toString() ?? '{}')).toEqual({
      expiresIn: DOCUMENT_LINK_TTL_SECONDS,
    });
    // A signed URL is a bearer credential to the document.
    expect(logged.join('\n')).not.toContain(TOKEN);
  });

  it.each<[string, Caller]>([
    ['a consumer', as(UserRole.CONSUMER)],
    ['a driver', as(UserRole.DRIVER)],
    ['another merchant', as(UserRole.MERCHANT, otherMerchant)],
    ["another shop's location manager", as(UserRole.LOCATION_MANAGER, undefined, theirs)],
  ])('%s is refused (403) and nothing is signed', async (_who, who) => {
    const reply = await link(active, DocumentType.BUSINESS_LICENSE, who);

    expect(reply.status).toBe(403);
    expect(reply.json['code']).toBe('ESTABLISHMENT_NOT_YOURS');
    expect(storageRequests).toHaveLength(0);
  });

  it('answers an outsider about a never-approved establishment as about an unknown id', async () => {
    const hidden = await link(pending, DocumentType.BUSINESS_LICENSE, as(UserRole.CONSUMER));
    const unknown = await link(
      new Types.ObjectId(),
      DocumentType.BUSINESS_LICENSE,
      as(UserRole.CONSUMER),
    );

    const answer = (r: { status: number; json: Json }) => ({
      status: r.status,
      code: r.json['code'],
      message: r.json['message'],
    });
    expect(answer(hidden)).toEqual(answer(unknown));
    expect(hidden.status).toBe(404);
    expect(storageRequests).toHaveLength(0);
  });

  it.each<[string, string]>([
    ['a legacy public URL not moved yet', DocumentType.FOOD_SAFETY_LICENSE],
    ["another establishment's document", DocumentType.INSURANCE_DOCUMENT],
    ['a path that climbs out of its folder', DocumentType.TAX_CERTIFICATE],
    ['no document stored', DocumentType.OWNER_ID_DOCUMENT],
  ])('never signs %s: 404 FILE_NOT_FOUND', async (_label, type) => {
    const reply = await link(active, type, as(UserRole.ADMIN));

    expect(reply.status).toBe(404);
    expect(reply.json['code']).toBe('FILE_NOT_FOUND');
    expect(storageRequests).toHaveLength(0);
  });

  it.each<[string, string, string | undefined, string]>([
    [
      'an additional document without its id',
      DocumentType.ADDITIONAL,
      undefined,
      'DOCUMENT_ID_REQUIRED',
    ],
    ['an additional document with a malformed id', DocumentType.ADDITIONAL, 'lease', 'INVALID_ID'],
    ['an unknown type', 'passport', undefined, 'DOCUMENT_TYPE_INVALID'],
    ['a prototype key', '__proto__', undefined, 'DOCUMENT_TYPE_INVALID'],
  ])('refuses %s with 400', async (_label, type, documentId, code) => {
    const reply = await link(active, type, as(UserRole.ADMIN), documentId);

    expect(reply.status).toBe(400);
    expect(reply.json['code']).toBe(code);
    expect(storageRequests).toHaveLength(0);
  });

  // ── additional documents, by id ──────────────────────────────────────────

  it.each<[string, Caller]>([
    ['its owner', as(UserRole.MERCHANT, owner)],
    ['an admin', as(UserRole.ADMIN)],
    ['a moderator', as(UserRole.MODERATOR)],
    ['its location manager', as(UserRole.LOCATION_MANAGER, undefined, active)],
  ])('%s opens an additional document by its id', async (_who, who) => {
    const reply = await link(active, DocumentType.ADDITIONAL, who, extraOf(active).toHexString());

    expect(reply.status).toBe(200);
    expect(reply.json['data']).toEqual({
      url: `${TEST_SUPABASE_URL}/storage/v1/object/sign/${PRIVATE_BUCKET}/${pathIn(active, 'lease_1_aa.pdf')}?token=${TOKEN}`,
      expiresInSeconds: DOCUMENT_LINK_TTL_SECONDS,
    });
    expect(logged.join('\n')).not.toContain(TOKEN);
  });

  it('accepts the id in capitals, as the id check does', async () => {
    const id = extraOf(active).toHexString().toUpperCase();

    const reply = await link(active, DocumentType.ADDITIONAL, as(UserRole.ADMIN), id);

    expect(reply.status).toBe(200);
  });

  it.each<[string, Caller]>([
    ['a consumer', as(UserRole.CONSUMER)],
    ['another merchant', as(UserRole.MERCHANT, otherMerchant)],
    ["another shop's location manager", as(UserRole.LOCATION_MANAGER, undefined, theirs)],
  ])('%s is refused an additional document (403), nothing signed', async (_who, who) => {
    const reply = await link(active, DocumentType.ADDITIONAL, who, extraOf(active).toHexString());

    expect(reply.status).toBe(403);
    expect(reply.json['code']).toBe('ESTABLISHMENT_NOT_YOURS');
    expect(storageRequests).toHaveLength(0);
  });

  it.each<[string, () => Types.ObjectId]>([
    ['an unknown id', () => new Types.ObjectId()],
    ["another establishment's additional document", () => extraOf(theirs)],
    ['a legacy public URL not moved yet', () => legacyExtraOf(active)],
  ])('never signs %s: 404 FILE_NOT_FOUND', async (_label, idOf) => {
    const reply = await link(
      active,
      DocumentType.ADDITIONAL,
      as(UserRole.ADMIN),
      idOf().toHexString(),
    );

    expect(reply.status).toBe(404);
    expect(reply.json['code']).toBe('FILE_NOT_FOUND');
    expect(storageRequests).toHaveLength(0);
  });

  it('a document id beside a single-document type opens that type, never the additional file', async () => {
    const reply = await link(
      active,
      DocumentType.BUSINESS_LICENSE,
      as(UserRole.ADMIN),
      extraOf(active).toHexString(),
    );

    expect(reply.status).toBe(200);
    expect((reply.json['data'] as Json)['url']).toContain(`/${pathIn(active)}?`);
  });
  // ── failures and races around the write ──────────────────────────────────

  /** The private object paths each storage upload stored, in order. */
  function privateUploads(): string[] {
    const prefix = `${TEST_SUPABASE_URL}/storage/v1/object/${PRIVATE_BUCKET}/`;
    return storageRequests
      .filter(r => r.method === 'POST' && r.url.startsWith(prefix))
      .map(r => decodeURIComponent(r.url.slice(prefix.length)));
  }

  const database = () => {
    if (!connection.db) {
      throw new Error('no db');
    }
    return connection.db;
  };

  it('a database write that fails after the upload deletes the new private object, and logs no signed URL', async () => {
    caller = as(UserRole.MERCHANT, owner);
    // Any write that leaves an identity document on a shop is refused by the database.
    await database().command({
      collMod: 'establishments',
      validator: { 'legalDocuments.ownerIdDocumentUrl': { $exists: false } },
    });
    try {
      const reply = await upload(DocumentType.OWNER_ID_DOCUMENT);

      expect(reply.status).toBe(500);
    } finally {
      await database().command({ collMod: 'establishments', validator: {} });
    }
    const stored = privateUploads();
    expect(stored).toHaveLength(1);
    expect(privateDeletes()).toEqual([[stored[0]]]);
    const doc = await establishments.findOne({ _id: active });
    expect(doc?.['legalDocuments']).not.toHaveProperty('ownerIdDocumentUrl');
    const log = logged.join('\n');
    expect(log).toContain(stored[0]);
    expect(log).not.toContain('/object/sign/');
    expect(log).not.toContain('token=');
  });

  it.each<[string, () => Promise<{ status: number; json: Json }>, number]>([
    [
      'a replaced document',
      async () => {
        const r = await upload(DocumentType.BUSINESS_LICENSE);
        return r;
      },
      201,
    ],
    [
      'a removed document',
      async () => {
        const r = await remove(DocumentType.BUSINESS_LICENSE);
        return r;
      },
      200,
    ],
  ])(
    '%s: a cache delete that throws after the save neither fails the request nor keeps the old object',
    async (_label, write, status) => {
      caller = as(UserRole.MERCHANT, owner);
      Object.assign(service, {
        cacheService: { del: jest.fn().mockRejectedValue(new Error('redis down')) },
      });

      const reply = await write();

      expect(reply.status).toBe(status);
      expect(privateDeletes()).toEqual([[pathIn(active)]]);
      const { warn } = (service as unknown as { logger: { warn: jest.Mock } }).logger;
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('redis down'));
    },
  );

  /**
   * Another session writes the same document field right after each of this
   * request's reads, one value per read: what a second upload or removal
   * landing in the gap does.
   */
  function writeMeanwhile(values: string[]): void {
    const read = service.findById.bind(service);
    let next = 0;
    jest.spyOn(service, 'findById').mockImplementation(async (id: string) => {
      const found = await read(id);
      const value = values[next++];
      if (value !== undefined) {
        await establishments.updateOne(
          { _id: active },
          { $set: { 'legalDocuments.businessLicenseUrl': value } },
        );
      }
      return found;
    });
  }

  it('an upload racing another write retries once on what it then finds, and releases only that', async () => {
    caller = as(UserRole.MERCHANT, owner);
    const theirsMeanwhile = pathIn(active, 'licence_2_meanwhile.pdf');
    writeMeanwhile([theirsMeanwhile]);

    const reply = await upload(DocumentType.BUSINESS_LICENSE);

    expect(reply.status).toBe(201);
    const ours = privateUploads()[0];
    const doc = await establishments.findOne({ _id: active });
    expect((doc?.['legalDocuments'] as Json)['businessLicenseUrl']).toBe(ours);
    // The object it replaced is the one it found on the retry, never the first read.
    expect(privateDeletes()).toEqual([[theirsMeanwhile]]);
  });

  it('an upload that loses twice answers 409, deletes its own new object and nothing held', async () => {
    caller = as(UserRole.MERCHANT, owner);
    const second = pathIn(active, 'licence_3_meanwhile.pdf');
    writeMeanwhile([pathIn(active, 'licence_2_meanwhile.pdf'), second]);

    const reply = await upload(DocumentType.BUSINESS_LICENSE);

    expect(reply.status).toBe(409);
    expect(reply.json['code']).toBe('DOCUMENT_CHANGED_MEANWHILE');
    const doc = await establishments.findOne({ _id: active });
    expect((doc?.['legalDocuments'] as Json)['businessLicenseUrl']).toBe(second);
    expect(privateDeletes()).toEqual([[privateUploads()[0]]]);
  });

  it('a removal racing an upload clears what it then finds, and never deletes a path still held', async () => {
    caller = as(UserRole.MERCHANT, owner);
    const uploadedMeanwhile = pathIn(active, 'licence_2_meanwhile.pdf');
    writeMeanwhile([uploadedMeanwhile]);

    const reply = await remove(DocumentType.BUSINESS_LICENSE);

    expect(reply.status).toBe(200);
    const doc = await establishments.findOne({ _id: active });
    expect(doc?.['legalDocuments']).not.toHaveProperty('businessLicenseUrl');
    expect(privateDeletes()).toEqual([[uploadedMeanwhile]]);
  });

  it('a removal that loses twice answers 409 and deletes nothing', async () => {
    caller = as(UserRole.MERCHANT, owner);
    const second = pathIn(active, 'licence_3_meanwhile.pdf');
    writeMeanwhile([pathIn(active, 'licence_2_meanwhile.pdf'), second]);

    const reply = await remove(DocumentType.BUSINESS_LICENSE);

    expect(reply.status).toBe(409);
    expect(reply.json['code']).toBe('DOCUMENT_CHANGED_MEANWHILE');
    const doc = await establishments.findOne({ _id: active });
    expect((doc?.['legalDocuments'] as Json)['businessLicenseUrl']).toBe(second);
    expect(privateDeletes()).toEqual([]);
  });

  it('a stored path whose object is missing from the private bucket answers 404 FILE_NOT_FOUND', async () => {
    missingObjects.add(pathIn(active));

    const reply = await link(active, DocumentType.BUSINESS_LICENSE, as(UserRole.ADMIN));

    expect(reply.status).toBe(404);
    expect(reply.json['code']).toBe('FILE_NOT_FOUND');
  });

  it.each([['licence.p d+f'], ['scan.PDF%00'], ['dossier.p-d_f'], ['identite.']])(
    'a file named %j is stored under a path the document check accepts',
    async name => {
      caller = as(UserRole.MERCHANT, owner);
      const form = new FormData();
      form.append('documentType', DocumentType.TAX_CERTIFICATE);
      form.append('document', new Blob(['%PDF-1.4\n'], { type: 'application/pdf' }), name);

      const res = await fetch(`${base}/establishments/${active.toHexString()}/documents`, {
        method: 'POST',
        body: form,
      });

      expect(res.status).toBe(201);
      const doc = await establishments.findOne({ _id: active });
      const stored = (doc?.['legalDocuments'] as Json)['taxCertificateUrl'];
      expect(isEstablishmentDocumentPath(active.toHexString(), stored)).toBe(true);
      expect(privateUploads()).toEqual([stored]);
      const opened = await link(active, DocumentType.TAX_CERTIFICATE, as(UserRole.ADMIN));
      expect(opened.status).toBe(200);
    },
  );
});
