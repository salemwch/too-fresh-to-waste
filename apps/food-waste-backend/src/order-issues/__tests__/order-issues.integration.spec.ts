/**
 * Order issue reports and the support outbox, on a real replica set.
 *
 * Real code: OrderIssuesService, SupportCaseMailerService, the photo pipeline
 * (sharp), SupabaseStorageService's private-bucket methods, the OrderIssue
 * unique index, and the controller over HTTP (multer limits, id validation,
 * guards). Stubbed at the boundary only: the Supabase client (an in-memory
 * bucket) and the mail provider (EmailService.sendEmail).
 *
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import {
  ORDER_ISSUE_PHOTO_MAX_BYTES,
  OrderIssueReason,
  OrderIssueStatus,
  OrderStatus,
  UserRole,
  UserStatus,
} from '@foodwaste/shared';
import {
  BadRequestException,
  type CanActivate,
  ConflictException,
  type ExecutionContext,
  ForbiddenException,
  type INestApplication,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';
import sharp from 'sharp';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { UserThrottlerGuard } from '../../common/guards/user-throttler.guard';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { EmailService } from '../../email/email.service';
import type { EmailOptions } from '../../email/interfaces/email-service.interface';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { OrderSchema } from '../../orders/schemas/order.schema';
import { RefundRequestSchema } from '../../payments/schemas/refund-request.schema';
import { UserSchema } from '../../users/schemas/user.schema';
import { OrderIssuesController } from '../order-issues.controller';
import {
  OrderIssuesPrivacyService,
  PRIVATE_UPLOAD_INTENT_STALE_MS,
} from '../order-issues-privacy.service';
import { OrderIssuesService } from '../order-issues.service';
import { OrderIssueSchema, type OrderIssue } from '../schemas/order-issue.schema';
import {
  PrivateUploadIntentSchema,
  type PrivateUploadIntent,
} from '../schemas/private-upload-intent.schema';
import {
  SUPPORT_EMAIL_ALERT_AT_ATTEMPT,
  SUPPORT_EMAIL_LEASE_MS,
  SUPPORT_OUTBOX_LAUNCH,
  SupportCaseMailerService,
  supportEmailRetryDelayMs,
} from '../support-case-mailer.service';
import { escapeHtml } from '../../common/utils/escape-html.util';
import { CONSUMER_EMAIL_UNAVAILABLE, NO_REPLY_NOTE, REPLY_NOTE } from '../support-email.template';

const MONGO_URI = requireMongoTestUri();
const HOUR = 60 * 60 * 1000;
const PRIVATE_BUCKET = 'private-uploads';

describe('Order issue reports - against a real MongoDB replica set', () => {
  let connection: Connection;
  let orderModel: Model<Record<string, unknown>>;
  let issueModel: Model<OrderIssue>;
  let refundModel: Model<Record<string, unknown>>;
  let service: OrderIssuesService;
  let mailer: SupportCaseMailerService;
  let storage: SupabaseStorageService;
  let privacy: OrderIssuesPrivacyService;
  let userModel: Model<Record<string, unknown>>;
  let intentModel: Model<PrivateUploadIntent>;

  /** The private bucket, in memory: path -> what was uploaded. */
  const bucket = new Map<string, { buffer: Buffer; contentType: string }>();
  const removed: string[] = [];
  /** Storage calls told to fail, for the crash and outage tests. */
  const storageFails = { upload: false, remove: false };
  const supabaseClient = {
    storage: {
      from: (name: string) => ({
        upload: async (path: string, buffer: Buffer, opts: { contentType: string }) => {
          const key = await Promise.resolve(`${name}/${path}`);
          if (storageFails.upload) {
            return { error: { message: 'storage down' } };
          }
          if (bucket.has(key)) {
            return { error: { message: 'exists' } };
          }
          bucket.set(key, { buffer, contentType: opts.contentType });
          return { error: null };
        },
        remove: async (paths: string[]) => {
          if (storageFails.remove) {
            const failed = await Promise.resolve({ error: { message: 'storage down' } });
            return failed;
          }
          for (const path of paths) {
            bucket.delete(`${name}/${path}`);
            removed.push(`${name}/${path}`);
          }
          const result = await Promise.resolve({ error: null });
          return result;
        },
        createSignedUrl: async (path: string, expiresIn: number) => {
          const result = await Promise.resolve({
            data: { signedUrl: `https://signed.test/${name}/${path}?expiresIn=${expiresIn}` },
            error: null,
          });
          return result;
        },
      }),
    },
  };

  const sendEmail = jest.fn<Promise<boolean>, [EmailOptions]>();
  const captureMessage = jest.fn<string, unknown[]>(() => '');

  // ─── Fixtures ─────────────────────────────────────────────────────────────

  const consumerId = new Types.ObjectId();
  const otherConsumerId = new Types.ObjectId();
  const establishmentId = new Types.ObjectId();

  /** A pickup order the consumer collected `pickedUpAgoMs` ago. */
  const order = async (
    overrides: Record<string, unknown> = {},
    pickedUpAgoMs = HOUR,
  ): Promise<Types.ObjectId> => {
    const id = new Types.ObjectId();
    const pickedUpAt = new Date(Date.now() - pickedUpAgoMs);
    await orderModel.collection.insertOne({
      _id: id,
      orderNumber: `ORD-${id.toString().slice(-8)}`,
      customerId: consumerId,
      merchantId: new Types.ObjectId(),
      establishmentId,
      status: OrderStatus.PICKED_UP,
      paymentStatus: 'paid',
      paymentProvider: 'cash',
      deliveryMode: 'pickup',
      paymentDetails: { method: 'cash_on_pickup', amount: 12, currency: 'TND' },
      pricing: { subtotal: 12, deliveryFee: 0, total: 12, currency: 'TND' },
      items: [
        {
          offerId: new Types.ObjectId(),
          offerTitle: 'Panier <b>surprise</b>',
          quantity: 1,
          unitPrice: 12,
          totalPrice: 12,
        },
      ],
      pickedUpAt,
      expiresAt: new Date(Date.now() - 2 * HOUR),
      createdAt: new Date(Date.now() - 5 * HOUR),
      ...overrides,
      // qrCode is unique on orders; an override replaces only the rest.
      pickupDetails: {
        qrCode: `QR-${id.toString()}`,
        pickupCode: id.toString().slice(-6),
        ...((overrides['pickupDetails'] as object | undefined) ?? { actualPickupTime: pickedUpAt }),
      },
    } as never);
    return id;
  };

  /** A phone-like JPEG: EXIF text, an orientation tag and an embedded (P3) ICC profile. */
  const jpegWithExif = async (width = 2400, height = 1200): Promise<Buffer> => {
    const buffer = await sharp({
      create: { width, height, channels: 3, background: { r: 200, g: 40, b: 40 } },
    })
      .jpeg()
      .withIccProfile('p3')
      .withExif({ IFD0: { ImageDescription: 'secret-gps-location' } })
      .withMetadata({ orientation: 6 })
      .toBuffer();
    return buffer;
  };

  const photo = (buffer: Buffer, mimetype = 'image/jpeg') => ({
    buffer,
    mimetype,
    size: buffer.length,
  });

  const objectsFor = (orderId: Types.ObjectId): string[] =>
    [...bucket.keys()].filter(k =>
      k.startsWith(`${PRIVATE_BUCKET}/order-issues/${orderId.toString()}/`),
    );

  const expectCode = async (promise: Promise<unknown>, type: unknown, code: string) => {
    const error = (await promise.catch((e: unknown) => e)) as { getResponse?: () => unknown };
    expect(error).toBeInstanceOf(type as new () => Error);
    expect(error.getResponse?.()).toMatchObject({ code });
  };

  // ─── Setup ────────────────────────────────────────────────────────────────

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `order_issues_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();

    orderModel = connection.model('Order', OrderSchema) as unknown as Model<
      Record<string, unknown>
    >;
    issueModel = connection.model('OrderIssue', OrderIssueSchema) as unknown as Model<OrderIssue>;
    refundModel = connection.model('RefundRequest', RefundRequestSchema) as unknown as Model<
      Record<string, unknown>
    >;
    const establishmentModel = connection.model('Establishment', EstablishmentSchema);
    userModel = connection.model('User', UserSchema) as unknown as Model<Record<string, unknown>>;
    intentModel = connection.model(
      'PrivateUploadIntent',
      PrivateUploadIntentSchema,
    ) as unknown as Model<PrivateUploadIntent>;
    for (const m of [
      orderModel,
      issueModel,
      refundModel,
      intentModel,
    ] as unknown as Model<never>[]) {
      await m.createCollection();
      await m.syncIndexes(); // the unique orderId index is the duplicate guarantee
    }

    await connection.collection('establishments').insertOne({
      _id: establishmentId,
      name: 'Boulangerie <Test>',
      email: 'shop@test.local',
      phoneNumber: '+21670000000',
      address: { street: '1 Rue de Marseille', city: 'Tunis', postalCode: '1000', country: 'TN' },
    });
    await connection.collection('users').insertOne({
      _id: consumerId,
      firstName: 'Amel',
      lastName: 'Ben Salah',
      email: 'amel@test.local',
      phoneNumber: '+21620000000',
    });

    const config = { get: (_key: string, fallback?: unknown) => fallback };
    storage = new SupabaseStorageService(config as never);
    Object.assign(storage, { supabase: supabaseClient, initialized: true });

    mailer = new SupportCaseMailerService(
      issueModel as never,
      refundModel as never,
      orderModel as never,
      establishmentModel as never,
      userModel as never,
      { sendEmail } as unknown as EmailService,
      storage,
      config as never,
      { captureMessage } as never,
    );
    privacy = new OrderIssuesPrivacyService(
      issueModel as never,
      orderModel as never,
      userModel as never,
      intentModel as never,
      storage,
      { captureMessage } as never,
    );
    service = new OrderIssuesService(
      issueModel as never,
      orderModel as never,
      storage,
      mailer,
      privacy,
    );
  }, 60_000);

  beforeEach(() => {
    sendEmail.mockReset();
    sendEmail.mockResolvedValue(true);
    storageFails.upload = false;
    storageFails.remove = false;
  });

  // A send started by create() must not land in the next test's counts.
  afterEach(async () => {
    await mailer.beforeApplicationShutdown();
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  // ─── Rules, all before any upload ─────────────────────────────────────────

  describe('refusals leave nothing behind', () => {
    it("someone else's order is refused (403, as every order route answers)", async () => {
      const orderId = await order();
      await expectCode(
        service.create(
          orderId.toString(),
          otherConsumerId.toString(),
          { reason: OrderIssueReason.OTHER, description: 'Something went wrong here' },
          undefined,
        ),
        ForbiddenException,
        'ACCESS_DENIED',
      );
      expect(await issueModel.countDocuments({ orderId })).toBe(0);
    });

    it('an order that does not exist is 404', async () => {
      await expectCode(
        service.create(
          new Types.ObjectId().toString(),
          consumerId.toString(),
          { reason: OrderIssueReason.SHOP_CLOSED },
          undefined,
        ),
        NotFoundException,
        'ORDER_NOT_FOUND',
      );
    });

    it.each([
      [
        'an order still awaiting payment',
        { status: OrderStatus.PENDING_PAYMENT },
        OrderIssueReason.OTHER,
      ],
      ['a cancelled order', { status: OrderStatus.CANCELLED }, OrderIssueReason.OTHER],
      ['a received bag reported as shop closed', {}, OrderIssueReason.SHOP_CLOSED],
      [
        'a delivery that never arrived reported as shop closed',
        { status: OrderStatus.CONFIRMED, deliveryMode: 'delivery' },
        OrderIssueReason.SHOP_CLOSED,
      ],
    ])('%s is not eligible', async (_label, overrides, reason) => {
      const orderId = await order(overrides);
      await expectCode(
        service.create(
          orderId.toString(),
          consumerId.toString(),
          { reason, description: 'Long enough description' },
          photo(await jpegWithExif(100, 100)),
        ),
        BadRequestException,
        'ORDER_ISSUE_NOT_ELIGIBLE',
      );
      expect(objectsFor(orderId)).toEqual([]);
      expect(await issueModel.countDocuments({ orderId })).toBe(0);
    });

    it('a bag picked up 24 hours ago or more is past the window', async () => {
      const orderId = await order({}, 24 * HOUR + 1000);
      await expectCode(
        service.create(
          orderId.toString(),
          consumerId.toString(),
          { reason: OrderIssueReason.WRONG_OR_MISSING_ITEMS },
          undefined,
        ),
        BadRequestException,
        'ORDER_ISSUE_WINDOW_CLOSED',
      );
    });

    it('a shop-closed report runs 24 hours from the expiry of an uncollected order', async () => {
      const open = await order({
        status: OrderStatus.EXPIRED,
        pickedUpAt: null,
        pickupDetails: {},
        expiresAt: new Date(Date.now() - 23 * HOUR),
      });
      const closed = await order({
        status: OrderStatus.EXPIRED,
        pickedUpAt: null,
        pickupDetails: {},
        expiresAt: new Date(Date.now() - 25 * HOUR),
      });

      await expect(
        service.create(
          open.toString(),
          consumerId.toString(),
          { reason: OrderIssueReason.SHOP_CLOSED },
          undefined,
        ),
      ).resolves.toMatchObject({ reason: OrderIssueReason.SHOP_CLOSED });
      await expectCode(
        service.create(
          closed.toString(),
          consumerId.toString(),
          { reason: OrderIssueReason.SHOP_CLOSED },
          undefined,
        ),
        BadRequestException,
        'ORDER_ISSUE_WINDOW_CLOSED',
      );
    });

    it.each([OrderIssueReason.NOT_AS_DESCRIBED, OrderIssueReason.FOOD_SAFETY])(
      '%s without a photo is refused before anything is stored',
      async reason => {
        const orderId = await order();
        await expectCode(
          service.create(orderId.toString(), consumerId.toString(), { reason }, undefined),
          BadRequestException,
          'ORDER_ISSUE_PHOTO_REQUIRED',
        );
        expect(await issueModel.countDocuments({ orderId })).toBe(0);
      },
    );

    it('"other" needs at least 10 characters of text (spaces trimmed)', async () => {
      const orderId = await order();
      await expectCode(
        service.create(
          orderId.toString(),
          consumerId.toString(),
          { reason: OrderIssueReason.OTHER, description: '   short    ' },
          undefined,
        ),
        BadRequestException,
        'ORDER_ISSUE_DESCRIPTION_REQUIRED',
      );
    });

    it.each([
      [
        'a text file named .jpg',
        photo(Buffer.from('this is not an image at all, just text'), 'image/jpeg'),
      ],
      [
        'an SVG declared as PNG (sharp can render SVG)',
        photo(
          Buffer.from(
            '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
          ),
          'image/png',
        ),
      ],
      ['a GIF type, not accepted', photo(Buffer.from('GIF89a....'), 'image/gif')],
      [
        'a truncated JPEG',
        {
          buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
          mimetype: 'image/jpeg',
          size: 6,
        },
      ],
      [
        'more than the size limit',
        { buffer: Buffer.alloc(16), mimetype: 'image/jpeg', size: ORDER_ISSUE_PHOTO_MAX_BYTES + 1 },
      ],
    ])('%s is an invalid photo, and nothing is uploaded', async (_label, file) => {
      const orderId = await order();
      await expectCode(
        service.create(
          orderId.toString(),
          consumerId.toString(),
          { reason: OrderIssueReason.FOOD_SAFETY },
          file,
        ),
        BadRequestException,
        'ORDER_ISSUE_PHOTO_INVALID',
      );
      expect(objectsFor(orderId)).toEqual([]);
      expect(await issueModel.countDocuments({ orderId })).toBe(0);
    });
  });

  // ─── Success ──────────────────────────────────────────────────────────────

  describe('a report', () => {
    it('stores an upright WebP with no metadata, at most 1600 px, and the document', async () => {
      const orderId = await order();
      const input = await jpegWithExif();
      // The input really carries what must be stripped, or the checks below prove nothing.
      const inputMeta = await sharp(input).metadata();
      expect(inputMeta.exif).toBeDefined();
      expect(inputMeta.icc).toBeDefined();
      expect(inputMeta.orientation).toBe(6);
      expect(input.toString('latin1')).toContain('secret-gps-location');

      const result = await service.create(
        orderId.toString(),
        consumerId.toString(),
        {
          reason: OrderIssueReason.FOOD_SAFETY,
          description: '  Mould on the bread <script>alert(1)</script>  ',
        },
        photo(input),
      );

      expect(result).toEqual({
        id: expect.any(String),
        reason: OrderIssueReason.FOOD_SAFETY,
        status: OrderIssueStatus.OPEN,
        createdAt: expect.any(String),
      });
      expect(Object.keys(result).sort()).toEqual(['createdAt', 'id', 'reason', 'status']);

      const [key] = objectsFor(orderId);
      expect(key).toMatch(
        new RegExp(`^${PRIVATE_BUCKET}/order-issues/${orderId.toString()}/[0-9a-f-]{36}\\.webp$`),
      );
      const stored = bucket.get(key as string);
      expect(stored?.contentType).toBe('image/webp');
      const meta = await sharp(stored?.buffer).metadata();
      expect(meta.format).toBe('webp');
      expect(meta.exif).toBeUndefined();
      expect(meta.icc).toBeUndefined();
      expect(meta.orientation).toBeUndefined();
      // 2400x1200 with orientation 6 is a portrait photo: rotated, then 1600 on the long edge.
      expect([meta.width, meta.height]).toEqual([800, 1600]);
      expect(stored?.buffer.toString('latin1').includes('secret-gps-location')).toBe(false);

      const doc = await issueModel.findOne({ orderId }).lean();
      expect(doc).toMatchObject({
        consumerId,
        establishmentId,
        reason: OrderIssueReason.FOOD_SAFETY,
        description: 'Mould on the bread <script>alert(1)</script>',
        photoPath: (key as string).slice(PRIVATE_BUCKET.length + 1),
        status: OrderIssueStatus.OPEN,
      });
    });

    it('emails support once: escaped text, signed photo link, both parties, Tunis times, reply to the consumer', async () => {
      const orderId = await order();
      const { id } = await service.create(
        orderId.toString(),
        consumerId.toString(),
        {
          reason: OrderIssueReason.NOT_AS_DESCRIBED,
          description: 'Tiny bag <img src=x onerror=alert(1)> & stale',
        },
        photo(await jpegWithExif(400, 300)),
      );
      await mailer.beforeApplicationShutdown(); // the send started by create()

      expect(sendEmail).toHaveBeenCalledTimes(1);
      const mail = sendEmail.mock.calls[0]?.[0] as EmailOptions;
      expect(mail.to).toBe('support@toofreshtowaste.com');
      expect(mail.replyTo).toBe('amel@test.local');
      expect(mail.subject).toContain(`ORD-${orderId.toString().slice(-8)}`);
      expect(mail.subject).toContain('Not as described');
      expect(mail.html).toContain('Tiny bag &lt;img src=x onerror=alert(1)&gt; &amp; stale');
      expect(mail.html).not.toContain('<img src=x');
      expect(mail.html).toContain('Boulangerie &lt;Test&gt;');
      expect(mail.html).toContain('Panier &lt;b&gt;surprise&lt;/b&gt;');
      expect(mail.html).toContain('shop@test.local');
      expect(mail.html).toContain('+21670000000');
      expect(mail.html).toContain('Amel Ben Salah');
      expect(mail.html).toContain('+21620000000');
      expect(mail.html).toContain('12.000 TND');
      expect(mail.html).toContain('(Tunis)');
      expect(mail.html).toContain(
        `https://signed.test/${PRIVATE_BUCKET}/order-issues/${orderId.toString()}/`,
      );
      expect(mail.html).toContain(`expiresIn=${7 * 24 * 60 * 60}`);
      expect(mail.text).toContain('Tiny bag <img src=x onerror=alert(1)> & stale');
      // A reply reaches the consumer, so the email says so.
      expect(mail.html).toContain(REPLY_NOTE);
      expect(mail.html).not.toContain(NO_REPLY_NOTE);
      expect(mail.html).toContain('amel@test.local');
      expect(mail.idempotencyKey).toBe(`support-case-order-issues-${id}`);

      const doc = await issueModel.findById(id).lean();
      expect(doc?.supportEmailSentAt).toBeInstanceOf(Date);
      expect(doc?.supportEmailAttempts).toBe(1);
    });

    /**
     * A delivered order as the driver flow writes it
     * (driver-cash.service.ts: `{ status: DELIVERED, deliveredAt }`): no
     * pickedUpAt and no actualPickupTime, so `deliveredAt` alone anchors the
     * window and must survive the service's projection.
     */
    const delivered = async (deliveredAgoMs: number): Promise<Types.ObjectId> => {
      const orderId = await order(
        {
          status: OrderStatus.DELIVERED,
          deliveryMode: 'delivery',
          deliveredAt: new Date(Date.now() - deliveredAgoMs),
          pickedUpAt: undefined,
          pickupDetails: {},
        },
        0,
      );
      await orderModel.collection.updateOne({ _id: orderId }, { $unset: { pickedUpAt: '' } });
      return orderId;
    };

    it('a delivered order (only deliveredAt, as the driver flow writes it) is reportable', async () => {
      const orderId = await delivered(HOUR);

      const report = await service.create(
        orderId.toString(),
        consumerId.toString(),
        { reason: OrderIssueReason.WRONG_OR_MISSING_ITEMS },
        undefined,
      );

      expect(report.reason).toBe(OrderIssueReason.WRONG_OR_MISSING_ITEMS);
      expect(await issueModel.countDocuments({ orderId })).toBe(1);
    });

    it('a delivered order is past the window 24 hours after deliveredAt', async () => {
      const orderId = await delivered(24 * HOUR + 1000);
      await expectCode(
        service.create(
          orderId.toString(),
          consumerId.toString(),
          { reason: OrderIssueReason.WRONG_OR_MISSING_ITEMS },
          undefined,
        ),
        BadRequestException,
        'ORDER_ISSUE_WINDOW_CLOSED',
      );
    });

    it('works without a photo for a reason that does not need one', async () => {
      const orderId = await order();
      await service.create(
        orderId.toString(),
        consumerId.toString(),
        { reason: OrderIssueReason.WRONG_OR_MISSING_ITEMS },
        undefined,
      );
      await mailer.beforeApplicationShutdown();
      expect(objectsFor(orderId)).toEqual([]);
      expect(sendEmail.mock.calls[0]?.[0].html).toContain('No photo.');
    });

    it('is readable by its author without the photo, and by nobody else', async () => {
      const orderId = await order();
      await expect(
        service.findForOrder(orderId.toString(), consumerId.toString()),
      ).resolves.toBeNull();

      const created = await service.create(
        orderId.toString(),
        consumerId.toString(),
        { reason: OrderIssueReason.WRONG_OR_MISSING_ITEMS },
        undefined,
      );

      const mine = await service.findForOrder(orderId.toString(), consumerId.toString());
      expect(mine).toEqual(created);
      await expectCode(
        service.findForOrder(orderId.toString(), otherConsumerId.toString()),
        ForbiddenException,
        'ACCESS_DENIED',
      );
    });
  });

  // ─── One per order ────────────────────────────────────────────────────────

  describe('one report per order', () => {
    it('a second report is 409, and its photo is never uploaded', async () => {
      const orderId = await order();
      await service.create(
        orderId.toString(),
        consumerId.toString(),
        { reason: OrderIssueReason.FOOD_SAFETY },
        photo(await jpegWithExif(200, 200)),
      );

      await expectCode(
        service.create(
          orderId.toString(),
          consumerId.toString(),
          { reason: OrderIssueReason.FOOD_SAFETY },
          photo(await jpegWithExif(200, 200)),
        ),
        ConflictException,
        'ORDER_ISSUE_ALREADY_REPORTED',
      );
      expect(objectsFor(orderId)).toHaveLength(1);
      expect(await issueModel.countDocuments({ orderId })).toBe(1);
    });

    it('two submissions racing past the pre-check: one wins, the loser gets 409 and its upload is deleted', async () => {
      const orderId = await order();
      // Both see "no report yet", as two requests arriving together would.
      const exists = jest.spyOn(issueModel, 'exists').mockResolvedValue(null);
      const removedBefore = removed.length;
      try {
        const results = await Promise.allSettled([
          service.create(
            orderId.toString(),
            consumerId.toString(),
            { reason: OrderIssueReason.FOOD_SAFETY },
            photo(await jpegWithExif(300, 300)),
          ),
          service.create(
            orderId.toString(),
            consumerId.toString(),
            { reason: OrderIssueReason.FOOD_SAFETY },
            photo(await jpegWithExif(300, 300)),
          ),
        ]);

        expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
        const loser = results.find(r => r.status === 'rejected') as PromiseRejectedResult;
        expect(loser.reason).toBeInstanceOf(ConflictException);
        expect((loser.reason as ConflictException).getResponse()).toMatchObject({
          code: 'ORDER_ISSUE_ALREADY_REPORTED',
        });
      } finally {
        exists.mockRestore();
      }

      const doc = await issueModel.findOne({ orderId }).lean();
      expect(await issueModel.countDocuments({ orderId })).toBe(1);
      // Exactly the winner's photo is left, and the other one was removed.
      expect(objectsFor(orderId)).toEqual([`${PRIVATE_BUCKET}/${String(doc?.photoPath)}`]);
      expect(removed.slice(removedBefore)).toHaveLength(1);
      expect(removed.slice(removedBefore)[0]).not.toBe(
        `${PRIVATE_BUCKET}/${String(doc?.photoPath)}`,
      );
    });
  });

  // ─── Upload intents: no stored photo is ever unaccounted for ──────────────

  describe('photo upload intents', () => {
    // A failed-upload test leaves its intent on purpose; the sweep counts every one.
    beforeEach(async () => {
      await intentModel.deleteMany({});
    });

    const report = async (orderId: Types.ObjectId) => {
      const result = await service.create(
        orderId.toString(),
        consumerId.toString(),
        { reason: OrderIssueReason.FOOD_SAFETY },
        photo(await jpegWithExif(400, 300)),
      );
      return result;
    };
    const intentPaths = async (orderId: Types.ObjectId): Promise<string[]> =>
      (
        await intentModel.find({ path: new RegExp(`^order-issues/${orderId.toString()}/`) }).lean()
      ).map(i => i.path);

    it('a stored report leaves no intent behind', async () => {
      const orderId = await order();
      await report(orderId);
      expect(objectsFor(orderId)).toHaveLength(1);
      expect(await intentPaths(orderId)).toEqual([]);
    });

    it('the intent is written before the upload', async () => {
      const orderId = await order();
      let intentsAtUpload: string[] | null = null;
      const upload = storage.uploadPrivateObject.bind(storage);
      const spy = jest
        .spyOn(storage, 'uploadPrivateObject')
        .mockImplementationOnce(async (path, buffer, type) => {
          intentsAtUpload = await intentPaths(orderId);
          await upload(path, buffer, type);
        });
      try {
        await report(orderId);
      } finally {
        spy.mockRestore();
      }
      expect(intentsAtUpload).toHaveLength(1);
      expect(intentsAtUpload?.[0]).toMatch(/\.webp$/);
    });

    it('a failed upload keeps its intent: the upload may have landed', async () => {
      const orderId = await order();
      storageFails.upload = true;
      await expectCode(report(orderId), Error, 'FILE_UPLOAD_FAILED');
      expect(await issueModel.countDocuments({ orderId })).toBe(0);
      expect(await intentPaths(orderId)).toHaveLength(1);
    });

    it('a report refused after the upload deletes the photo and settles its intent', async () => {
      const orderId = await order();
      const original = issueModel.create.bind(issueModel);
      const spy = jest.spyOn(issueModel, 'create').mockImplementationOnce((async () => {
        await Promise.resolve();
        throw new Error('primary stepped down');
      }) as never);
      try {
        await expect(report(orderId)).rejects.toThrow('primary stepped down');
      } finally {
        spy.mockRestore();
        void original;
      }
      expect(objectsFor(orderId)).toEqual([]);
      expect(await intentPaths(orderId)).toEqual([]);
    });

    it('if that delete fails too, the intent stays and the sweep deletes the photo once stale', async () => {
      const orderId = await order();
      const spy = jest.spyOn(issueModel, 'create').mockImplementationOnce((async () => {
        await Promise.resolve();
        throw new Error('primary stepped down');
      }) as never);
      storageFails.remove = true;
      try {
        await expect(report(orderId)).rejects.toThrow('primary stepped down');
      } finally {
        spy.mockRestore();
      }
      storageFails.remove = false;
      const [path] = await intentPaths(orderId);
      expect(objectsFor(orderId)).toEqual([`${PRIVATE_BUCKET}/${String(path)}`]);

      // Still young: an in-flight request may own it.
      expect((await privacy.sweep()).orphansDeleted).toBe(0);
      expect(objectsFor(orderId)).toHaveLength(1);

      const later = new Date(Date.now() + PRIVATE_UPLOAD_INTENT_STALE_MS + 1000);
      expect((await privacy.sweep(later)).orphansDeleted).toBe(1);
      expect(objectsFor(orderId)).toEqual([]);
      expect(await intentPaths(orderId)).toEqual([]);
    });

    it('a crash between upload and insert (no cleanup ran at all) is cleaned by the sweep', async () => {
      const orderId = await order();
      const path = `order-issues/${orderId.toString()}/crashed.webp`;
      // What the request had done when the process died: intent, then upload.
      await privacy.recordUploadIntent(path);
      await storage.uploadPrivateObject(path, Buffer.from('webp'), 'image/webp');

      const later = new Date(Date.now() + PRIVATE_UPLOAD_INTENT_STALE_MS + 1000);
      expect(await privacy.sweep(later)).toMatchObject({ orphansDeleted: 1, failures: 0 });
      expect(objectsFor(orderId)).toEqual([]);
      expect(await intentPaths(orderId)).toEqual([]);
    });

    it('a stale intent whose report was stored keeps the photo and only drops the intent', async () => {
      const orderId = await order();
      await report(orderId);
      const doc = await issueModel.findOne({ orderId }).lean();
      // The settle after the insert was lost (crash): the intent is still there.
      await privacy.recordUploadIntent(String(doc?.photoPath));

      const later = new Date(Date.now() + PRIVATE_UPLOAD_INTENT_STALE_MS + 1000);
      expect(await privacy.sweep(later)).toMatchObject({ orphansDeleted: 0, intentsSettled: 1 });
      expect(objectsFor(orderId)).toEqual([`${PRIVATE_BUCKET}/${String(doc?.photoPath)}`]);
      expect(await intentPaths(orderId)).toEqual([]);
    });

    it("a report stored after its author's account was closed is erased straight away", async () => {
      const closedId = new Types.ObjectId();
      await userModel.collection.insertOne({
        _id: closedId,
        email: `closed-${closedId.toString()}@deleted.local`,
        status: UserStatus.DELETED,
        deletedAt: new Date(),
      });
      const orderId = await order({ customerId: closedId });
      await service.create(
        orderId.toString(),
        closedId.toString(),
        { reason: OrderIssueReason.FOOD_SAFETY, description: 'Mould' },
        photo(await jpegWithExif(400, 300)),
      );
      const doc = await issueModel.findOne({ orderId }).lean();
      expect(doc).toMatchObject({ description: null, photoPath: null });
      expect(doc?.consumerDataErasedAt).toBeInstanceOf(Date);
      expect(objectsFor(orderId)).toEqual([]);
    });

    it("an active author's report is left as written", async () => {
      const orderId = await order();
      await service.create(
        orderId.toString(),
        consumerId.toString(),
        { reason: OrderIssueReason.FOOD_SAFETY, description: 'Mould' },
        photo(await jpegWithExif(400, 300)),
      );
      const doc = await issueModel.findOne({ orderId }).lean();
      expect(doc?.description).toBe('Mould');
      expect(doc?.consumerDataErasedAt).toBeNull();
      expect(objectsFor(orderId)).toHaveLength(1);
    });
  });

  // ─── Durable email ────────────────────────────────────────────────────────

  describe('support outbox', () => {
    it('a failed send leaves the report unsent, the sweep sends it after the first retry delay', async () => {
      sendEmail.mockResolvedValueOnce(false);
      const orderId = await order();
      const { id } = await service.create(
        orderId.toString(),
        consumerId.toString(),
        { reason: OrderIssueReason.WRONG_OR_MISSING_ITEMS },
        undefined,
      );
      await mailer.beforeApplicationShutdown();

      let doc = await issueModel.findById(id).lean();
      expect(doc?.supportEmailSentAt).toBeNull();
      expect(doc?.supportEmailAttempts).toBe(1);

      // Before the first retry delay the failed try is not retried yet.
      expect(await mailer.sendDue(new Date())).toBe(0);
      expect(sendEmail).toHaveBeenCalledTimes(1);

      const later = new Date(Date.now() + supportEmailRetryDelayMs(1) + 1000);
      await mailer.sendDue(later);
      expect(sendEmail).toHaveBeenCalledTimes(2);
      doc = await issueModel.findById(id).lean();
      expect(doc?.supportEmailSentAt).toBeInstanceOf(Date);
      expect(doc?.supportEmailAttempts).toBe(2);

      // Sent: never again.
      await mailer.sendDue(new Date(later.getTime() + 2 * SUPPORT_EMAIL_LEASE_MS));
      expect(sendEmail).toHaveBeenCalledTimes(2);
    });

    it('never gives up: each failure waits longer, and the email goes out once the provider is back', async () => {
      await issueModel.deleteMany({});
      sendEmail.mockResolvedValue(false);
      const orderId = await order();
      const { id } = await service.create(
        orderId.toString(),
        consumerId.toString(),
        { reason: OrderIssueReason.WRONG_OR_MISSING_ITEMS },
        undefined,
      );
      await mailer.beforeApplicationShutdown();

      // Ten failures in a row - twice the old cap - each one tried only once
      // its delay has passed, and never a tick early.
      for (let attempt = 1; attempt <= 10; attempt++) {
        const doc = await issueModel.findById(id).lean();
        expect(doc?.supportEmailAttempts).toBe(attempt);
        const claimedAt = doc?.supportEmailLastAttemptAt?.getTime() ?? 0;
        const delay = supportEmailRetryDelayMs(attempt);
        expect(doc?.supportEmailNextAttemptAt?.getTime()).toBe(claimedAt + delay);

        expect(await mailer.sendDue(new Date(claimedAt + delay - 1000))).toBe(0);
        expect(sendEmail).toHaveBeenCalledTimes(attempt);
        await mailer.sendDue(new Date(claimedAt + delay + 1000));
        expect(sendEmail).toHaveBeenCalledTimes(attempt + 1);
      }
      expect((await issueModel.findById(id).lean())?.supportEmailSentAt).toBeNull();

      sendEmail.mockResolvedValue(true);
      const doc = await issueModel.findById(id).lean();
      const due = (doc?.supportEmailNextAttemptAt?.getTime() ?? 0) + 1000;
      expect(await mailer.sendDue(new Date(due))).toBe(1);
      expect((await issueModel.findById(id).lean())?.supportEmailSentAt).toBeInstanceOf(Date);
    });

    it(`alerts Sentry once per case, at attempt ${SUPPORT_EMAIL_ALERT_AT_ATTEMPT}, with one fingerprint for the outbox`, async () => {
      await issueModel.deleteMany({});
      captureMessage.mockClear();
      sendEmail.mockResolvedValue(false);
      const id = (
        await issueModel.create({
          orderId: await order(),
          consumerId,
          establishmentId,
          reason: OrderIssueReason.WRONG_OR_MISSING_ITEMS,
        })
      )._id as Types.ObjectId;

      let at = Date.now();
      for (let attempt = 1; attempt <= SUPPORT_EMAIL_ALERT_AT_ATTEMPT + 3; attempt++) {
        await mailer.sendDue(new Date(at));
        expect(captureMessage).toHaveBeenCalledTimes(
          attempt >= SUPPORT_EMAIL_ALERT_AT_ATTEMPT ? 1 : 0,
        );
        at += supportEmailRetryDelayMs(attempt) + 1000;
      }
      expect((await issueModel.findById(id).lean())?.supportEmailAttempts).toBe(
        SUPPORT_EMAIL_ALERT_AT_ATTEMPT + 3,
      );
      const [message, level, context, fingerprint] = captureMessage.mock.calls[0] ?? [];
      expect(message).toContain(`order-issues/${String(id)}`);
      expect(level).toBe('error');
      expect(context).toMatchObject({
        supportOutbox: { kind: 'order-issues', attempts: SUPPORT_EMAIL_ALERT_AT_ATTEMPT },
      });
      expect(fingerprint).toEqual(['support-email-outbox-stuck']);
    });

    it('a sent email raises no alert', async () => {
      await issueModel.deleteMany({});
      captureMessage.mockClear();
      const orderId = await order();
      await service.create(
        orderId.toString(),
        consumerId.toString(),
        { reason: OrderIssueReason.WRONG_OR_MISSING_ITEMS },
        undefined,
      );
      await mailer.beforeApplicationShutdown();
      expect(sendEmail).toHaveBeenCalledTimes(1);
      expect(captureMessage).not.toHaveBeenCalled();
    });

    it('resumes a case the previous version gave up on after 5 attempts', async () => {
      await issueModel.deleteMany({});
      const orderId = await order();
      const { _id } = await issueModel.create({
        orderId,
        consumerId,
        establishmentId,
        reason: OrderIssueReason.WRONG_OR_MISSING_ITEMS,
      });
      // The old shape: no next-attempt stamp, the cap reached long ago.
      await issueModel.collection.updateOne(
        { _id },
        {
          $set: { supportEmailAttempts: 5, supportEmailLastAttemptAt: new Date(Date.now() - HOUR) },
          $unset: { supportEmailNextAttemptAt: '' },
        },
      );

      expect(await mailer.sendDue()).toBe(1);
      const doc = await issueModel.findById(_id).lean();
      expect(doc?.supportEmailSentAt).toBeInstanceOf(Date);
      expect(doc?.supportEmailAttempts).toBe(6);
    });

    it.each([
      ['a 3rd try that died mid-send (no failure was recorded for it)', 3],
      ['a case the previous version stopped at 5 attempts', 5],
    ])(
      '%s still raises the alert, on its next failure, and only once',
      async (_label, attempts) => {
        await issueModel.deleteMany({});
        captureMessage.mockClear();
        sendEmail.mockResolvedValue(false);
        const { _id } = await issueModel.create({
          orderId: await order(),
          consumerId,
          establishmentId,
          reason: OrderIssueReason.WRONG_OR_MISSING_ITEMS,
        });
        await issueModel.collection.updateOne(
          { _id },
          {
            $set: {
              supportEmailAttempts: attempts,
              supportEmailLastAttemptAt: new Date(Date.now() - HOUR),
            },
            $unset: { supportEmailNextAttemptAt: '', supportEmailAlertedAt: '' },
          },
        );

        await mailer.sendDue();
        expect(captureMessage).toHaveBeenCalledTimes(1);
        expect(captureMessage.mock.calls[0]?.[3]).toEqual(['support-email-outbox-stuck']);
        expect((await issueModel.findById(_id).lean())?.supportEmailAlertedAt).toBeInstanceOf(Date);

        const next =
          (await issueModel.findById(_id).lean())?.supportEmailNextAttemptAt?.getTime() ?? 0;
        await mailer.sendDue(new Date(next + 1000));
        expect(sendEmail).toHaveBeenCalledTimes(2);
        expect(captureMessage).toHaveBeenCalledTimes(1);
      },
    );

    it('a case whose order no longer exists is set aside with the reason, alerted once under its own fingerprint, and never retried', async () => {
      await issueModel.deleteMany({});
      captureMessage.mockClear();
      const { _id } = await issueModel.create({
        orderId: new Types.ObjectId(), // no such order
        consumerId,
        establishmentId,
        reason: OrderIssueReason.WRONG_OR_MISSING_ITEMS,
      });

      expect(await mailer.sendDue()).toBe(0);
      const doc = await issueModel.findById(_id).lean();
      expect(doc?.supportEmailNotSendable).toMatch(/not found/);
      expect(doc?.supportEmailSentAt).toBeNull();
      expect(sendEmail).not.toHaveBeenCalled();
      expect(captureMessage).toHaveBeenCalledTimes(1);
      expect(captureMessage.mock.calls[0]?.[0]).toContain(`order-issues/${String(_id)}`);
      expect(captureMessage.mock.calls[0]?.[3]).toEqual(['support-email-not-sendable']);

      // A day later: not claimed again, not alerted again.
      expect(await mailer.sendDue(new Date(Date.now() + 24 * HOUR))).toBe(0);
      expect((await issueModel.findById(_id).lean())?.supportEmailAttempts).toBe(1);
      expect(captureMessage).toHaveBeenCalledTimes(1);
    });

    it('leaves alone a case the previous version claimed inside the lease, and takes it after', async () => {
      await issueModel.deleteMany({});
      const orderId = await order();
      const { _id } = await issueModel.create({
        orderId,
        consumerId,
        establishmentId,
        reason: OrderIssueReason.WRONG_OR_MISSING_ITEMS,
      });
      const claimedAt = Date.now();
      await issueModel.collection.updateOne(
        { _id },
        {
          $set: { supportEmailAttempts: 1, supportEmailLastAttemptAt: new Date(claimedAt) },
          $unset: { supportEmailNextAttemptAt: '' },
        },
      );

      expect(await mailer.sendDue(new Date(claimedAt + SUPPORT_EMAIL_LEASE_MS - 1000))).toBe(0);
      expect(await mailer.sendDue(new Date(claimedAt + SUPPORT_EMAIL_LEASE_MS + 1000))).toBe(1);
    });

    it('a claimed send that never reports back is tried again after the lease, not the retry delay', async () => {
      await issueModel.deleteMany({});
      const id = (
        await issueModel.create({
          orderId: await order(),
          consumerId,
          establishmentId,
          reason: OrderIssueReason.WRONG_OR_MISSING_ITEMS,
        })
      )._id as Types.ObjectId;
      // The process died mid-send: the claim is written, no outcome ever is.
      const now = new Date();
      const claim = (
        mailer as unknown as {
          claim(m: unknown, id: Types.ObjectId, now: Date, extra: object): Promise<boolean>;
        }
      ).claim.bind(mailer);
      expect(await claim(issueModel, id, now, {})).toBe(true);

      expect(await mailer.sendDue(new Date(now.getTime() + SUPPORT_EMAIL_LEASE_MS - 1000))).toBe(0);
      expect(await mailer.sendDue(new Date(now.getTime() + SUPPORT_EMAIL_LEASE_MS + 1000))).toBe(1);
    });

    it('the immediate send and a sweep at the same moment send one email', async () => {
      await issueModel.deleteMany({});
      const orderId = await order();
      const doc = await issueModel.create({
        orderId,
        consumerId,
        establishmentId,
        reason: OrderIssueReason.WRONG_OR_MISSING_ITEMS,
      });
      await Promise.all([
        mailer.sendIssueReport(doc._id as Types.ObjectId),
        mailer.sendDue(new Date()),
      ]);
      expect(sendEmail).toHaveBeenCalledTimes(1);
    });

    it('emails consumer and merchant refund cases, not anomalous ones, and never a case from before the outbox launch', async () => {
      await issueModel.deleteMany({});
      await refundModel.deleteMany({});
      const orderId = await order({
        paymentProvider: 'konnect',
        status: OrderStatus.CANCELLED,
        paymentStatus: 'refund_pending',
        cancellationReason: 'Changed my mind',
      });
      const base = {
        orderId,
        requestedBy: consumerId,
        amount: 12,
        currency: 'TND',
        status: 'pending',
      };
      await refundModel.create({
        ...base,
        reason: 'consumer_cancel',
        providerReference: `c-${orderId.toString()}`,
      });
      await refundModel.create({
        ...base,
        reason: 'merchant_cancel',
        providerReference: `m-${orderId.toString()}`,
      });
      await refundModel.create({
        ...base,
        reason: 'anomalous_payment',
        providerReference: `a-${orderId.toString()}`,
      });
      // Written before the outbox existed (no supportEmail* at all), and
      // before its launch: history, never mailed.
      const legacy = await refundModel.collection.insertOne({
        ...base,
        reason: 'consumer_cancel',
        providerReference: `l-${orderId.toString()}`,
        createdAt: new Date(SUPPORT_OUTBOX_LAUNCH.getTime() - 1),
      });

      expect(await mailer.sendDue(new Date())).toBe(2);
      const subjects = sendEmail.mock.calls.map(c => c[0].subject).sort();
      expect(subjects).toEqual([
        expect.stringContaining('[Refund to process]'),
        expect.stringContaining('[Refund to process]'),
      ]);
      expect(sendEmail.mock.calls.map(c => c[0].html).join()).toContain('Changed my mind');
      expect(await refundModel.countDocuments({ supportEmailSentAt: { $type: 'date' } })).toBe(2);
      expect(await refundModel.collection.findOne({ _id: legacy.insertedId })).not.toHaveProperty(
        'supportEmailAttempts',
      );
    });

    it('a refund case the previous version wrote during the deploy (no outbox fields, after launch) is mailed once', async () => {
      await issueModel.deleteMany({});
      await refundModel.deleteMany({});
      const orderId = await order({
        paymentProvider: 'konnect',
        status: OrderStatus.CANCELLED,
        paymentStatus: 'refund_pending',
      });
      const { insertedId } = await refundModel.collection.insertOne({
        orderId,
        requestedBy: consumerId,
        amount: 12,
        currency: 'TND',
        status: 'pending',
        reason: 'merchant_cancel',
        providerReference: `d-${orderId.toString()}`,
        createdAt: new Date(),
      });

      expect(await mailer.sendDue(new Date())).toBe(1);
      expect(await mailer.sendDue(new Date(Date.now() + 2 * SUPPORT_EMAIL_LEASE_MS))).toBe(0);

      expect(sendEmail).toHaveBeenCalledTimes(1);
      const stored = await refundModel.collection.findOne({ _id: insertedId });
      expect(stored?.['supportEmailAttempts']).toBe(1);
      expect(stored?.['supportEmailSentAt']).toBeInstanceOf(Date);
    });

    it('the refund email names the amount in TND, the Konnect reference, why, and the order', async () => {
      await issueModel.deleteMany({});
      await refundModel.deleteMany({});
      const orderId = await order({
        paymentProvider: 'konnect',
        status: OrderStatus.CANCELLED,
        paymentStatus: 'refund_pending',
        pricing: { subtotal: 10.5, deliveryFee: 2, total: 12.5, currency: 'TND' },
      });
      const refundCase = await refundModel.create({
        orderId,
        requestedBy: consumerId,
        amount: 12.5,
        currency: 'TND',
        status: 'pending',
        reason: 'consumer_cancel',
        providerReference: `konnect-ref-${orderId.toString()}`,
      });

      expect(await mailer.sendRefundCase(refundCase._id as Types.ObjectId)).toBe(true);

      const mail = sendEmail.mock.calls[0]?.[0] as EmailOptions;
      const orderNumber = `ORD-${orderId.toString().slice(-8)}`;
      expect(mail.subject).toBe(`[Refund to process] ${orderNumber} - Cancelled by the consumer`);
      for (const body of [mail.html, mail.text ?? '']) {
        expect(body).toContain('Amount to refund');
        expect(body).toContain('12.500 TND');
        expect(body).toContain(`konnect-ref-${orderId.toString()}`);
        expect(body).toContain('Cancelled by the consumer');
        expect(body).toContain(orderNumber);
        expect(body).toContain(String(refundCase._id));
      }
      // The order total is also 12.500 TND, so pin the refund row itself.
      expect(mail.text).toContain('Amount to refund: 12.500 TND');
      expect(mail.idempotencyKey).toBe(`support-case-refund-requests-${String(refundCase._id)}`);
    });
  });

  // ─── Outbox robustness ────────────────────────────────────────────────────

  describe('support outbox under failure', () => {
    /** A stored report with no email sent yet, without create()'s immediate send. */
    const unsentIssue = async (
      overrides: Record<string, unknown> = {},
    ): Promise<Types.ObjectId> => {
      const orderId = await order();
      const doc = await issueModel.create({
        orderId,
        consumerId,
        establishmentId,
        reason: OrderIssueReason.WRONG_OR_MISSING_ITEMS,
        ...overrides,
      });
      return doc._id as Types.ObjectId;
    };
    const delayed = async (ms: number, value = true): Promise<boolean> => {
      const result = await new Promise<boolean>(resolve => setTimeout(() => resolve(value), ms));
      return result;
    };
    const restore: Array<() => void> = [];

    beforeEach(async () => {
      await issueModel.deleteMany({});
      await refundModel.deleteMany({});
    });

    afterEach(() => {
      for (const undo of restore.splice(0)) {
        undo();
      }
    });

    /** Shrinks one of the mailer's time limits for this test only. */
    const setLimit = (field: 'sendTimeoutMs' | 'sweepBudgetMs', value: number) => {
      const target = mailer as unknown as Record<string, number>;
      const before = target[field] as number;
      target[field] = value;
      restore.push(() => {
        target[field] = before;
      });
    };

    it('the due query is served by the { supportEmailSentAt, createdAt } index on both collections', async () => {
      const filter = (
        mailer as unknown as { dueFilter(now: Date): Record<string, unknown> }
      ).dueFilter(new Date());
      for (const model of [issueModel, refundModel] as unknown as Model<
        Record<string, unknown>
      >[]) {
        const plan = JSON.stringify(
          await model.find(filter).sort({ createdAt: 1 }).limit(50).explain('queryPlanner'),
        );
        expect(plan).toContain('"indexName":"supportEmailSentAt_1_createdAt_1"');
        expect(plan).not.toContain('COLLSCAN');
      }
    });

    it('each claim takes its own time, not the time the tick started', async () => {
      const first = await unsentIssue();
      const second = await unsentIssue();
      sendEmail.mockImplementation(async () => {
        const sent = await delayed(150);
        return sent;
      });

      expect(await mailer.sendDue()).toBe(2);

      const [a, b] = await Promise.all([
        issueModel.findById(first).lean(),
        issueModel.findById(second).lean(),
      ]);
      const gap =
        (b?.supportEmailLastAttemptAt?.getTime() ?? 0) -
        (a?.supportEmailLastAttemptAt?.getTime() ?? 0);
      expect(gap).toBeGreaterThanOrEqual(140);
    });

    it('a tick stops claiming once its time budget is spent; the rest waits, unclaimed', async () => {
      setLimit('sweepBudgetMs', 100);
      const ids = [await unsentIssue(), await unsentIssue(), await unsentIssue()];
      sendEmail.mockImplementation(async () => {
        const sent = await delayed(150);
        return sent;
      });

      expect(await mailer.sendDue()).toBe(1);

      const attempts = (
        await issueModel
          .find({ _id: { $in: ids } })
          .sort({ createdAt: 1 })
          .lean()
      ).map(d => d.supportEmailAttempts);
      expect(attempts).toEqual([1, 0, 0]);
      expect(sendEmail).toHaveBeenCalledTimes(1);
    });

    it('a send that hangs is abandoned after the timeout and counted as a failed attempt', async () => {
      setLimit('sendTimeoutMs', 100);
      const id = await unsentIssue();
      let release: (sent: boolean) => void = () => undefined;
      sendEmail.mockImplementation(async () => {
        const sent = await new Promise<boolean>(resolve => {
          release = resolve;
        });
        return sent;
      });

      const startedAt = Date.now();
      expect(await mailer.sendIssueReport(id)).toBe(false);
      expect(Date.now() - startedAt).toBeLessThan(1000);

      const doc = await issueModel.findById(id).lean();
      expect(doc?.supportEmailAttempts).toBe(1);
      expect(doc?.supportEmailSentAt).toBeNull();
      release(true); // the abandoned send finishing later changes nothing
      await new Promise(resolve => setImmediate(resolve));
      expect((await issueModel.findById(id).lean())?.supportEmailSentAt).toBeNull();
    });

    it("one item's claim throwing does not stop the tick", async () => {
      const broken = await unsentIssue();
      const healthy = await unsentIssue();
      const original = issueModel.findOneAndUpdate.bind(issueModel);
      const spy = jest.spyOn(issueModel, 'findOneAndUpdate').mockImplementation(((
        filter: { _id?: unknown },
        ...rest: unknown[]
      ) => {
        if (String(filter._id) === String(broken)) {
          throw new Error('claim exploded');
        }
        return (original as (...a: unknown[]) => unknown)(filter, ...rest);
      }) as never);
      restore.push(() => spy.mockRestore());

      expect(await mailer.sendDue()).toBe(1);

      expect((await issueModel.findById(healthy).lean())?.supportEmailSentAt).toBeInstanceOf(Date);
      expect((await issueModel.findById(broken).lean())?.supportEmailAttempts).toBe(0);
    });

    it("one item's failure bookkeeping throwing does not stop the tick", async () => {
      const failing = await unsentIssue();
      const healthy = await unsentIssue();
      sendEmail.mockImplementation(async (mail: EmailOptions) => {
        const ok = await Promise.resolve(!mail.idempotencyKey?.endsWith(String(failing)));
        return ok;
      });
      const original = issueModel.findById.bind(issueModel);
      const spy = jest.spyOn(issueModel, 'findById').mockImplementation(((id: unknown) => {
        const query = original(id as never);
        const select = query.select.bind(query);
        (query as unknown as { select: (arg: unknown) => unknown }).select = (arg: unknown) => {
          if (String(arg).includes('supportEmailAttempts')) {
            throw new Error('attempt count unreadable');
          }
          return select(arg as never);
        };
        return query;
      }) as never);
      restore.push(() => spy.mockRestore());

      expect(await mailer.sendDue()).toBe(1);
      expect((await issueModel.findById(healthy).lean())?.supportEmailSentAt).toBeInstanceOf(Date);
    });

    it('a report whose order is gone is a counted failure, and the tick goes on', async () => {
      const orphan = await unsentIssue({ orderId: new Types.ObjectId() });
      const healthy = await unsentIssue();

      expect(await mailer.sendDue()).toBe(1);

      expect((await issueModel.findById(orphan).lean())?.supportEmailAttempts).toBe(1);
      expect((await issueModel.findById(healthy).lean())?.supportEmailSentAt).toBeInstanceOf(Date);
    });

    it('sent but not marked sent: the retry carries the same idempotency key, so the provider does not mail twice', async () => {
      const id = await unsentIssue();
      const original = issueModel.updateOne.bind(issueModel);
      const spy = jest
        .spyOn(issueModel, 'updateOne')
        .mockImplementationOnce((async () => {
          await Promise.resolve();
          throw new Error('primary stepped down');
        }) as never)
        .mockImplementation(original as never);
      restore.push(() => spy.mockRestore());

      expect(await mailer.sendIssueReport(id)).toBe(true);
      expect((await issueModel.findById(id).lean())?.supportEmailSentAt).toBeNull();

      await mailer.sendDue(new Date(Date.now() + SUPPORT_EMAIL_LEASE_MS + 1000));

      expect(sendEmail).toHaveBeenCalledTimes(2);
      const keys = sendEmail.mock.calls.map(c => c[0].idempotencyKey);
      expect(keys).toEqual([`support-case-order-issues-${String(id)}`, keys[0]]);
      expect((await issueModel.findById(id).lean())?.supportEmailSentAt).toBeInstanceOf(Date);
    });

    it('when the signed photo link fails, the email still goes out and says the link is unavailable', async () => {
      const id = await unsentIssue({
        reason: OrderIssueReason.FOOD_SAFETY,
        photoPath: 'order-issues/x/photo.webp',
      });
      const spy = jest
        .spyOn(storage, 'getPrivateSignedUrl')
        .mockRejectedValueOnce(new Error('storage down'));
      restore.push(() => spy.mockRestore());

      expect(await mailer.sendIssueReport(id)).toBe(true);

      const mail = sendEmail.mock.calls[0]?.[0] as EmailOptions;
      expect(mail.html).toContain('Photo link unavailable');
      expect(mail.html).toContain('order-issues/x/photo.webp');
      expect(mail.html).not.toContain('Open the photo');
      expect(mail.text).toContain('Photo link unavailable');
      expect((await issueModel.findById(id).lean())?.supportEmailSentAt).toBeInstanceOf(Date);
    });
  });

  // ─── Reply-To ─────────────────────────────────────────────────────────────

  describe('Reply-To the consumer', () => {
    const reportBy = async (user: Record<string, unknown>): Promise<EmailOptions> => {
      const userId = new Types.ObjectId();
      await connection.collection('users').insertOne({
        _id: userId,
        firstName: 'Sami',
        lastName: 'Trabelsi',
        phoneNumber: '+21655555555',
        ...user,
      });
      const orderId = await order({ customerId: userId });
      const doc = await issueModel.create({
        orderId,
        consumerId: userId,
        establishmentId,
        reason: OrderIssueReason.WRONG_OR_MISSING_ITEMS,
      });
      expect(await mailer.sendIssueReport(doc._id as Types.ObjectId)).toBe(true);
      const mail = sendEmail.mock.calls.at(-1)?.[0] as EmailOptions;
      return mail;
    };

    it.each([
      ['deleted', { status: 'deleted', email: 'sami@test.local' }],
      ['anonymised', { status: 'anonymized', email: 'anonymized_x@deleted.local' }],
    ])(
      'an account that was %s gets no Reply-To, no contact details, and no "reply" line',
      async (_label, user) => {
        const mail = await reportBy(user);

        expect(mail).not.toHaveProperty('replyTo');
        expect(mail.html).toContain(CONSUMER_EMAIL_UNAVAILABLE);
        expect(mail.html).toContain(escapeHtml(NO_REPLY_NOTE));
        expect(mail.html).not.toContain(REPLY_NOTE);
        expect(mail.text).toContain(NO_REPLY_NOTE);
        expect(mail.html).not.toContain(user.email);
        expect(mail.html).not.toContain('+21655555555');
      },
    );

    it('an active account with no valid email gets no Reply-To, but its phone stays', async () => {
      const mail = await reportBy({ status: 'active', email: 'not-an-email' });

      expect(mail).not.toHaveProperty('replyTo');
      expect(mail.html).toContain(CONSUMER_EMAIL_UNAVAILABLE);
      expect(mail.html).not.toContain(REPLY_NOTE);
      expect(mail.html).toContain('+21655555555');
    });

    it('an active account with a valid email is the Reply-To', async () => {
      const mail = await reportBy({ status: 'active', email: 'sami.active@test.local' });

      expect(mail.replyTo).toBe('sami.active@test.local');
      expect(mail.html).toContain(REPLY_NOTE);
      expect(mail.text).toContain(REPLY_NOTE);
      expect(mail.html).not.toContain(CONSUMER_EMAIL_UNAVAILABLE);
    });
  });

  // ─── Order of checks ──────────────────────────────────────────────────────

  describe('order of checks (ownership, eligibility, photo, then duplicate)', () => {
    it('an invalid photo on an order already reported answers the photo error, not 409', async () => {
      const orderId = await order();
      await service.create(
        orderId.toString(),
        consumerId.toString(),
        { reason: OrderIssueReason.WRONG_OR_MISSING_ITEMS },
        undefined,
      );

      await expectCode(
        service.create(
          orderId.toString(),
          consumerId.toString(),
          { reason: OrderIssueReason.FOOD_SAFETY },
          photo(Buffer.from('not an image'), 'image/jpeg'),
        ),
        BadRequestException,
        'ORDER_ISSUE_PHOTO_INVALID',
      );
      expect(objectsFor(orderId)).toEqual([]);
      expect(await issueModel.countDocuments({ orderId })).toBe(1);
    });

    it('a missing required photo on an order already reported answers the photo error', async () => {
      const orderId = await order();
      await service.create(
        orderId.toString(),
        consumerId.toString(),
        { reason: OrderIssueReason.WRONG_OR_MISSING_ITEMS },
        undefined,
      );
      await expectCode(
        service.create(
          orderId.toString(),
          consumerId.toString(),
          { reason: OrderIssueReason.NOT_AS_DESCRIBED },
          undefined,
        ),
        BadRequestException,
        'ORDER_ISSUE_PHOTO_REQUIRED',
      );
    });

    it("an invalid photo on someone else's order is refused for ownership first", async () => {
      const orderId = await order();
      await expectCode(
        service.create(
          orderId.toString(),
          otherConsumerId.toString(),
          { reason: OrderIssueReason.FOOD_SAFETY },
          photo(Buffer.from('not an image'), 'image/jpeg'),
        ),
        ForbiddenException,
        'ACCESS_DENIED',
      );
    });

    it('an invalid photo on an ineligible order is refused for eligibility first', async () => {
      const orderId = await order({ status: OrderStatus.CANCELLED });
      await expectCode(
        service.create(
          orderId.toString(),
          consumerId.toString(),
          { reason: OrderIssueReason.FOOD_SAFETY },
          photo(Buffer.from('not an image'), 'image/jpeg'),
        ),
        BadRequestException,
        'ORDER_ISSUE_NOT_ELIGIBLE',
      );
    });
  });

  // ─── HTTP: guards, multer, id validation ──────────────────────────────────

  describe('over HTTP', () => {
    let app: INestApplication;
    let baseUrl: string;

    /** Stands in for JwtAuthGuard: the caller is whoever `x-test-user` names. */
    const testAuth: CanActivate = {
      canActivate: (context: ExecutionContext) => {
        const req = context.switchToHttp().getRequest<{
          headers: Record<string, string | undefined>;
          user?: unknown;
        }>();
        const [userId, role] = (req.headers['x-test-user'] ?? '').split(':');
        if (!userId) {
          return false;
        }
        req.user = { userId, role, email: 'x@test.local' };
        return true;
      },
    };

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        controllers: [OrderIssuesController],
        providers: [{ provide: OrderIssuesService, useValue: service }],
      })
        .overrideGuard(JwtAuthGuard)
        .useValue(testAuth)
        .overrideGuard(UserThrottlerGuard)
        .useValue({ canActivate: () => true })
        .compile();
      app = moduleRef.createNestApplication({ logger: false });
      app.useGlobalFilters(new AllExceptionsFilter());
      app.useGlobalInterceptors(new TransformInterceptor());
      app.useGlobalPipes(createAppValidationPipe());
      await app.listen(0, '127.0.0.1');
      baseUrl = await app.getUrl();
    });

    afterAll(async () => {
      await app.close();
    });

    const post = async (
      orderId: string,
      fields: Record<string, string>,
      file?: { name: string; bytes: Buffer; type: string; field?: string },
      user = `${consumerId.toString()}:${UserRole.CONSUMER}`,
    ) => {
      const form = new FormData();
      for (const [k, v] of Object.entries(fields)) {
        form.append(k, v);
      }
      if (file) {
        form.append(
          file.field ?? 'photo',
          new Blob([new Uint8Array(file.bytes)], { type: file.type }),
          file.name,
        );
      }
      const res = await fetch(`${baseUrl}/orders/${orderId}/issues`, {
        method: 'POST',
        headers: { 'x-test-user': user },
        body: form,
      });
      const body = (await res.json()) as Record<string, unknown>;
      return { status: res.status, body };
    };

    it('stores a report from a multipart request and answers 201 with the report', async () => {
      const orderId = await order();
      const res = await post(
        orderId.toString(),
        { reason: OrderIssueReason.FOOD_SAFETY, description: 'Smells off' },
        { name: 'p.jpg', bytes: await jpegWithExif(300, 200), type: 'image/jpeg' },
      );
      expect(res.status).toBe(201);
      expect(res.body['data']).toMatchObject({
        reason: OrderIssueReason.FOOD_SAFETY,
        status: 'open',
      });
      expect(objectsFor(orderId)).toHaveLength(1);
    });

    it('a photo over 8 MB is cut off by multer with 413, before anything is stored', async () => {
      const orderId = await order();
      const res = await post(
        orderId.toString(),
        { reason: OrderIssueReason.FOOD_SAFETY },
        {
          name: 'big.jpg',
          bytes: Buffer.alloc(ORDER_ISSUE_PHOTO_MAX_BYTES + 1, 1),
          type: 'image/jpeg',
        },
      );
      expect(res.status).toBe(413);
      expect(JSON.stringify(res.body)).toContain('PAYLOAD_TOO_LARGE');
      expect(objectsFor(orderId)).toEqual([]);
      expect(await issueModel.countDocuments({ orderId })).toBe(0);
    });

    it('a malformed order id is 400 INVALID_ID', async () => {
      const res = await post('not-an-id', {
        reason: OrderIssueReason.OTHER,
        description: 'Long enough text',
      });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain('INVALID_ID');
    });

    it('an unknown reason is refused by validation', async () => {
      const orderId = await order();
      const res = await post(orderId.toString(), { reason: 'refund_me_please' });
      expect(res.status).toBe(400);
    });

    it('a merchant cannot report', async () => {
      const orderId = await order();
      const res = await post(
        orderId.toString(),
        { reason: OrderIssueReason.WRONG_OR_MISSING_ITEMS },
        undefined,
        `${consumerId.toString()}:${UserRole.MERCHANT}`,
      );
      expect(res.status).toBe(403);
      expect(await issueModel.countDocuments({ orderId })).toBe(0);
    });

    it('GET /orders/:orderId/issue answers data: null, then the report', async () => {
      const orderId = await order();
      const get = async () => {
        const res = await fetch(`${baseUrl}/orders/${orderId.toString()}/issue`, {
          headers: { 'x-test-user': `${consumerId.toString()}:${UserRole.CONSUMER}` },
        });
        const body = (await res.json()) as Record<string, unknown>;
        return { status: res.status, body };
      };
      expect(await get()).toMatchObject({ status: 200, body: { data: null } });
      await post(orderId.toString(), { reason: OrderIssueReason.WRONG_OR_MISSING_ITEMS });
      const after = await get();
      expect(after.status).toBe(200);
      expect(Object.keys(after.body['data'] as object).sort()).toEqual([
        'createdAt',
        'id',
        'reason',
        'status',
      ]);
    });
  });
});
