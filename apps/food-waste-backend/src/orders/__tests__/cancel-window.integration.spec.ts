/**
 * The 30-minute cancel window for orders paid online, on a real replica set
 * (`.claude/work/order-issue-reports.md`, "Cancel window").
 *
 * Real code end to end: KonnectOrderService.handleOrderWebhook writes `paidAt`
 * in the paid transition; OrdersService.cancel reads the order through its real
 * populated `findById` (so the projection must carry `paidAt`), applies the
 * shared `canCancelPaidOrder`, and opens the refund case through the real
 * KonnectOrderService.processRefundRequest; the committed case reaches
 * SupportCaseMailerService through EventEmitter2. Stubbed: Konnect's API, the
 * mail provider, and the legacy RefundService (cash path, not under test).
 *
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import { OrderStatus, UserRole } from '@foodwaste/shared';
import { BadRequestException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DateTime } from 'luxon';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { OrderManagementService } from '../../admin/services/order-management.service';
import type { EmailService } from '../../email/email.service';
import type { EmailOptions } from '../../email/interfaces/email-service.interface';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import {
  REFUND_CASE_OPENED,
  type RefundCaseOpenedEvent,
} from '../../order-issues/order-issues.events';
import { OrderIssueSchema } from '../../order-issues/schemas/order-issue.schema';
import { SupportCaseMailerService } from '../../order-issues/support-case-mailer.service';
import { MerchantWalletSchema } from '../../payments/schemas/merchant-wallet.schema';
import { PaymentAttemptSchema } from '../../payments/schemas/payment-attempt.schema';
import { PaymentSchema } from '../../payments/schemas/payment.schema';
import { PlatformTransactionSchema } from '../../payments/schemas/platform-transaction.schema';
import { RefundRequestSchema } from '../../payments/schemas/refund-request.schema';
import { WalletTransactionSchema } from '../../payments/schemas/wallet-transaction.schema';
import { KonnectOrderService } from '../../payments/services/konnect-order.service';
import { UserSchema } from '../../users/schemas/user.schema';
import { OrdersService } from '../order.service';
import { OrderSchema, type OrderDocument } from '../schemas/order.schema';
import { PICKUP_TIMEZONE } from '../utils/pickup-time.util';

const MONGO_URI = requireMongoTestUri();
const MINUTE = 60 * 1000;
const SUBTOTAL = 12;

describe('Cancel window for orders paid online - against a real MongoDB replica set', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let offerModel: Model<Record<string, unknown>>;
  let attemptModel: Model<Record<string, unknown>>;
  let refundModel: Model<Record<string, unknown>>;
  let walletModel: Model<Record<string, unknown>>;
  let konnect: KonnectOrderService;
  let orders: OrdersService;
  let mailer: SupportCaseMailerService;

  const sendEmail = jest.fn<Promise<boolean>, [EmailOptions]>();
  const refundService = {
    processCancelledOrderRefund: jest.fn(),
    scheduleRefundRetry: jest.fn(),
    processFullRefund: jest.fn(),
  };
  const konnectPayments = new Map<string, 'pending' | 'completed'>();
  const noop = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

  // ─── Fixtures ─────────────────────────────────────────────────────────────

  interface Placed {
    orderId: Types.ObjectId;
    offerId: Types.ObjectId;
    customerId: Types.ObjectId;
    merchantId: Types.ObjectId;
    establishmentId: Types.ObjectId;
    ref: string;
  }

  const place = async (opts: {
    status: OrderStatus;
    online: boolean;
    paidAgoMs?: number | null;
    deliveryMode?: 'pickup' | 'delivery';
    pickupInMs?: number;
  }): Promise<Placed> => {
    const orderId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    const customerId = new Types.ObjectId();
    const merchantId = new Types.ObjectId();
    const establishmentId = new Types.ObjectId();
    const ref = `ref-${orderId.toString()}`;
    // A slot is a wall-clock time at the shop, in Tunis, whatever zone this runs in.
    const pickupAt = new Date(
      Math.floor((Date.now() + (opts.pickupInMs ?? 24 * 60 * MINUTE)) / MINUTE) * MINUTE,
    );
    const slotStart = DateTime.fromJSDate(pickupAt, { zone: PICKUP_TIMEZONE }).toFormat('HH:mm');

    await connection.collection('users').insertMany([
      {
        _id: customerId,
        firstName: 'Amel',
        lastName: 'Test',
        email: `c-${orderId.toString()}@test.local`,
      },
      {
        _id: merchantId,
        firstName: 'Merchant',
        lastName: 'Test',
        email: `m-${orderId.toString()}@test.local`,
      },
    ]);
    await connection.collection('establishments').insertOne({
      _id: establishmentId,
      name: 'Patisserie Test',
      ownerId: merchantId,
      email: 'shop@test.local',
      phoneNumber: '+21670000000',
    });
    await offerModel.collection.insertOne({
      _id: offerId,
      title: 'Surprise bag',
      totalQuantity: 10,
      reservedQuantity: 1,
      soldQuantity: 0,
      status: 'active',
    } as never);
    await orderModel.collection.insertOne({
      _id: orderId,
      orderNumber: `ORD-${orderId.toString().slice(-8)}`,
      customerId,
      merchantId,
      establishmentId,
      status: opts.status,
      deliveryMode: opts.deliveryMode ?? 'pickup',
      paymentStatus:
        opts.online && opts.status !== OrderStatus.PENDING_PAYMENT ? 'paid' : 'pending',
      ...(opts.online ? { paymentProvider: 'konnect' } : {}),
      ...(opts.online && typeof opts.paidAgoMs === 'number'
        ? { paidAt: new Date(Date.now() - opts.paidAgoMs) }
        : {}),
      paymentSession: { provider: 'konnect', reference: ref, payUrl: `https://pay.test/${ref}` },
      paymentDetails: {
        method: opts.online ? 'online' : 'cash_on_pickup',
        amount: SUBTOTAL,
        currency: 'TND',
      },
      pricing: {
        subtotal: SUBTOTAL,
        discountAmount: 0,
        taxAmount: 0,
        deliveryFee: 0,
        total: SUBTOTAL,
        currency: 'TND',
      },
      items: [
        {
          offerId,
          offerTitle: 'Surprise bag',
          quantity: 1,
          unitPrice: SUBTOTAL,
          totalPrice: SUBTOTAL,
          originalPrice: 30,
          discountAmount: 18,
        },
      ],
      expiresAt: new Date(pickupAt.getTime() + 90 * MINUTE),
      pickupDetails: {
        timeSlot: { startTime: slotStart, endTime: '23:59' },
        scheduledDate: pickupAt,
        pickupCode: orderId.toString().slice(-6),
        qrCode: `QR-${orderId.toString()}`,
      },
      createdAt: new Date(),
    } as never);
    if (opts.online) {
      await attemptModel.collection.insertOne({
        orderId,
        attemptNumber: 1,
        provider: 'konnect',
        reference: ref,
        amount: SUBTOTAL,
        currency: 'TND',
        status: opts.status === OrderStatus.PENDING_PAYMENT ? 'pending' : 'paid',
        active: opts.status === OrderStatus.PENDING_PAYMENT,
        providerExpiresAt: new Date(Date.now() + 10 * MINUTE),
      } as never);
    }
    return { orderId, offerId, customerId, merchantId, establishmentId, ref };
  };

  const cancelAs = async (p: Placed, role: UserRole): Promise<OrderDocument> => {
    const userId =
      role === UserRole.CONSUMER
        ? p.customerId.toString()
        : role === UserRole.MERCHANT
          ? p.merchantId.toString()
          : new Types.ObjectId().toString();
    const order = await orders.cancel(
      p.orderId.toString(),
      { reason: 'Changed my mind' } as never,
      userId,
      role,
    );
    return order;
  };

  const snapshot = async (p: Placed) => {
    const o = await orderModel.findById(p.orderId).lean();
    const offer = await offerModel.collection.findOne({ _id: p.offerId });
    return {
      status: o?.status,
      paymentStatus: o?.paymentStatus,
      paidAt: o?.paidAt?.getTime(),
      reserved: offer?.['reservedQuantity'] as number,
      refundCases: await refundModel.countDocuments({ orderId: p.orderId }),
    };
  };

  const expectWindowClosed = async (promise: Promise<unknown>) => {
    const error = (await promise.catch((e: unknown) => e)) as BadRequestException;
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getResponse()).toMatchObject({ code: 'CANCEL_WINDOW_CLOSED' });
  };

  // ─── Setup ────────────────────────────────────────────────────────────────

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `cancel_window_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();

    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<
      Record<string, unknown>
    >;
    attemptModel = connection.model('PaymentAttempt', PaymentAttemptSchema) as unknown as Model<
      Record<string, unknown>
    >;
    refundModel = connection.model('RefundRequest', RefundRequestSchema) as unknown as Model<
      Record<string, unknown>
    >;
    walletModel = connection.model('MerchantWallet', MerchantWalletSchema) as unknown as Model<
      Record<string, unknown>
    >;
    const walletTxModel = connection.model('WalletTransaction', WalletTransactionSchema);
    const platformTxModel = connection.model('PlatformTransaction', PlatformTransactionSchema);
    const establishmentModel = connection.model('Establishment', EstablishmentSchema);
    const userModel = connection.model('User', UserSchema);
    const issueModel = connection.model('OrderIssue', OrderIssueSchema);
    const paymentModel = connection.model('Payment', PaymentSchema);

    for (const m of [
      orderModel,
      offerModel,
      attemptModel,
      refundModel,
      walletModel,
      walletTxModel,
      platformTxModel,
      establishmentModel,
      userModel,
      issueModel,
      paymentModel,
    ] as unknown as Model<never>[]) {
      await m.createCollection();
      await m.syncIndexes();
    }

    konnect = Object.create(KonnectOrderService.prototype) as KonnectOrderService;
    Object.assign(konnect, {
      connection,
      orderModel,
      paymentAttemptModel: attemptModel,
      walletModel,
      walletTxModel,
      platformTxModel,
      establishmentModel,
      refundRequestModel: refundModel,
      logger: noop(),
      konnectService: {
        getPaymentDetails: jest.fn(async (ref: string) => {
          const status = await Promise.resolve(konnectPayments.get(ref) ?? 'pending');
          return { payment: { status, amount: SUBTOTAL * 1000, id: `kp-${ref}` } };
        }),
      },
    });

    mailer = new SupportCaseMailerService(
      issueModel as never,
      refundModel as never,
      orderModel as never,
      establishmentModel as never,
      userModel as never,
      { sendEmail } as unknown as EmailService,
      {} as never, // storage: refund emails carry no photo
      { get: (_key: string, fallback?: unknown) => fallback } as never,
      { captureMessage: jest.fn() } as never, // sentry
    );
    const eventEmitter = new EventEmitter2();
    eventEmitter.on(REFUND_CASE_OPENED, (event: RefundCaseOpenedEvent) => {
      mailer.onRefundCaseOpened(event);
    });

    orders = Object.create(OrdersService.prototype) as OrdersService;
    Object.assign(orders, {
      orderModel,
      offerModel,
      paymentAttemptModel: attemptModel,
      paymentModel,
      refundService,
      konnectOrderService: konnect,
      eventEmitter,
      appLogger: noop(),
      cacheService: { delByPrefix: jest.fn().mockResolvedValue(undefined) },
    });
  }, 60_000);

  beforeEach(() => {
    sendEmail.mockReset();
    sendEmail.mockResolvedValue(true);
    refundService.processCancelledOrderRefund.mockReset();
    refundService.processCancelledOrderRefund.mockResolvedValue({
      success: true,
      amount: SUBTOTAL,
    });
  });

  afterEach(async () => {
    await mailer.beforeApplicationShutdown();
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  // ─── paidAt ───────────────────────────────────────────────────────────────

  describe('paidAt', () => {
    it('is written by the paid transition itself, and the window then works end to end', async () => {
      const p = await place({ status: OrderStatus.PENDING_PAYMENT, online: true });
      konnectPayments.set(p.ref, 'completed');

      const before = Date.now();
      await konnect.handleOrderWebhook(p.ref);
      const after = Date.now();

      const paid = await orderModel.findById(p.orderId).lean();
      expect(paid).toMatchObject({ status: OrderStatus.RESERVED, paymentStatus: 'paid' });
      expect(paid?.paidAt?.getTime()).toBeGreaterThanOrEqual(before);
      expect(paid?.paidAt?.getTime()).toBeLessThanOrEqual(after);
      // The merchant was credited by the same payment.
      expect(
        (await walletModel.findOne({ establishmentId: p.establishmentId }).lean())?.[
          'pendingBalance'
        ],
      ).toBe(SUBTOTAL);

      // Minutes later the consumer changes their mind: refunded exactly as before.
      await cancelAs(p, UserRole.CONSUMER);

      expect(await snapshot(p)).toMatchObject({
        status: OrderStatus.CANCELLED,
        paymentStatus: 'refund_pending',
        reserved: 0,
        refundCases: 1,
      });
      const refundCase = await refundModel.findOne({ orderId: p.orderId }).lean();
      expect(refundCase).toMatchObject({
        reason: 'consumer_cancel',
        providerReference: p.ref,
        amount: SUBTOTAL,
      });
      // The sale is reversed on the right wallet, with plain ids on the REFUND
      // row, although cancel() hands the refund a populated order.
      const refundRow = await connection
        .collection('wallet_transactions')
        .findOne({ orderId: p.orderId, type: 'REFUND' });
      expect(refundRow?.['establishmentId']).toEqual(p.establishmentId);
      expect(refundRow?.['merchantId']).toEqual(p.merchantId);
      expect(refundRow?.['amount']).toBe(-SUBTOTAL);
      expect(
        (await walletModel.findOne({ establishmentId: p.establishmentId }).lean())?.[
          'pendingBalance'
        ],
      ).toBe(0);

      // Support hears about it, once, after the cancellation committed.
      await mailer.beforeApplicationShutdown();
      expect(sendEmail).toHaveBeenCalledTimes(1);
      expect(sendEmail.mock.calls[0]?.[0].subject).toContain('[Refund to process]');
      expect(sendEmail.mock.calls[0]?.[0].subject).toContain('Cancelled by the consumer');
      expect(
        (await refundModel.findOne({ orderId: p.orderId }).lean())?.['supportEmailSentAt'],
      ).toBeInstanceOf(Date);
    });

    it('is not written when the payment lands on an order already closed', async () => {
      const p = await place({ status: OrderStatus.PENDING_PAYMENT, online: true });
      await orderModel.updateOne({ _id: p.orderId }, { status: OrderStatus.CANCELLED });
      konnectPayments.set(p.ref, 'completed');

      await konnect.handleOrderWebhook(p.ref);

      const closed = await orderModel.findById(p.orderId).lean();
      expect(closed?.status).toBe(OrderStatus.CANCELLED);
      expect(closed?.paidAt).toBeUndefined();
    });
  });

  // ─── Consumer ─────────────────────────────────────────────────────────────

  /**
   * The window follows the person who placed the order, not the role on the
   * account: a customer whose account became a driver or a location manager
   * used to skip the window, and their refund was opened as a store cancel.
   */
  describe.each([UserRole.DRIVER, UserRole.LOCATION_MANAGER])(
    "the order's customer whose account role is now %s",
    role => {
      const cancelAsCustomerWith = async (p: Placed): Promise<OrderDocument> => {
        const order = await orders.cancel(
          p.orderId.toString(),
          { reason: 'Changed my mind' } as never,
          p.customerId.toString(),
          role,
        );
        return order;
      };

      it('45 minutes after payment: refused like any consumer, nothing changes', async () => {
        const p = await place({
          status: OrderStatus.RESERVED,
          online: true,
          paidAgoMs: 45 * MINUTE,
        });
        const before = await snapshot(p);

        await expectWindowClosed(cancelAsCustomerWith(p));

        expect(await snapshot(p)).toEqual(before);
      });

      it('inside the window: cancelled, and the refund case is a consumer cancel', async () => {
        const p = await place({
          status: OrderStatus.RESERVED,
          online: true,
          paidAgoMs: 10 * MINUTE,
        });

        await cancelAsCustomerWith(p);

        expect((await snapshot(p)).status).toBe(OrderStatus.CANCELLED);
        const refundCase = await refundModel.findOne({ orderId: p.orderId }).lean();
        expect(refundCase?.['reason']).toBe('consumer_cancel');
      });
    },
  );

  describe('a consumer cancelling an order paid online', () => {
    it('29 minutes after payment: cancelled and refunded', async () => {
      const p = await place({ status: OrderStatus.RESERVED, online: true, paidAgoMs: 29 * MINUTE });
      await cancelAs(p, UserRole.CONSUMER);
      expect(await snapshot(p)).toMatchObject({
        status: OrderStatus.CANCELLED,
        paymentStatus: 'refund_pending',
        reserved: 0,
        refundCases: 1,
      });
    });

    it('inside the window, after the shop was deleted: still cancelled, refunded and reversed', async () => {
      // Paid for real, so the SALE row and the pending credit exist.
      const p = await place({ status: OrderStatus.PENDING_PAYMENT, online: true });
      konnectPayments.set(p.ref, 'completed');
      await konnect.handleOrderWebhook(p.ref);
      // cancel()'s findById then has no establishment to populate and drops the
      // field. The reversal must come from the SALE row, not the order.
      await connection.collection('establishments').deleteOne({ _id: p.establishmentId });

      await cancelAs(p, UserRole.CONSUMER);

      expect(await snapshot(p)).toMatchObject({
        status: OrderStatus.CANCELLED,
        paymentStatus: 'refund_pending',
        refundCases: 1,
      });
      const refundRow = await connection
        .collection('wallet_transactions')
        .findOne({ orderId: p.orderId, type: 'REFUND' });
      expect(refundRow?.['establishmentId']).toEqual(p.establishmentId);
      expect(refundRow?.['amount']).toBe(-SUBTOTAL);
      expect(
        (await walletModel.findOne({ establishmentId: p.establishmentId }).lean())?.[
          'pendingBalance'
        ],
      ).toBe(0);
    });

    it('a delivery order before a driver takes it, inside the window: cancelled', async () => {
      const p = await place({
        status: OrderStatus.CONFIRMED,
        online: true,
        paidAgoMs: 5 * MINUTE,
        deliveryMode: 'delivery',
      });
      await cancelAs(p, UserRole.CONSUMER);
      expect(await snapshot(p)).toMatchObject({ status: OrderStatus.CANCELLED, refundCases: 1 });
    });

    it.each([
      [
        'exactly 30 minutes after payment',
        { status: OrderStatus.RESERVED, paidAgoMs: 30 * MINUTE },
      ],
      ['45 minutes after payment', { status: OrderStatus.RESERVED, paidAgoMs: 45 * MINUTE }],
      ['paid before paidAt existed (no window)', { status: OrderStatus.RESERVED, paidAgoMs: null }],
      [
        'ready for pickup, even inside the window',
        { status: OrderStatus.READY_FOR_PICKUP, paidAgoMs: 5 * MINUTE },
      ],
    ])('%s: refused with CANCEL_WINDOW_CLOSED and nothing changes', async (_label, opts) => {
      const p = await place({ ...opts, online: true });
      const before = await snapshot(p);

      await expectWindowClosed(cancelAs(p, UserRole.CONSUMER));

      expect(await snapshot(p)).toEqual(before);
      expect(before).toMatchObject({
        status: opts.status,
        paymentStatus: 'paid',
        reserved: 1,
        refundCases: 0,
      });
      await mailer.beforeApplicationShutdown();
      expect(sendEmail).not.toHaveBeenCalled();
    });
  });

  // ─── Unchanged paths ──────────────────────────────────────────────────────

  /**
   * The app decides its cancel and report buttons from the order detail read
   * (GET /orders/:id -> findById -> ORDER_DETAIL_FIELDS). A delivered order
   * carries only `deliveredAt` (driver-cash.service.ts), so a projection that
   * dropped it would hide "Report a problem" on every delivery.
   */
  describe('the order detail read carries the support timestamps', () => {
    it.each(['paidAt', 'pickedUpAt', 'deliveredAt'] as const)('%s', async field => {
      const p = await place({
        status: OrderStatus.DELIVERED,
        online: true,
        deliveryMode: 'delivery',
      });
      const at = new Date(Date.now() - 5 * MINUTE);
      await orderModel.collection.updateOne({ _id: p.orderId }, { $set: { [field]: at } });

      const read = await orders.findById(
        p.orderId.toString(),
        p.customerId.toString(),
        UserRole.CONSUMER,
      );

      expect(new Date(read[field] as Date).getTime()).toBe(at.getTime());
    });
  });

  describe('unchanged', () => {
    it.each([UserRole.MERCHANT, UserRole.ADMIN])(
      'a %s may still cancel a paid order hours after payment, and support is emailed',
      async role => {
        const p = await place({
          status: OrderStatus.RESERVED,
          online: true,
          paidAgoMs: 3 * 60 * MINUTE,
        });
        await cancelAs(p, role);
        expect(await snapshot(p)).toMatchObject({
          status: OrderStatus.CANCELLED,
          paymentStatus: 'refund_pending',
          reserved: 0,
          refundCases: 1,
        });
        expect((await refundModel.findOne({ orderId: p.orderId }).lean())?.['reason']).toBe(
          'merchant_cancel',
        );
        await mailer.beforeApplicationShutdown();
        expect(sendEmail).toHaveBeenCalledTimes(1);
        expect(sendEmail.mock.calls[0]?.[0].subject).toContain('[Refund to process]');
      },
    );

    it('closing the account cancels a paid order and support is emailed about the refund at once', async () => {
      const p = await place({
        // RESERVED is not in ACCOUNT_CLOSURE_CANCELLABLE (see the spec Decisions).
        status: OrderStatus.CONFIRMED,
        online: true,
        paidAgoMs: 3 * 60 * MINUTE,
      });

      const cancelled = await orders.cancelUserPendingOrders(
        p.customerId.toString(),
        'Account deleted by the user',
      );

      expect(cancelled).toBe(1);
      expect(await snapshot(p)).toMatchObject({
        status: OrderStatus.CANCELLED,
        paymentStatus: 'refund_pending',
        reserved: 0,
        refundCases: 1,
      });
      // By the event, not the sweep: no sendDue() here.
      await mailer.beforeApplicationShutdown();
      expect(sendEmail).toHaveBeenCalledTimes(1);
      const mail = sendEmail.mock.calls[0]?.[0] as EmailOptions;
      expect(mail.subject).toBe(
        `[Refund to process] ORD-${p.orderId.toString().slice(-8)} - Cancelled by the store or the TFTW team`,
      );
      expect(mail.html).toContain('12.000 TND');
      expect(mail.html).toContain(p.ref);
      expect(mail.html).toContain('Account deleted by the user');
      expect(
        (await refundModel.findOne({ orderId: p.orderId }).lean())?.['supportEmailSentAt'],
      ).toBeInstanceOf(Date);
    });

    it('an admin cancel of a paid order emits nothing, and the sweep mails its refund case', async () => {
      const p = await place({
        status: OrderStatus.RESERVED,
        online: true,
        paidAgoMs: 3 * 60 * MINUTE,
      });
      const adminId = new Types.ObjectId().toString();
      const admin = Object.create(OrderManagementService.prototype) as OrderManagementService;
      Object.assign(admin, {
        orderModel,
        offerModel,
        konnectOrderService: konnect,
        auditService: { createAuditLog: jest.fn().mockResolvedValue(undefined) },
        logger: noop(),
        getOrderDetail: jest.fn().mockResolvedValue({}),
      });

      await admin.adminCancelOrder(
        p.orderId.toString(),
        { reason: 'Store reported it cannot serve' } as never,
        { adminId, adminEmail: 'admin@test.local', ipAddress: '127.0.0.1', userAgent: 'jest' },
      );

      const refundCase = await refundModel.findOne({ orderId: p.orderId }).lean();
      expect(refundCase).toMatchObject({ reason: 'merchant_cancel', amount: SUBTOTAL });
      await mailer.beforeApplicationShutdown();
      expect(sendEmail).not.toHaveBeenCalled();

      // The next sweep tick finds it.
      expect(await mailer.sendDue()).toBeGreaterThanOrEqual(1);
      const mailed = sendEmail.mock.calls.map(c => c[0]).filter(m => m.html.includes(p.ref));
      expect(mailed).toHaveLength(1);
      expect(mailed[0]?.subject).toContain('[Refund to process]');
      expect(
        (await refundModel.findOne({ orderId: p.orderId }).lean())?.['supportEmailSentAt'],
      ).toBeInstanceOf(Date);
    });

    it('a consumer cancelling a cash order more than an hour before pickup: cancelled as before', async () => {
      const p = await place({ status: OrderStatus.RESERVED, online: false });
      await cancelAs(p, UserRole.CONSUMER);
      expect(await snapshot(p)).toMatchObject({
        status: OrderStatus.CANCELLED,
        reserved: 0,
        refundCases: 0,
      });
      expect(refundService.processCancelledOrderRefund).toHaveBeenCalledTimes(1);
    });

    it('a consumer cancelling a cash order in the hour before pickup: the old rule still refuses it', async () => {
      const p = await place({
        status: OrderStatus.RESERVED,
        online: false,
        pickupInMs: 20 * MINUTE,
      });
      const error = (await cancelAs(p, UserRole.CONSUMER).catch(
        (e: unknown) => e,
      )) as BadRequestException;
      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.getResponse()).toMatchObject({ code: 'CANCELLATION_WINDOW_CLOSED' });
      expect(await snapshot(p)).toMatchObject({ status: OrderStatus.RESERVED, reserved: 1 });
    });
  });

  // The API runs in UTC, and so does Jest (packages/jest-config/global-setup-tz.js).
  // The slot used to be read as a UTC time, an hour after the real one in
  // Tunis, so the window closed at the pickup itself. The fixture above used
  // getHours() in the same zone, so it agreed with the bug.
  describe('the hour before pickup, in the zone the API runs in', () => {
    it('runs in UTC, where a slot read in the server zone is an hour late', () => {
      expect(new Date(Date.UTC(2026, 9, 24, 17)).getHours()).toBe(17);
    });

    it('50 minutes before a cash pickup in Tunis: refused, nothing changes', async () => {
      const p = await place({
        status: OrderStatus.RESERVED,
        online: false,
        pickupInMs: 50 * MINUTE,
      });
      const error = (await cancelAs(p, UserRole.CONSUMER).catch(
        (e: unknown) => e,
      )) as BadRequestException;
      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.getResponse()).toMatchObject({ code: 'CANCELLATION_WINDOW_CLOSED' });
      expect(await snapshot(p)).toMatchObject({ status: OrderStatus.RESERVED, reserved: 1 });
    });

    it('70 minutes before: cancelled', async () => {
      const p = await place({
        status: OrderStatus.RESERVED,
        online: false,
        pickupInMs: 70 * MINUTE,
      });
      await cancelAs(p, UserRole.CONSUMER);
      expect(await snapshot(p)).toMatchObject({ status: OrderStatus.CANCELLED, reserved: 0 });
    });
  });
});
