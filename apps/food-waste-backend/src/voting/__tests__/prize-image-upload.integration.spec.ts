/**
 * Prize images live in our own Supabase storage, against a real MongoDB
 * replica set, over HTTP.
 *
 * `POST /voting/admin/prize-images` takes one image, stores it resized to the
 * prize thumbnail as WebP under `prizes/` in our public bucket, and answers its
 * public URL. A season accepts a prize `imageUrl` only when it is such a URL:
 * our exact project host and our bucket. Pasted links (Cloudinary, Google
 * Storage, another Supabase project, a look-alike host, http, another bucket)
 * are refused with VALIDATION_FORMAT on the field, and nothing is stored.
 *
 * Real: VotingAdminController, PrizeImageAdminController, VotingService,
 * SupabaseStorageService and the Supabase client it builds (sharp included),
 * every model, RolesGuard, the production exception filter, envelope
 * interceptor and validation pipe. Stubbed: sign-in (a header names the user),
 * the throttler, push and email, the prize admin service (its routes are not
 * called), and Supabase's storage API itself: requests to the project host are
 * answered here and their bodies kept, every other request goes out as usual.
 *
 *   docker compose up -d mongodb mongo-init
 *   pnpm --filter @foodwaste/backend test:db:local <this file>
 */
import {
  halfYearContaining,
  halfYearStartingAtOrAfter,
  PrizeCategory,
  UserRole,
} from '@foodwaste/shared';
import {
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { getQueueToken } from '@nestjs/bull';
import { ConfigService } from '@nestjs/config';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import mongoose, { Connection, Model, Types } from 'mongoose';
import sharp from 'sharp';

import { assertFetchContract } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import {
  TEST_STORAGE_BUCKET,
  TEST_SUPABASE_URL,
  ownStorageUrl,
  useOwnStorageEnv,
} from '../../../test/helpers/own-storage';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { IMAGE_PRESETS } from '../../common/constants/image-presets.constant';
import { localizeError } from '../../common/errors/app-error';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { LoyaltyAccount, LoyaltyAccountSchema } from '../../loyalty/schemas/loyalty-account.schema';
import { PrizeClaim, PrizeClaimSchema } from '../../loyalty/schemas/prize-claim.schema';
import { NOTIFICATION_QUEUE } from '../../notifications/notifications.constants';
import { EmailNotificationService } from '../../notifications/services/email-notification.service';
import { NotificationService } from '../../notifications/services/notification.service';
import { User, UserSchema } from '../../users/schemas/user.schema';
import { PrizeImageAdminController } from '../prize-image-admin.controller';
import { Counter, CounterSchema } from '../schemas/counter.schema';
import {
  SeasonStandingDraft,
  SeasonStandingDraftSchema,
} from '../schemas/season-standing-draft.schema';
import { SeasonStanding, SeasonStandingSchema } from '../schemas/season-standing.schema';
import { Vote, VoteSchema } from '../schemas/vote.schema';
import { VotingAuditLog, VotingAuditLogSchema } from '../schemas/voting-audit-log.schema';
import { VotingCycle, VotingCycleSchema } from '../schemas/voting-cycle.schema';
import { VotingEligibility, VotingEligibilitySchema } from '../schemas/voting-eligibility.schema';
import {
  PRIZE_IMAGE_UNUSED_GRACE_MS,
  PrizeImageCleanupService,
} from '../services/prize-image-cleanup.service';
import { SeasonStandingsService } from '../services/season-standings.service';
import { SeasonWinnerNotifier } from '../services/season-winner-notifier.service';
import { VotingPrizeAdminService } from '../services/voting-prize-admin.service';
import { VotingAdminController } from '../voting-admin.controller';
import { VotingService } from '../voting.service';

const MONGO_URI = requireMongoTestUri();
const ADMIN_ID = new Types.ObjectId().toHexString();
const UPLOAD_PATH = '/voting/admin/prize-images';

type Json = Record<string, unknown>;
interface Reply {
  status: number;
  json: Json;
}

/** One request the Supabase client sent to the project host. */
interface StorageRequest {
  url: string;
  method: string;
  contentType: string | null;
  body: Buffer;
}

/** Every method is a no-op mock; never looks like a promise or lifecycle hook. */
function sideChannel<T>(): T {
  const fns = new Map<PropertyKey, jest.Mock>();
  return new Proxy({} as Record<PropertyKey, unknown>, {
    get: (_target, prop) => {
      if (prop === 'then' || prop === 'onModuleInit' || prop === 'onModuleDestroy') {
        return undefined;
      }
      if (!fns.has(prop)) {
        fns.set(prop, jest.fn().mockResolvedValue(undefined));
      }
      return fns.get(prop);
    },
  }) as T;
}

/** The URL a fetch call names, whatever form it was given in. */
function urlOf(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') {
    return input;
  }
  if (input instanceof URL) {
    return input.href;
  }
  return input.url;
}

function bodyOf(body: unknown): Buffer {
  if (Buffer.isBuffer(body)) {
    return body;
  }
  if (body instanceof Uint8Array) {
    return Buffer.from(body);
  }
  if (typeof body === 'string') {
    return Buffer.from(body);
  }
  return Buffer.alloc(0);
}

const CONFIG: Record<string, string> = {
  SUPABASE_URL: TEST_SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
  SUPABASE_STORAGE_BUCKET: TEST_STORAGE_BUCKET,
};

/** The route's own cut (multer), whatever SUPABASE_MAX_FILE_SIZE_MB says. */
const ROUTE_CAP_MB = 10;
const MB = 1024 * 1024;

describe('Prize images in our own storage (real MongoDB, HTTP)', () => {
  useOwnStorageEnv();

  let connection: Connection;
  let app: INestApplication | undefined;
  let base: string;
  let cycles: Model<Json>;
  const storageRequests: StorageRequest[] = [];
  /** What the storage API answers a folder listing with (`list`). */
  let listing: Json[] = [];
  /** When set, the storage API refuses every delete. */
  let failDeletes = false;
  /** Object paths the storage API answers 404 for (`exists`, a HEAD request). */
  const missingObjects = new Set<string>();
  /** When set, the storage API answers every HEAD request with a 500. */
  let failHeads = false;
  /** Run as each delete request arrives, before it is answered (a season saved meanwhile). */
  let onDelete: (() => Promise<void>) | null = null;
  let cleanup: PrizeImageCleanupService;
  const realFetch = global.fetch;

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx
        .switchToHttp()
        .getRequest<{ headers: Record<string, string | undefined>; user?: unknown }>();
      const userId = req.headers['x-user-id'];
      if (!userId) {
        throw new UnauthorizedException();
      }
      req.user = {
        userId,
        email: 'admin@test.tn',
        role: req.headers['x-user-role'] ?? UserRole.CONSUMER,
      };
      return true;
    },
  };

  /** Supabase's storage API answers here; the specs' own calls go out as usual. */
  function answerStorageApi(): void {
    jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = urlOf(input);
      if (!url.startsWith(TEST_SUPABASE_URL)) {
        const res = await realFetch(input, init);
        return res;
      }
      const headers = new Headers(init?.headers);
      storageRequests.push({
        url,
        method: init?.method ?? 'GET',
        contentType: headers.get('content-type'),
        body: bodyOf(init?.body),
      });
      const method = init?.method ?? 'GET';
      const json = (body: unknown, status = 200): Response =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' },
        });
      if (url.includes('/storage/v1/object/list/')) {
        const page = JSON.parse(bodyOf(init?.body).toString()) as { offset: number; limit: number };
        return json(listing.slice(page.offset, page.offset + page.limit));
      }
      if (method === 'HEAD') {
        const objectPath = (url.split('/storage/v1/object/')[1] ?? '').replace(
          `${TEST_STORAGE_BUCKET}/`,
          '',
        );
        if (failHeads) {
          return new Response(null, { status: 500 });
        }
        return new Response(null, { status: missingObjects.has(objectPath) ? 404 : 200 });
      }
      if (method === 'DELETE') {
        await onDelete?.();
        return failDeletes
          ? json({ statusCode: '500', error: 'internal', message: 'storage down' }, 500)
          : json([]);
      }
      const key = url.split('/storage/v1/object/')[1] ?? '';
      return new Response(JSON.stringify({ Id: 'object-id', Key: key }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
  }

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `prize_image_upload_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();

    const schemas: [string, mongoose.Schema][] = [
      [VotingCycle.name, VotingCycleSchema],
      [Vote.name, VoteSchema],
      [VotingEligibility.name, VotingEligibilitySchema],
      [VotingAuditLog.name, VotingAuditLogSchema],
      [Counter.name, CounterSchema],
      [PrizeClaim.name, PrizeClaimSchema],
      [LoyaltyAccount.name, LoyaltyAccountSchema],
      [User.name, UserSchema],
      [SeasonStanding.name, SeasonStandingSchema],
      [SeasonStandingDraft.name, SeasonStandingDraftSchema],
    ];
    const models = new Map<string, Model<Json>>();
    for (const [name, schema] of schemas) {
      const model = connection.model(name, schema) as unknown as Model<Json>;
      await model.createCollection();
      await model.syncIndexes();
      models.set(name, model);
    }
    const model = (name: string): Model<Json> => {
      const found = models.get(name);
      if (!found) {
        throw new Error(`No model ${name}`);
      }
      return found;
    };
    cycles = model(VotingCycle.name);

    const moduleRef = await Test.createTestingModule({
      controllers: [VotingAdminController, PrizeImageAdminController],
      providers: [
        VotingService,
        SeasonStandingsService,
        SeasonWinnerNotifier,
        SupabaseStorageService,
        PrizeImageCleanupService,
        { provide: getQueueToken(NOTIFICATION_QUEUE), useValue: { add: jest.fn() } },
        ...schemas.map(([name]) => ({ provide: getModelToken(name), useValue: model(name) })),
        { provide: NotificationService, useValue: sideChannel() },
        { provide: EmailNotificationService, useValue: sideChannel() },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string, fallback?: unknown) => CONFIG[key] ?? fallback,
          },
        },
        // The prize routes are not called here.
        { provide: VotingPrizeAdminService, useValue: sideChannel() },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(signedIn)
      .overrideGuard(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();

    // Boot runs the private bucket check against the storage API; not under test.
    answerStorageApi();
    cleanup = moduleRef.get(PrizeImageCleanupService);
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  }, 120_000);

  afterAll(async () => {
    jest.restoreAllMocks();
    await app?.close();
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    // Set again per test: the shared jest config restores every spy before each.
    answerStorageApi();
    storageRequests.length = 0;
    listing = [];
    failDeletes = false;
    missingObjects.clear();
    failHeads = false;
    onDelete = null;
    delete CONFIG['SUPABASE_MAX_FILE_SIZE_MB'];
    for (const m of Object.values(connection.models)) {
      await m.deleteMany({});
    }
  });

  // ── helpers ─────────────────────────────────────────────────────────────

  async function read(res: Response): Promise<Reply> {
    const text = await res.text();
    const json = (text ? JSON.parse(text) : {}) as Json;
    return { status: res.status, json };
  }

  /** The admin form's upload: one `image` part, or none when `file` is absent. */
  async function upload(
    file?: { bytes: Buffer; type: string; name: string },
    role: UserRole = UserRole.ADMIN,
    lang = 'en',
  ): Promise<Reply> {
    const form = new FormData();
    if (file) {
      form.append('image', new Blob([new Uint8Array(file.bytes)], { type: file.type }), file.name);
    }
    const res = await fetch(`${base}${UPLOAD_PATH}`, {
      method: 'POST',
      headers: { 'x-user-id': ADMIN_ID, 'x-user-role': role, 'accept-language': lang },
      body: form,
    });
    await assertFetchContract('POST', UPLOAD_PATH, res);
    const reply = await read(res);
    return reply;
  }

  async function createSeason(imageUrl: string): Promise<Reply> {
    const next = halfYearStartingAtOrAfter(halfYearContaining(new Date()).end);
    const res = await fetch(`${base}/voting/admin/cycles`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-user-id': ADMIN_ID,
        'x-user-role': UserRole.ADMIN,
      },
      body: JSON.stringify({
        name: 'Big Prize',
        cycleStartDate: next.start.toISOString(),
        cycleEndDate: next.end.toISOString(),
        seasonBagTarget: 10,
        minimumBags: 18,
        recipientCount: 3,
        prizes: [
          {
            name: 'Electric Scooter',
            description: 'A scooter',
            category: PrizeCategory.ELECTRIC_SCOOTER,
            value: '2000 DT',
            imageUrl,
          },
          {
            name: 'Phone',
            description: 'A phone',
            category: PrizeCategory.PHONE,
            value: '1500 DT',
          },
        ],
      }),
    });
    await assertFetchContract('POST', '/voting/admin/cycles', res);
    const reply = await read(res);
    return reply;
  }

  const admin = { 'x-user-id': ADMIN_ID, 'x-user-role': UserRole.ADMIN };

  async function patchSeason(id: string, body: Json): Promise<Reply> {
    const res = await fetch(`${base}/voting/admin/cycles/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...admin },
      body: JSON.stringify(body),
    });
    const reply = await read(res);
    return reply;
  }

  /** The season's prizes as stored, ready to send back as the edit form does. */
  async function storedPrizes(id: string): Promise<Json[]> {
    const doc = await cycles.collection.findOne({ _id: new Types.ObjectId(id) });
    return ((doc?.['prizes'] ?? []) as Json[]).map(prize => ({
      name: prize['name'],
      description: prize['description'],
      category: prize['category'],
      value: prize['value'],
      imageUrl: prize['imageUrl'] ?? '',
    }));
  }

  /** A draft season whose first prize holds `imageUrl` as stored, however it got there. */
  async function seasonHolding(imageUrl: string): Promise<string> {
    const created = await createSeason(ownStorageUrl());
    expect(created.status).toBe(201);
    const id = (created.json['data'] as Json)['_id'] as string;
    await cycles.collection.updateOne(
      { _id: new Types.ObjectId(id) },
      { $set: { 'prizes.0.imageUrl': imageUrl } },
    );
    storageRequests.length = 0;
    return id;
  }

  /** The URL of every delete request: always the public bucket, never another one. */
  const deleteUrls = (): string[] =>
    storageRequests.filter(r => r.method === 'DELETE').map(r => r.url);
  const PUBLIC_BUCKET_DELETE = `${TEST_SUPABASE_URL}/storage/v1/object/${TEST_STORAGE_BUCKET}`;

  /** The object paths the storage API was asked to delete. */
  const deletedPaths = (): string[] =>
    storageRequests
      .filter(r => r.method === 'DELETE')
      .flatMap(r => (JSON.parse(r.body.toString()) as { prefixes: string[] }).prefixes);

  const LEGACY = 'https://res.cloudinary.com/demo/image/upload/scooter.jpg';

  const photo = async (format: 'png' | 'jpeg' | 'webp' | 'gif'): Promise<Buffer> => {
    const image = sharp({
      create: { width: 1600, height: 1200, channels: 3, background: { r: 20, g: 120, b: 60 } },
    });
    const bytes = await image.toFormat(format).toBuffer();
    return bytes;
  };

  // ── upload ──────────────────────────────────────────────────────────────

  it.each([
    ['png', 'image/png'],
    ['jpeg', 'image/jpeg'],
    // Some clients name JPEG this way; the storage service reads it as image/jpeg.
    ['jpeg', 'image/jpg'],
    ['webp', 'image/webp'],
    ['gif', 'image/gif'],
  ] as const)(
    'stores a %s sent as %s as a prize thumbnail in WebP under prizes/ and answers its public URL',
    async (format, type) => {
      const reply = await upload({
        bytes: await photo(format),
        type,
        name: `scooter.${format}`,
      });

      expect(reply.status).toBe(201);
      expect(reply.json['message']).toBe('Prize image uploaded');
      const url = (reply.json['data'] as Json)['url'] as string;
      expect(url).toMatch(
        new RegExp(
          `^${TEST_SUPABASE_URL}/storage/v1/object/public/${TEST_STORAGE_BUCKET}/prizes/scooter_\\d+_[0-9a-f]+\\.webp$`,
        ),
      );

      expect(storageRequests).toHaveLength(1);
      const [stored] = storageRequests;
      expect(stored?.method).toBe('POST');
      expect(stored?.url).toBe(url.replace('/storage/v1/object/public/', '/storage/v1/object/'));
      expect(stored?.contentType).toBe('image/webp');
      const meta = await sharp(stored?.body).metadata();
      expect(meta.format).toBe('webp');
      // 1600 x 1200 resized into the prize box, ratio kept.
      expect(meta.width).toBe(IMAGE_PRESETS.prize.maxWidth);
      expect(meta.height).toBe(300);
    },
  );

  it('the URL it answers is accepted on a season, and stored as given', async () => {
    const uploaded = await upload({
      bytes: await photo('png'),
      type: 'image/png',
      name: 'scooter.png',
    });
    const url = (uploaded.json['data'] as Json)['url'] as string;

    const reply = await createSeason(url);

    expect(reply.status).toBe(201);
    const stored = await cycles.collection.findOne({});
    expect((stored?.['prizes'] as Json[])[0]?.['imageUrl']).toBe(url);
  });

  it.each<[string, Buffer, string, string]>([
    ['a PDF', Buffer.from('%PDF-1.4\n%test\n'), 'application/pdf', 'FILE_TYPE_NOT_ALLOWED'],
    ['a text file', Buffer.from('hello'), 'text/plain', 'FILE_TYPE_NOT_ALLOWED'],
    ['text sent as a PNG', Buffer.from('not really a png'), 'image/png', 'FILE_TYPE_UNKNOWN'],
  ])('refuses %s and stores nothing', async (_label, bytes, type, code) => {
    const reply = await upload({ bytes, type, name: 'file' });

    expect(reply.status).toBe(400);
    expect(reply.json['code']).toBe(code);
    expect(storageRequests).toHaveLength(0);
  });

  it('a name in Arabic letters with a space still answers a URL a season accepts', async () => {
    const uploaded = await upload({
      bytes: await photo('png'),
      type: 'image/png',
      name: 'جائزة 1.png',
    });
    expect(uploaded.status).toBe(201);
    const url = (uploaded.json['data'] as Json)['url'] as string;

    const reply = await createSeason(url);

    expect(reply.status).toBe(201);
    const stored = await cycles.collection.findOne({});
    expect((stored?.['prizes'] as Json[])[0]?.['imageUrl']).toBe(url);
  });

  // ── size ────────────────────────────────────────────────────────────────

  it.each(['en', 'fr', 'ar'] as const)(
    'cuts a body over the route cap as 400 FILE_TOO_LARGE in %s, however high the storage limit is set',
    async lang => {
      // The storage service alone would take it: only the route's cut refuses.
      CONFIG['SUPABASE_MAX_FILE_SIZE_MB'] = '50';
      const reply = await upload(
        { bytes: Buffer.alloc(ROUTE_CAP_MB * MB + 1, 1), type: 'image/png', name: 'big.png' },
        UserRole.ADMIN,
        lang,
      );

      expect(reply.status).toBe(400);
      expect(reply.json['code']).toBe('FILE_TOO_LARGE');
      expect(reply.json['message']).toBe(
        localizeError('FILE_TOO_LARGE', lang, { maxMb: ROUTE_CAP_MB }),
      );
      expect(storageRequests).toHaveLength(0);
    },
  );

  it('a lower storage limit is the one named, both under and over the route cap', async () => {
    CONFIG['SUPABASE_MAX_FILE_SIZE_MB'] = '2';
    const message = localizeError('FILE_TOO_LARGE', 'en', { maxMb: 2 });

    // Under the route cap: the storage service's own check.
    const underCap = await upload({
      bytes: Buffer.alloc(3 * MB, 1),
      type: 'image/png',
      name: 'mid.png',
    });
    // Over it: multer's cut, named with the same limit.
    const overCap = await upload({
      bytes: Buffer.alloc(ROUTE_CAP_MB * MB + 1, 1),
      type: 'image/png',
      name: 'big.png',
    });

    for (const reply of [underCap, overCap]) {
      expect(reply.status).toBe(400);
      expect(reply.json['code']).toBe('FILE_TOO_LARGE');
      expect(reply.json['message']).toBe(message);
    }
    expect(storageRequests).toHaveLength(0);
  });

  it('refuses a request with no image and stores nothing', async () => {
    const reply = await upload();

    expect(reply.status).toBe(400);
    expect(reply.json['code']).toBe('FILE_REQUIRED');
    expect(storageRequests).toHaveLength(0);
  });

  it.each([UserRole.CONSUMER, UserRole.MERCHANT])('refuses a %s and stores nothing', async role => {
    const reply = await upload(
      { bytes: await photo('png'), type: 'image/png', name: 'scooter.png' },
      role,
    );

    expect(reply.status).toBe(403);
    expect(storageRequests).toHaveLength(0);
  });

  // ── the season's image check ────────────────────────────────────────────

  it('accepts a public object of our project and bucket', async () => {
    const reply = await createSeason(ownStorageUrl());

    expect(reply.status).toBe(201);
  });

  it.each<[string, string]>([
    ['a Cloudinary link', 'https://res.cloudinary.com/demo/image/upload/scooter.jpg'],
    ['a Google Storage link', 'https://storage.googleapis.com/bucket/prizes/scooter.jpg'],
    [
      'another Supabase project',
      'https://otherproject.supabase.co/storage/v1/object/public/uploads/prizes/scooter.webp',
    ],
    [
      'a look-alike host',
      `${TEST_SUPABASE_URL}.evil.example/storage/v1/object/public/uploads/prizes/scooter.webp`,
    ],
    ['plain http', ownStorageUrl().replace('https://', 'http://')],
    [
      'a path outside the bucket',
      `${TEST_SUPABASE_URL}/storage/v1/object/public/private-uploads/prizes/scooter.webp`,
    ],
    [
      'a path that climbs out of the bucket',
      `${TEST_SUPABASE_URL}/storage/v1/object/public/uploads/../private-uploads/scooter.webp`,
    ],
  ])('refuses %s with VALIDATION_FORMAT and stores no season', async (_label, imageUrl) => {
    const reply = await createSeason(imageUrl);

    expect(reply.status).toBe(400);
    expect(reply.json['code']).toBe('VALIDATION_FAILED');
    expect(reply.json['errors']).toEqual([
      expect.objectContaining({ field: 'prizes.0.imageUrl', code: 'VALIDATION_FORMAT' }),
    ]);
    expect(await cycles.countDocuments()).toBe(0);
  });

  // ── a picture of ours that is no longer stored ──────────────────────────

  it.each(['en', 'fr', 'ar'] as const)(
    'refuses a new link of ours whose object is gone with VOTING_PRIZE_IMAGE_GONE in %s, and stores no season',
    async lang => {
      missingObjects.add('prizes/swept_1_aa.webp');
      const next = halfYearStartingAtOrAfter(halfYearContaining(new Date()).end);

      const res = await fetch(`${base}/voting/admin/cycles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...admin, 'accept-language': lang },
        body: JSON.stringify({
          name: 'Big Prize',
          cycleStartDate: next.start.toISOString(),
          cycleEndDate: next.end.toISOString(),
          seasonBagTarget: 10,
          minimumBags: 18,
          recipientCount: 3,
          prizes: [
            {
              name: 'Phone',
              description: 'A phone',
              category: PrizeCategory.PHONE,
              value: '1500 DT',
              imageUrl: ownStorageUrl('prizes/kept_2_bb.webp'),
            },
            {
              name: 'Electric Scooter',
              description: 'A scooter',
              category: PrizeCategory.ELECTRIC_SCOOTER,
              value: '2000 DT',
              imageUrl: ownStorageUrl('prizes/swept_1_aa.webp'),
            },
          ],
        }),
      });
      const reply = await read(res);

      expect(reply.status).toBe(400);
      expect(reply.json['code']).toBe('VALIDATION_FAILED');
      expect(reply.json['errors']).toEqual([
        {
          field: 'prizes.1.imageUrl',
          code: 'VOTING_PRIZE_IMAGE_GONE',
          message: localizeError('VOTING_PRIZE_IMAGE_GONE', lang),
        },
      ]);
      expect(await cycles.countDocuments()).toBe(0);
      // Asked of our public bucket, one object at a time.
      expect(storageRequests.filter(r => r.method === 'HEAD').map(r => r.url)).toEqual([
        `${TEST_SUPABASE_URL}/storage/v1/object/${TEST_STORAGE_BUCKET}/prizes/kept_2_bb.webp`,
        `${TEST_SUPABASE_URL}/storage/v1/object/${TEST_STORAGE_BUCKET}/prizes/swept_1_aa.webp`,
      ]);
    },
  );

  it('refuses a gone object of ours put on an edit, and changes nothing', async () => {
    const id = await seasonHolding(ownStorageUrl('prizes/held_1_aa.webp'));
    missingObjects.add('prizes/swept_2_bb.webp');
    const prizes = await storedPrizes(id);
    (prizes[1] as Json)['imageUrl'] = ownStorageUrl('prizes/swept_2_bb.webp');

    const reply = await patchSeason(id, { name: 'Renamed', prizes });

    expect(reply.status).toBe(400);
    expect(reply.json['errors']).toEqual([
      expect.objectContaining({ field: 'prizes.1.imageUrl', code: 'VOTING_PRIZE_IMAGE_GONE' }),
    ]);
    const doc = await cycles.collection.findOne({ _id: new Types.ObjectId(id) });
    expect(doc?.['name']).toBe('Big Prize');
    expect(await imageOf(id, 1)).toBeUndefined();
  });

  it('a link the season already holds passes even when its object is gone, and is not asked about', async () => {
    const held = ownStorageUrl('prizes/held_1_aa.webp');
    const id = await seasonHolding(held);
    missingObjects.add('prizes/held_1_aa.webp');

    const reply = await patchSeason(id, { name: 'Renamed', prizes: await storedPrizes(id) });

    expect(reply.status).toBe(200);
    expect(await imageOf(id, 0)).toBe(held);
    expect(storageRequests.filter(r => r.method === 'HEAD')).toEqual([]);
  });

  it('a storage that cannot answer refuses the save as STORAGE_UNAVAILABLE, and stores no season', async () => {
    failHeads = true;

    const reply = await createSeason(ownStorageUrl('prizes/new_1_aa.webp'));

    expect(reply.status).toBe(500);
    expect(reply.json['code']).toBe('STORAGE_UNAVAILABLE');
    expect(await cycles.countDocuments()).toBe(0);
  });

  // ── every multer refusal is a catalogued code ───────────────────────────

  /** A multipart body as a client might send it, written by hand. */
  async function postRaw(body: string, lang: string): Promise<Reply> {
    const res = await fetch(`${base}${UPLOAD_PATH}`, {
      method: 'POST',
      headers: {
        ...admin,
        'accept-language': lang,
        'content-type': 'multipart/form-data; boundary=b0',
      },
      body,
    });
    const reply = await read(res);
    return reply;
  }

  /** The admin form's upload with its own parts. */
  async function postForm(form: FormData, lang: string): Promise<Reply> {
    const res = await fetch(`${base}${UPLOAD_PATH}`, {
      method: 'POST',
      headers: { ...admin, 'accept-language': lang },
      body: form,
    });
    const reply = await read(res);
    return reply;
  }

  const pngBlob = async (): Promise<Blob> =>
    new Blob([new Uint8Array(await photo('png'))], { type: 'image/png' });

  describe.each(['en', 'fr', 'ar'] as const)('in %s', lang => {
    it.each<[string, () => Promise<Reply>]>([
      [
        'a picture sent in another field',
        async () => {
          const form = new FormData();
          form.append('photo', await pngBlob(), 'a.png');
          const reply = await postForm(form, lang);
          return reply;
        },
      ],
      [
        'two pictures',
        async () => {
          const form = new FormData();
          form.append('image', await pngBlob(), 'a.png');
          form.append('image', await pngBlob(), 'b.png');
          const reply = await postForm(form, lang);
          return reply;
        },
      ],
      [
        'a body cut off inside the picture',
        async () => {
          const reply = await postRaw(
            '--b0\r\nContent-Disposition: form-data; name="image"; filename="a.png"\r\nContent-Type: image/png\r\n\r\nabc',
            lang,
          );
          return reply;
        },
      ],
      [
        'a malformed part header',
        async () => {
          const reply = await postRaw(`--b0\r\n${'x'.repeat(100)}\r\n\r\nabc\r\n--b0--\r\n`, lang);
          return reply;
        },
      ],
    ])('answers %s with 400 FILE_UPLOAD_UNREADABLE and stores nothing', async (_label, send) => {
      const reply = await send();

      expect(reply.status).toBe(400);
      expect(reply.json['code']).toBe('FILE_UPLOAD_UNREADABLE');
      expect(reply.json['message']).toBe(localizeError('FILE_UPLOAD_UNREADABLE', lang));
      expect(storageRequests).toHaveLength(0);
    });
  });

  // ── the admin form's settings ───────────────────────────────────────────

  async function getSettings(): Promise<Reply> {
    const res = await fetch(`${base}${UPLOAD_PATH}/settings`, { headers: admin });
    await assertFetchContract('GET', `${UPLOAD_PATH}/settings`, res);
    const reply = await read(res);
    return reply;
  }

  it('tells the form our public storage prefix and the upload limit', async () => {
    const defaults = await getSettings();
    CONFIG['SUPABASE_MAX_FILE_SIZE_MB'] = '4';
    const lower = await getSettings();
    CONFIG['SUPABASE_MAX_FILE_SIZE_MB'] = '50';
    const higher = await getSettings();

    expect(defaults.status).toBe(200);
    const prefix = `${TEST_SUPABASE_URL}/storage/v1/object/public/${TEST_STORAGE_BUCKET}/`;
    expect(defaults.json['data']).toEqual({ storagePrefix: prefix, maxUploadMb: ROUTE_CAP_MB });
    expect((lower.json['data'] as Json)['maxUploadMb']).toBe(4);
    // The route's own cut still applies above it.
    expect((higher.json['data'] as Json)['maxUploadMb']).toBe(ROUTE_CAP_MB);
    // What the upload answers starts with the prefix the form is told.
    delete CONFIG['SUPABASE_MAX_FILE_SIZE_MB'];
    const uploaded = await upload({ bytes: await photo('png'), type: 'image/png', name: 'a.png' });
    expect(((uploaded.json['data'] as Json)['url'] as string).startsWith(`${prefix}prizes/`)).toBe(
      true,
    );
  });

  it.each([UserRole.CONSUMER, UserRole.MERCHANT])('refuses the settings to a %s', async role => {
    const res = await fetch(`${base}${UPLOAD_PATH}/settings`, {
      headers: { 'x-user-id': ADMIN_ID, 'x-user-role': role },
    });

    expect(res.status).toBe(403);
  });

  // ── a link the season already holds ─────────────────────────────────────

  const imageOf = async (id: string, i: number): Promise<unknown> => {
    const doc = await cycles.collection.findOne({ _id: new Types.ObjectId(id) });
    return (doc?.['prizes'] as Json[])[i]?.['imageUrl'];
  };

  it('accepts an edit that sends back a legacy link the season holds, and keeps it', async () => {
    const id = await seasonHolding(LEGACY);

    const reply = await patchSeason(id, { name: 'Renamed', prizes: await storedPrizes(id) });

    expect(reply.status).toBe(200);
    const doc = await cycles.collection.findOne({ _id: new Types.ObjectId(id) });
    expect(doc?.['name']).toBe('Renamed');
    expect(await imageOf(id, 0)).toBe(LEGACY);
    expect(deletedPaths()).toEqual([]);
  });

  it('accepts a new picture of ours next to a legacy link the season holds', async () => {
    const id = await seasonHolding(LEGACY);
    const prizes = await storedPrizes(id);
    const fresh = ownStorageUrl('prizes/phone_2_ef.webp');
    (prizes[1] as Json)['imageUrl'] = fresh;

    const reply = await patchSeason(id, { prizes });

    expect(reply.status).toBe(200);
    expect([await imageOf(id, 0), await imageOf(id, 1)]).toEqual([LEGACY, fresh]);
  });

  it.each([
    ['another foreign link', 'https://res.cloudinary.com/demo/image/upload/other.jpg'],
    ['the legacy link changed', `${LEGACY}?v=2`],
  ])('refuses %s on an edit with VALIDATION_FORMAT and changes nothing', async (_label, link) => {
    const id = await seasonHolding(LEGACY);
    const prizes = await storedPrizes(id);
    (prizes[0] as Json)['imageUrl'] = link;

    const reply = await patchSeason(id, { name: 'Renamed', prizes });

    expect(reply.status).toBe(400);
    expect(reply.json['code']).toBe('VALIDATION_FAILED');
    expect(reply.json['errors']).toEqual([
      expect.objectContaining({ field: 'prizes.0.imageUrl', code: 'VALIDATION_FORMAT' }),
    ]);
    const doc = await cycles.collection.findOne({ _id: new Types.ObjectId(id) });
    expect(doc?.['name']).toBe('Big Prize');
    expect(await imageOf(id, 0)).toBe(LEGACY);
  });

  // ── pictures no season holds are deleted ────────────────────────────────

  const OLD = ownStorageUrl('prizes/old_1_aa.webp');
  const NEW = ownStorageUrl('prizes/new_2_bb.webp');

  it.each<[string, string]>([
    ['replaced', NEW],
    ['removed', ''],
  ])('deletes the picture a season edit %s, once the edit is saved', async (_label, next) => {
    const id = await seasonHolding(OLD);
    const prizes = await storedPrizes(id);
    (prizes[0] as Json)['imageUrl'] = next;

    const reply = await patchSeason(id, { prizes });

    expect(reply.status).toBe(200);
    expect(deletedPaths()).toEqual(['prizes/old_1_aa.webp']);
    expect(deleteUrls()).toEqual([PUBLIC_BUCKET_DELETE]);
    expect((await imageOf(id, 0)) ?? '').toBe(next);
  });

  it('keeps a dropped picture another season still holds', async () => {
    const id = await seasonHolding(OLD);
    await cycles.collection.insertOne({ name: 'Other', prizes: [{ name: 'x', imageUrl: OLD }] });
    const prizes = await storedPrizes(id);
    (prizes[0] as Json)['imageUrl'] = NEW;

    const reply = await patchSeason(id, { prizes });

    expect(reply.status).toBe(200);
    expect(deletedPaths()).toEqual([]);
  });

  it('keeps a dropped picture another season holds under another spelling of the same object', async () => {
    // `%41` and `A` name one object: the storage API decodes the path.
    const id = await seasonHolding(ownStorageUrl('prizes/A_1_aa.webp'));
    await cycles.collection.insertOne({
      name: 'Other',
      prizes: [{ name: 'x', imageUrl: ownStorageUrl('prizes/%41_1_aa.webp') }],
    });
    const prizes = await storedPrizes(id);
    (prizes[0] as Json)['imageUrl'] = NEW;

    const reply = await patchSeason(id, { prizes });

    expect(reply.status).toBe(200);
    expect(deletedPaths()).toEqual([]);
  });

  it('checks again before each delete batch, so a picture a season took meanwhile stays', async () => {
    const links = Array.from({ length: 150 }, (_, i) => ownStorageUrl(`prizes/r_${i}.webp`));
    onDelete = async () => {
      onDelete = null;
      await cycles.collection.insertOne({
        name: 'Saved meanwhile',
        prizes: [{ name: 'x', imageUrl: ownStorageUrl('prizes/r_120.webp') }],
      });
    };

    await cleanup.releaseUnused(links);

    expect(deletedPaths()).toHaveLength(149);
    expect(deletedPaths()).not.toContain('prizes/r_120.webp');
    expect(deleteUrls()).toEqual([PUBLIC_BUCKET_DELETE, PUBLIC_BUCKET_DELETE]);
  });

  it.each<[string, string]>([
    ['a legacy link', LEGACY],
    ['our object outside prizes/', ownStorageUrl('establishments/shop_1.webp')],
  ])('never deletes %s an edit drops', async (_label, link) => {
    const id = await seasonHolding(link);
    const prizes = await storedPrizes(id);
    (prizes[0] as Json)['imageUrl'] = NEW;

    const reply = await patchSeason(id, { prizes });

    expect(reply.status).toBe(200);
    expect(deletedPaths()).toEqual([]);
  });

  it('a failed delete leaves the saved edit as it is', async () => {
    const id = await seasonHolding(OLD);
    const prizes = await storedPrizes(id);
    (prizes[0] as Json)['imageUrl'] = NEW;
    failDeletes = true;

    const reply = await patchSeason(id, { prizes });

    expect(reply.status).toBe(200);
    expect(deletedPaths()).toEqual(['prizes/old_1_aa.webp']);
    expect(await imageOf(id, 0)).toBe(NEW);
  });

  it('an edit that keeps every picture deletes nothing', async () => {
    const id = await seasonHolding(OLD);

    const reply = await patchSeason(id, { name: 'Renamed', prizes: await storedPrizes(id) });

    expect(reply.status).toBe(200);
    expect(deletedPaths()).toEqual([]);
  });

  it('deleting a draft season deletes its pictures', async () => {
    const id = await seasonHolding(OLD);

    const res = await fetch(`${base}/voting/admin/cycles/${id}`, {
      method: 'DELETE',
      headers: admin,
    });

    expect(res.status).toBeLessThan(300);
    expect(deletedPaths()).toEqual(['prizes/old_1_aa.webp']);
    expect(await cycles.countDocuments()).toBe(0);
  });

  // ── the daily sweep ─────────────────────────────────────────────────────

  it('deletes prizes/ objects older than the grace (a week) that no season holds, and keeps the rest', async () => {
    await seasonHolding(OLD);
    const now = new Date();
    const at = (ms: number): string => new Date(now.getTime() - ms).toISOString();
    listing = [
      { id: '1', name: 'old_1_aa.webp', created_at: at(2 * PRIZE_IMAGE_UNUSED_GRACE_MS) },
      { id: '2', name: 'orphan_3_cc.webp', created_at: at(PRIZE_IMAGE_UNUSED_GRACE_MS + 1000) },
      { id: '3', name: 'fresh_4_dd.webp', created_at: at(PRIZE_IMAGE_UNUSED_GRACE_MS - 60_000) },
      { id: null, name: 'sub-folder', created_at: null },
      { id: '4', name: 'no_date.webp', created_at: null },
    ];

    const result = await cleanup.sweep(now);

    expect(deletedPaths()).toEqual(['prizes/orphan_3_cc.webp']);
    expect(deleteUrls()).toEqual([PUBLIC_BUCKET_DELETE]);
    expect(result).toEqual({ deleted: 1, kept: 3, failures: 0, undated: 1 });
  });

  it('dates an object by updated_at, then last_accessed_at, when created_at is missing or unreadable', async () => {
    const now = new Date();
    const old = new Date(now.getTime() - 2 * PRIZE_IMAGE_UNUSED_GRACE_MS).toISOString();
    const fresh = new Date(now.getTime() - 60_000).toISOString();
    listing = [
      { id: '1', name: 'updated_old.webp', created_at: null, updated_at: old },
      { id: '2', name: 'garbage_created.webp', created_at: 'not a date', updated_at: old },
      {
        id: '3',
        name: 'accessed_old.webp',
        created_at: null,
        updated_at: 'nope',
        last_accessed_at: old,
      },
      { id: '4', name: 'updated_fresh.webp', created_at: null, updated_at: fresh },
      { id: '5', name: 'created_wins.webp', created_at: fresh, updated_at: old },
      {
        id: '6',
        name: 'no_date_at_all.webp',
        created_at: 'x',
        updated_at: null,
        last_accessed_at: 'y',
      },
    ];

    const result = await cleanup.sweep(now);

    expect(deletedPaths()).toEqual([
      'prizes/updated_old.webp',
      'prizes/garbage_created.webp',
      'prizes/accessed_old.webp',
    ]);
    expect(result).toEqual({ deleted: 3, kept: 3, failures: 0, undated: 1 });
  });

  it('checks the seasons again before each delete batch, so a picture saved meanwhile stays', async () => {
    const old = new Date(Date.now() - 2 * PRIZE_IMAGE_UNUSED_GRACE_MS).toISOString();
    listing = Array.from({ length: 150 }, (_, i) => ({
      id: String(i),
      name: `s_${i}.webp`,
      created_at: old,
    }));
    onDelete = async () => {
      onDelete = null;
      await cycles.collection.insertOne({
        name: 'Saved meanwhile',
        prizes: [{ name: 'x', imageUrl: ownStorageUrl('prizes/s_120.webp') }],
      });
    };

    const result = await cleanup.sweep();

    expect(deletedPaths()).toHaveLength(149);
    expect(deletedPaths()).not.toContain('prizes/s_120.webp');
    expect(deleteUrls()).toEqual([PUBLIC_BUCKET_DELETE, PUBLIC_BUCKET_DELETE]);
    expect(result).toEqual({ deleted: 149, kept: 1, failures: 0, undated: 0 });
  });

  it('keeps a picture uploaded in a season form left open for days, until a week has passed', async () => {
    const now = new Date();
    const hoursAgo = (h: number): string => new Date(now.getTime() - h * 3_600_000).toISOString();
    listing = [
      // Uploaded on Friday, the season saved on Monday: still on its way in.
      { id: '1', name: 'weekend_1_aa.webp', created_at: hoursAgo(3 * 24) },
      { id: '2', name: 'six_days_2_bb.webp', created_at: hoursAgo(6 * 24 + 23) },
      { id: '3', name: 'week_old_3_cc.webp', created_at: hoursAgo(7 * 24 + 1) },
    ];

    const result = await cleanup.sweep(now);

    expect(deletedPaths()).toEqual(['prizes/week_old_3_cc.webp']);
    expect(result).toEqual({ deleted: 1, kept: 2, failures: 0, undated: 0 });
  });

  it('pages through a long listing, and counts a failed delete for the next day', async () => {
    const old = new Date(Date.now() - 2 * PRIZE_IMAGE_UNUSED_GRACE_MS).toISOString();
    listing = Array.from({ length: 150 }, (_, i) => ({
      id: String(i),
      name: `o_${i}.webp`,
      created_at: old,
    }));
    failDeletes = true;

    const result = await cleanup.sweep();

    expect(storageRequests.filter(r => r.url.includes('/object/list/'))).toHaveLength(2);
    expect(deletedPaths()).toHaveLength(150);
    expect(result).toEqual({ deleted: 0, kept: 0, failures: 150, undated: 0 });
  });
});
