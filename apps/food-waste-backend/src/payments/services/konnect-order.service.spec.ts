/* eslint-disable require-await */
import { BadRequestException } from '@nestjs/common';

import { appError } from '../../common/errors';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { OrderStatus, PaymentStatus } from '@foodwaste/shared';

import { Establishment } from '../../establishments/schemas/establishment.schema';
import { KonnectService } from '../../subscription/services/konnect.service';
import { Order } from '../../orders/schemas/order.schema';
import { MerchantWallet } from '../schemas/merchant-wallet.schema';
import { PaymentAttempt } from '../schemas/payment-attempt.schema';
import { PlatformTransaction } from '../schemas/platform-transaction.schema';
import { WalletTransaction } from '../schemas/wallet-transaction.schema';
import { RefundRequest } from '../schemas/refund-request.schema';

import { KonnectOrderService } from './konnect-order.service';

import type { TestingModule } from '@nestjs/testing';

// ─── Test constants ──────────────────────────────────────────────────────────

const ORDER_ID = new Types.ObjectId();
const CUSTOMER_ID = new Types.ObjectId();
const ESTABLISHMENT_ID = new Types.ObjectId();
const MERCHANT_ID = new Types.ObjectId();
const ATTEMPT_ID = new Types.ObjectId();
const PAYMENT_REF = 'konnect-ref-abc123';
const PAY_URL = 'https://konnect.network/pay/abc123';
const KONNECT_PAYMENT_ID = 'kpay-xyz-789';

const makeOrder = (overrides: Record<string, unknown> = {}) =>
  ({
    _id: ORDER_ID,
    orderNumber: 'ORD-001',
    customerId: CUSTOMER_ID,
    establishmentId: ESTABLISHMENT_ID,
    merchantId: MERCHANT_ID,
    status: OrderStatus.PENDING_PAYMENT,
    paymentStatus: PaymentStatus.PENDING,
    paymentMethod: 'online',
    deliveryMode: 'pickup',
    pricing: { subtotal: 10.0, deliveryFee: 0, total: 10.0, currency: 'TND' },
    paymentAttemptSequence: 0,
    paymentSession: null,
    ...overrides,
  }) as any;

const makeAttempt = (overrides: Record<string, unknown> = {}) => ({
  _id: ATTEMPT_ID,
  orderId: ORDER_ID,
  attemptNumber: 1,
  provider: 'konnect',
  reference: PAYMENT_REF,
  amount: 10.0,
  currency: 'TND',
  status: 'pending',
  active: true,
  providerExpiresAt: new Date(Date.now() + 15 * 60 * 1000),
  ...overrides,
});

const makeUser = () => ({
  firstName: 'Ahmed',
  lastName: 'Ben Ali',
  email: 'ahmed@test.com',
});

// ─── Mock factories ──────────────────────────────────────────────────────────

/** A query that resolves to `value` whether awaited directly or through a chain. */
const query = (value: unknown) => {
  const q: Record<string, unknown> = {};
  for (const step of ['select', 'session', 'lean', 'sort']) {
    q[step] = () => q;
  }
  q['then'] = async (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
    const settled = await Promise.resolve(value).then(resolve, reject);
    return settled;
  };
  return q;
};

const createMockModel = () => ({
  findById: jest.fn(() => query(null)) as jest.Mock,
  findByIdAndUpdate: jest.fn(),
  findOne: jest.fn(() => query(null)) as jest.Mock,
  findOneAndUpdate: jest.fn(),
  create: jest.fn(),
  ensureIndexes: jest.fn().mockResolvedValue(undefined),
});

const createMockSession = () => ({
  startSession: jest.fn().mockResolvedValue({
    withTransaction: jest.fn().mockImplementation(async (fn: () => Promise<void>) => fn()),
    endSession: jest.fn().mockResolvedValue(undefined),
  }),
});

describe('KonnectOrderService', () => {
  let service: KonnectOrderService;
  let konnectService: { initPayment: jest.Mock; getPaymentDetails: jest.Mock };
  let orderModel: ReturnType<typeof createMockModel>;
  let attemptModel: ReturnType<typeof createMockModel>;
  let walletModel: ReturnType<typeof createMockModel>;
  let walletTxModel: ReturnType<typeof createMockModel>;
  let platformTxModel: ReturnType<typeof createMockModel>;
  let establishmentModel: ReturnType<typeof createMockModel>;
  let refundRequestModel: ReturnType<typeof createMockModel>;
  /** FEATURE_ONLINE_PAYMENT; on for every case except the switched-off ones. */
  let onlinePaymentFlag: string;
  let mockConnection: ReturnType<typeof createMockSession>;

  beforeEach(async () => {
    onlinePaymentFlag = 'true';
    konnectService = {
      initPayment: jest.fn().mockResolvedValue({ payUrl: PAY_URL, paymentRef: PAYMENT_REF }),
      getPaymentDetails: jest.fn(),
    };

    orderModel = createMockModel();
    attemptModel = createMockModel();
    walletModel = createMockModel();
    walletTxModel = createMockModel();
    platformTxModel = createMockModel();
    establishmentModel = createMockModel();
    refundRequestModel = createMockModel();
    mockConnection = createMockSession();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        KonnectOrderService,
        { provide: KonnectService, useValue: konnectService },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string, fallback?: unknown) => {
              const map: Record<string, unknown> = {
                KONNECT_PAYMENT_TIMEOUT_MINUTES: 15,
                KONNECT_ORDER_WEBHOOK_URL: 'http://localhost:3000/api/v1/payments/webhook/konnect',
                MOBILE_DEEP_LINK: 'toofreshtowaste',
                FEATURE_ONLINE_PAYMENT: onlinePaymentFlag,
              };
              return map[key] ?? fallback;
            }),
          },
        },
        { provide: getConnectionToken(), useValue: mockConnection },
        { provide: getModelToken(Order.name), useValue: orderModel },
        { provide: getModelToken(PaymentAttempt.name), useValue: attemptModel },
        { provide: getModelToken(MerchantWallet.name), useValue: walletModel },
        { provide: getModelToken(WalletTransaction.name), useValue: walletTxModel },
        { provide: getModelToken(PlatformTransaction.name), useValue: platformTxModel },
        { provide: getModelToken(Establishment.name), useValue: establishmentModel },
        { provide: getModelToken(RefundRequest.name), useValue: refundRequestModel },
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
      ],
    }).compile();

    service = module.get(KonnectOrderService);
  });

  afterEach(() => {
    jest.resetAllMocks();
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // onModuleInit
  // ═══════════════════════════════════════════════════════════════════════════

  describe('onModuleInit', () => {
    it('should ensure indexes on all payment schemas', async () => {
      await service.onModuleInit();

      expect(attemptModel.ensureIndexes).toHaveBeenCalled();
      expect(walletModel.ensureIndexes).toHaveBeenCalled();
      expect(walletTxModel.ensureIndexes).toHaveBeenCalled();
      expect(platformTxModel.ensureIndexes).toHaveBeenCalled();
      expect(refundRequestModel.ensureIndexes).toHaveBeenCalled();
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // initOrderPayment
  // ═══════════════════════════════════════════════════════════════════════════

  describe('online payment switched off (FEATURE_ONLINE_PAYMENT)', () => {
    it.each(['false', '', 'TRUE', '1'])(
      'starts no payment when the flag is %j, at either entry point',
      async flag => {
        onlinePaymentFlag = flag;

        await expect(service.initOrderPayment(makeOrder(), makeUser())).rejects.toThrow(
          new BadRequestException(appError('ONLINE_PAYMENT_UNAVAILABLE')),
        );
        await expect(service.createRetrySession(makeOrder(), makeUser())).rejects.toThrow(
          new BadRequestException(appError('ONLINE_PAYMENT_UNAVAILABLE')),
        );
        expect(konnectService.initPayment).not.toHaveBeenCalled();
        expect(orderModel.findByIdAndUpdate).not.toHaveBeenCalled();
      },
    );
  });

  describe('initOrderPayment', () => {
    const order = makeOrder();
    const user = makeUser();

    beforeEach(() => {
      orderModel.findByIdAndUpdate.mockResolvedValue({
        ...order,
        paymentAttemptSequence: 1,
      });
      attemptModel.create.mockResolvedValue({});
    });

    it('should create payment session and return payUrl', async () => {
      const result = await service.initOrderPayment(order, user);

      expect(result.payUrl).toBe(PAY_URL);
      expect(result.paymentRef).toBe(PAYMENT_REF);
    });

    it('should increment paymentAttemptSequence on the order', async () => {
      await service.initOrderPayment(order, user);

      expect(orderModel.findByIdAndUpdate).toHaveBeenCalledWith(
        order._id,
        { $inc: { paymentAttemptSequence: 1 } },
        { new: true },
      );
    });

    it('should call konnect with amount in millimes', async () => {
      await service.initOrderPayment(order, user);

      expect(konnectService.initPayment).toHaveBeenCalledWith(
        expect.objectContaining({ amount: 10000 }),
        expect.objectContaining({
          lifespan: 15,
          addPaymentFeesToAmount: false,
        }),
      );
    });

    it('should pass deep link success/fail URLs', async () => {
      await service.initOrderPayment(order, user);

      const callArgs = konnectService.initPayment.mock.calls[0][1];
      expect(callArgs.successUrl).toContain('toofreshtowaste://order-payment-success');
      expect(callArgs.failUrl).toContain('toofreshtowaste://order-payment-failed');
    });

    it('should create a PaymentAttempt with pending status', async () => {
      await service.initOrderPayment(order, user);

      expect(attemptModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          orderId: order._id,
          attemptNumber: 1,
          provider: 'konnect',
          reference: PAYMENT_REF,
          amount: 10.0,
          status: 'pending',
          active: true,
        }),
      );
    });

    it('should save paymentSession on the order', async () => {
      await service.initOrderPayment(order, user);

      const updateCall = orderModel.findByIdAndUpdate.mock.calls[1];
      expect(updateCall[0]).toEqual(order._id);
      expect(updateCall[1]).toEqual(
        expect.objectContaining({
          paymentSession: expect.objectContaining({
            provider: 'konnect',
            reference: PAYMENT_REF,
            payUrl: PAY_URL,
          }),
        }),
      );
    });

    it('should handle fractional TND amounts correctly (millimes conversion)', async () => {
      const fractionalOrder = makeOrder({
        pricing: { subtotal: 7.55, deliveryFee: 0, total: 7.55, currency: 'TND' },
      });
      orderModel.findByIdAndUpdate.mockResolvedValue({
        ...fractionalOrder,
        paymentAttemptSequence: 1,
      });

      await service.initOrderPayment(fractionalOrder, user);

      expect(konnectService.initPayment).toHaveBeenCalledWith(
        expect.objectContaining({ amount: 7550 }),
        expect.anything(),
      );
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // handleOrderWebhook
  // ═══════════════════════════════════════════════════════════════════════════

  describe('handleOrderWebhook', () => {
    const expectReconciled = (ref: string, failedReason?: unknown): void => {
      expect(attemptModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: ATTEMPT_ID, status: { $in: expect.any(Array) } },
        expect.objectContaining({
          status: 'anomalous',
          active: false,
          ...(failedReason ? { failedReason } : {}),
        }),
        expect.objectContaining({ session: expect.anything() }),
      );
      expect(refundRequestModel.findOneAndUpdate).toHaveBeenCalledWith(
        { providerReference: ref },
        expect.objectContaining({
          $setOnInsert: expect.objectContaining({
            reason: 'anomalous_payment',
            providerReference: ref,
          }),
        }),
        expect.objectContaining({ upsert: true, session: expect.anything() }),
      );
    };

    const completedPaymentDetails = {
      payment: { id: KONNECT_PAYMENT_ID, amount: 10000, status: 'completed' },
    };

    describe('Happy path — successful payment', () => {
      it('should confirm order as RESERVED for pickup', async () => {
        attemptModel.findOne.mockResolvedValue(makeAttempt());
        konnectService.getPaymentDetails.mockResolvedValue(completedPaymentDetails);
        orderModel.findById.mockResolvedValue(makeOrder());
        attemptModel.findOneAndUpdate.mockResolvedValue(makeAttempt({ status: 'processing' }));
        attemptModel.findByIdAndUpdate.mockResolvedValue({});
        orderModel.findByIdAndUpdate.mockResolvedValue({});
        orderModel.findOneAndUpdate.mockResolvedValue({ _id: ORDER_ID });
        establishmentModel.findById.mockReturnValue({
          select: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue({ _id: ESTABLISHMENT_ID, ownerId: MERCHANT_ID }),
          }),
        });
        walletTxModel.create.mockResolvedValue({});
        walletModel.findOneAndUpdate.mockResolvedValue({});
        platformTxModel.create.mockResolvedValue({});

        await service.handleOrderWebhook(PAYMENT_REF);

        const orderUpdateCall = orderModel.findOneAndUpdate.mock.calls.find(
          (c: any[]) => c[1]?.paymentStatus === PaymentStatus.PAID,
        );
        expect(orderUpdateCall[0]).toEqual({
          _id: ORDER_ID,
          status: OrderStatus.PENDING_PAYMENT,
          paymentStatus: { $ne: PaymentStatus.PAID },
        });
        expect(orderUpdateCall).toBeDefined();
        expect(orderUpdateCall[1].status).toBe(OrderStatus.RESERVED);
      });

      it('announces the paid order to its shop once, and a listener that throws never fails the webhook', async () => {
        attemptModel.findOne.mockResolvedValue(makeAttempt());
        konnectService.getPaymentDetails.mockResolvedValue(completedPaymentDetails);
        orderModel.findById.mockResolvedValue(makeOrder());
        attemptModel.findOneAndUpdate.mockResolvedValue(makeAttempt({ status: 'processing' }));
        orderModel.findOneAndUpdate.mockResolvedValue({ _id: ORDER_ID });
        establishmentModel.findById.mockReturnValue({
          select: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue({ _id: ESTABLISHMENT_ID, ownerId: MERCHANT_ID }),
          }),
        });
        const emitter = (service as unknown as { eventEmitter: { emit: jest.Mock } }).eventEmitter;
        emitter.emit.mockImplementation(() => {
          throw new Error('listener exploded');
        });
        const logError = jest.spyOn(
          (service as unknown as { logger: { error: (m: string) => void } }).logger,
          'error',
        );

        await expect(service.handleOrderWebhook(PAYMENT_REF)).resolves.toBeUndefined();

        expect(emitter.emit).toHaveBeenCalledTimes(1);
        expect(emitter.emit).toHaveBeenCalledWith('order.preparable', {
          orderId: ORDER_ID.toString(),
        });
        expect(logError).toHaveBeenCalledWith(expect.stringContaining('listener exploded'));
        // Still paid, and the attempt is not handed back for a retry.
        expect(attemptModel.findOneAndUpdate).not.toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ status: 'pending' }),
        );
      });

      it('books no platform revenue or charity pledge at payment time', async () => {
        // Revenue is recognised when the sale completes (CommissionService)
        // and the pledge is booked with the pool contribution (DonationsService).
        // Booking here counted online sales only, at a flat 19%, before
        // anything was earned.
        attemptModel.findOne.mockResolvedValue(makeAttempt());
        konnectService.getPaymentDetails.mockResolvedValue(completedPaymentDetails);
        orderModel.findById.mockResolvedValue(makeOrder());
        attemptModel.findOneAndUpdate.mockResolvedValue(makeAttempt({ status: 'processing' }));
        attemptModel.findByIdAndUpdate.mockResolvedValue({});
        orderModel.findByIdAndUpdate.mockResolvedValue({});
        orderModel.findOneAndUpdate.mockResolvedValue({ _id: ORDER_ID });
        establishmentModel.findById.mockReturnValue({
          select: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue({ _id: ESTABLISHMENT_ID, ownerId: MERCHANT_ID }),
          }),
        });
        walletTxModel.create.mockResolvedValue({});
        walletModel.findOneAndUpdate.mockResolvedValue({});
        platformTxModel.create.mockResolvedValue({});

        await service.handleOrderWebhook(PAYMENT_REF);

        expect(platformTxModel.create).not.toHaveBeenCalled();
        // The merchant wallet still moves, inside the settlement transaction.
        expect(walletTxModel.create).toHaveBeenCalledWith(
          [expect.objectContaining({ type: 'SALE' })],
          expect.objectContaining({ session: expect.anything() }),
        );
      });

      it('should confirm order as CONFIRMED for delivery', async () => {
        attemptModel.findOne.mockResolvedValue(makeAttempt());
        konnectService.getPaymentDetails.mockResolvedValue(completedPaymentDetails);
        orderModel.findById.mockResolvedValue(makeOrder({ deliveryMode: 'delivery' }));
        attemptModel.findOneAndUpdate.mockResolvedValue(makeAttempt({ status: 'processing' }));
        attemptModel.findByIdAndUpdate.mockResolvedValue({});
        orderModel.findByIdAndUpdate.mockResolvedValue({});
        orderModel.findOneAndUpdate.mockResolvedValue({ _id: ORDER_ID });
        establishmentModel.findById.mockReturnValue({
          select: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue({ _id: ESTABLISHMENT_ID, ownerId: MERCHANT_ID }),
          }),
        });
        walletTxModel.create.mockResolvedValue({});
        walletModel.findOneAndUpdate.mockResolvedValue({});
        platformTxModel.create.mockResolvedValue({});

        await service.handleOrderWebhook(PAYMENT_REF);

        const orderUpdateCall = orderModel.findOneAndUpdate.mock.calls.find(
          (c: any[]) => c[1]?.paymentStatus === PaymentStatus.PAID,
        );
        expect(orderUpdateCall[0]).toEqual({
          _id: ORDER_ID,
          status: OrderStatus.PENDING_PAYMENT,
          paymentStatus: { $ne: PaymentStatus.PAID },
        });
        expect(orderUpdateCall[1].status).toBe(OrderStatus.CONFIRMED);
      });
    });

    describe('Financial math — sale records', () => {
      beforeEach(() => {
        attemptModel.findOne.mockResolvedValue(makeAttempt());
        konnectService.getPaymentDetails.mockResolvedValue(completedPaymentDetails);
        orderModel.findById.mockResolvedValue(makeOrder());
        attemptModel.findOneAndUpdate.mockResolvedValue(makeAttempt({ status: 'processing' }));
        attemptModel.findByIdAndUpdate.mockResolvedValue({});
        orderModel.findByIdAndUpdate.mockResolvedValue({});
        orderModel.findOneAndUpdate.mockResolvedValue({ _id: ORDER_ID });
        establishmentModel.findById.mockReturnValue({
          select: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue({ _id: ESTABLISHMENT_ID, ownerId: MERCHANT_ID }),
          }),
        });
        walletTxModel.create.mockResolvedValue({});
        walletModel.findOneAndUpdate.mockResolvedValue({});
        platformTxModel.create.mockResolvedValue({});
      });

      /*
       * The commission-settlement model (.claude/work/commission-settlement-model.md):
       * a NORMAL online sale pays the merchant 100%. The 19% is not deducted
       * per sale - it accrues to commissionDue at pickup. Before the model the
       * wallet was credited 81% here, which the product owner rejected.
       */
      it('credits a pickup sale in full as pending - 100%, not 81%', async () => {
        await service.handleOrderWebhook(PAYMENT_REF);

        expect(walletTxModel.create).toHaveBeenCalledWith(
          [
            expect.objectContaining({
              type: 'SALE',
              amount: 10,
              merchantAmount: 10,
              platformFee: 0,
            }),
          ],
          expect.anything(),
        );
      });

      it('should credit pendingBalance on merchant wallet with the full subtotal', async () => {
        await service.handleOrderWebhook(PAYMENT_REF);

        expect(walletModel.findOneAndUpdate).toHaveBeenCalledWith(
          { establishmentId: ESTABLISHMENT_ID },
          expect.objectContaining({
            $inc: { pendingBalance: 10 },
          }),
          expect.objectContaining({ upsert: true }),
        );
      });

      it('credits the merchant wallet nothing for a delivery - the driver pays them at pickup', async () => {
        orderModel.findById.mockResolvedValue(
          makeOrder({
            deliveryMode: 'delivery',
            pricing: { subtotal: 10, deliveryFee: 4, total: 14, currency: 'TND' },
          }),
        );

        await service.handleOrderWebhook(PAYMENT_REF);

        const saleCalls = walletTxModel.create.mock.calls.filter(
          (call: unknown[]) => (call[0] as { type?: string }[])[0]?.type === 'SALE',
        );
        expect(saleCalls).toHaveLength(0);
        expect(walletModel.findOneAndUpdate).not.toHaveBeenCalled();
      });

      it('writes no NET_COMMISSION or DONATION row for an online payment any more', async () => {
        await service.handleOrderWebhook(PAYMENT_REF);

        const types = platformTxModel.create.mock.calls.flatMap(([docs]: [unknown]) =>
          (Array.isArray(docs) ? docs : [docs]).map(d => (d as { type?: string }).type),
        );
        expect(types).not.toContain('NET_COMMISSION');
        expect(types).not.toContain('DONATION');
      });
    });

    describe('Idempotency — duplicate webhook', () => {
      it('should skip if attempt status is already paid', async () => {
        attemptModel.findOne.mockResolvedValue(makeAttempt({ status: 'paid' }));

        await service.handleOrderWebhook(PAYMENT_REF);

        expect(konnectService.getPaymentDetails).not.toHaveBeenCalled();
      });

      it('should skip if attempt status is processing', async () => {
        attemptModel.findOne.mockResolvedValue(makeAttempt({ status: 'processing' }));

        await service.handleOrderWebhook(PAYMENT_REF);

        expect(konnectService.getPaymentDetails).not.toHaveBeenCalled();
      });
    });

    describe('Concurrent claim prevention', () => {
      it('should skip if atomic claim returns null (another worker won)', async () => {
        attemptModel.findOne.mockResolvedValue(makeAttempt());
        konnectService.getPaymentDetails.mockResolvedValue(completedPaymentDetails);
        orderModel.findById.mockResolvedValue(makeOrder());
        attemptModel.findOneAndUpdate.mockResolvedValue(null);

        await service.handleOrderWebhook(PAYMENT_REF);

        expect(mockConnection.startSession).not.toHaveBeenCalled();
      });
    });

    describe('No PaymentAttempt found', () => {
      it('should return silently when no attempt exists for the ref', async () => {
        attemptModel.findOne.mockResolvedValue(null);

        await expect(service.handleOrderWebhook('unknown-ref')).resolves.toBeUndefined();

        expect(konnectService.getPaymentDetails).not.toHaveBeenCalled();
      });
    });

    describe('Konnect verification failure', () => {
      it('should return silently if Konnect API is unreachable', async () => {
        attemptModel.findOne.mockResolvedValue(makeAttempt());
        konnectService.getPaymentDetails.mockRejectedValue(new Error('Network timeout'));

        await expect(service.handleOrderWebhook(PAYMENT_REF)).resolves.toBeUndefined();

        expect(orderModel.findById).not.toHaveBeenCalled();
      });
    });

    describe('Non-completed payment status from Konnect', () => {
      it('should return silently if Konnect status is not completed', async () => {
        attemptModel.findOne.mockResolvedValue(makeAttempt());
        konnectService.getPaymentDetails.mockResolvedValue({
          payment: { id: KONNECT_PAYMENT_ID, amount: 10000, status: 'pending' },
        });

        await service.handleOrderWebhook(PAYMENT_REF);

        expect(orderModel.findById).not.toHaveBeenCalled();
      });
    });

    describe('Amount mismatch', () => {
      it('should NOT credit the merchant when the amount does not match', async () => {
        attemptModel.findOne.mockResolvedValue(makeAttempt({ amount: 10.0 }));
        konnectService.getPaymentDetails.mockResolvedValue({
          payment: { id: KONNECT_PAYMENT_ID, amount: 5000, status: 'completed' },
        });
        orderModel.findById.mockResolvedValue(makeOrder());
        attemptModel.findByIdAndUpdate.mockResolvedValue({});
        refundRequestModel.findOneAndUpdate.mockResolvedValue({});

        await service.handleOrderWebhook(PAYMENT_REF);

        // Never marked PAID and no sale records created
        expect(orderModel.findByIdAndUpdate).not.toHaveBeenCalledWith(
          ORDER_ID,
          expect.objectContaining({ paymentStatus: PaymentStatus.PAID }),
          expect.anything(),
        );
        expect(walletTxModel.create).not.toHaveBeenCalled();
      });

      it('should flag the attempt anomalous and open a refund request (money captured)', async () => {
        attemptModel.findOne.mockResolvedValue(makeAttempt({ amount: 10.0 }));
        konnectService.getPaymentDetails.mockResolvedValue({
          payment: { id: KONNECT_PAYMENT_ID, amount: 5000, status: 'completed' },
        });
        orderModel.findById.mockResolvedValue(makeOrder());
        attemptModel.findByIdAndUpdate.mockResolvedValue({});
        refundRequestModel.findOneAndUpdate.mockResolvedValue({});

        attemptModel.findOneAndUpdate.mockResolvedValue({ _id: ATTEMPT_ID });

        await service.handleOrderWebhook(PAYMENT_REF);

        expectReconciled(PAYMENT_REF, expect.stringContaining('Amount mismatch'));
      });

      it('should skip reprocessing once the attempt is already anomalous (idempotent)', async () => {
        attemptModel.findOne.mockResolvedValue(makeAttempt({ status: 'anomalous' }));

        await service.handleOrderWebhook(PAYMENT_REF);

        // Bailed at the status guard — never re-verified with Konnect
        expect(konnectService.getPaymentDetails).not.toHaveBeenCalled();
        expect(orderModel.findById).not.toHaveBeenCalled();
      });
    });

    describe('Order already PAID by different attempt', () => {
      it('should mark attempt as anomalous and create refund request', async () => {
        attemptModel.findOne.mockResolvedValue(makeAttempt({ reference: 'different-ref' }));
        konnectService.getPaymentDetails.mockResolvedValue(completedPaymentDetails);
        orderModel.findById.mockResolvedValue(
          makeOrder({
            paymentStatus: PaymentStatus.PAID,
            paymentSession: { reference: 'already-paid-ref' },
          }),
        );
        attemptModel.findByIdAndUpdate.mockResolvedValue({});
        refundRequestModel.findOneAndUpdate.mockResolvedValue({});

        attemptModel.findOneAndUpdate.mockResolvedValue({ _id: ATTEMPT_ID });

        await service.handleOrderWebhook('different-ref');

        expectReconciled('different-ref', expect.stringContaining('Late capture'));
        expect(walletTxModel.create).not.toHaveBeenCalled();
      });
    });

    describe('Order already cancelled/expired when payment completes', () => {
      it.each([OrderStatus.CANCELLED, OrderStatus.EXPIRED])(
        'should create anomalous refund when order is %s',
        async status => {
          attemptModel.findOne.mockResolvedValue(makeAttempt());
          konnectService.getPaymentDetails.mockResolvedValue(completedPaymentDetails);
          orderModel.findById.mockResolvedValue(makeOrder({ status }));
          attemptModel.findByIdAndUpdate.mockResolvedValue({});
          refundRequestModel.findOneAndUpdate.mockResolvedValue({});

          attemptModel.findOneAndUpdate.mockResolvedValue({ _id: ATTEMPT_ID });

          await service.handleOrderWebhook(PAYMENT_REF);

          expectReconciled(PAYMENT_REF, expect.stringContaining(status));
        },
      );
    });

    describe('Order closed while the payment was in flight', () => {
      const closedOrder = makeOrder({ status: OrderStatus.EXPIRED });

      it('a lost confirmation claim refunds the payment instead of resetting it to pending', async () => {
        attemptModel.findOne.mockResolvedValue(makeAttempt());
        konnectService.getPaymentDetails.mockResolvedValue(completedPaymentDetails);
        // Read as awaiting payment; expired by the time the claim runs.
        orderModel.findById.mockResolvedValueOnce(makeOrder()).mockResolvedValueOnce(closedOrder);
        attemptModel.findOneAndUpdate.mockResolvedValue(makeAttempt({ status: 'processing' }));
        attemptModel.findByIdAndUpdate.mockResolvedValue({});
        orderModel.findOneAndUpdate.mockResolvedValue(null);
        refundRequestModel.findOneAndUpdate.mockResolvedValue({});

        await service.handleOrderWebhook(PAYMENT_REF);

        expectReconciled(PAYMENT_REF, expect.stringContaining('expired'));
        expect(attemptModel.findOneAndUpdate).not.toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ status: 'pending' }),
        );
        expect(refundRequestModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
        expect(walletModel.findOneAndUpdate).not.toHaveBeenCalled();
      });

      it('an attempt the expiry already closed is refunded, not dropped as already claimed', async () => {
        attemptModel.findOne.mockResolvedValue(makeAttempt());
        konnectService.getPaymentDetails.mockResolvedValue(completedPaymentDetails);
        orderModel.findById.mockResolvedValueOnce(makeOrder()).mockResolvedValueOnce(closedOrder);
        attemptModel.findOneAndUpdate
          .mockResolvedValueOnce(null) // processing claim lost
          .mockResolvedValue({ _id: ATTEMPT_ID }); // reconciliation claim
        attemptModel.findById.mockReturnValue(query({ status: 'expired' }));
        refundRequestModel.findOneAndUpdate.mockResolvedValue({});

        await service.handleOrderWebhook(PAYMENT_REF);

        expectReconciled(PAYMENT_REF);
        expect(refundRequestModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
        // Never fulfilled: no order confirmation, no merchant credit.
        expect(orderModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(walletTxModel.create).not.toHaveBeenCalled();
      });

      it('a claim lost to another webhook for an open order is still skipped', async () => {
        attemptModel.findOne.mockResolvedValue(makeAttempt());
        konnectService.getPaymentDetails.mockResolvedValue(completedPaymentDetails);
        orderModel.findById.mockResolvedValue(makeOrder());
        attemptModel.findOneAndUpdate.mockResolvedValue(null);

        await service.handleOrderWebhook(PAYMENT_REF);

        expect(refundRequestModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(mockConnection.startSession).not.toHaveBeenCalled();
      });
    });

    describe('Transaction rollback on failure', () => {
      it('should reset attempt to pending if transaction fails', async () => {
        attemptModel.findOne.mockResolvedValue(makeAttempt());
        konnectService.getPaymentDetails.mockResolvedValue(completedPaymentDetails);
        orderModel.findById.mockResolvedValue(makeOrder());
        attemptModel.findOneAndUpdate.mockResolvedValue(makeAttempt({ status: 'processing' }));

        const mockSession = {
          withTransaction: jest.fn().mockRejectedValue(new Error('DB write failed')),
          endSession: jest.fn().mockResolvedValue(undefined),
        };
        mockConnection.startSession.mockResolvedValue(mockSession);

        await expect(service.handleOrderWebhook(PAYMENT_REF)).rejects.toThrow('DB write failed');

        expect(attemptModel.findOneAndUpdate).toHaveBeenCalledWith(
          { _id: ATTEMPT_ID, status: 'processing' },
          { status: 'pending', claimedAt: null },
        );
        expect(mockSession.endSession).toHaveBeenCalled();
      });
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // createRetrySession
  // ═══════════════════════════════════════════════════════════════════════════

  describe('createRetrySession', () => {
    const user = makeUser();

    it('should throw if order is not PENDING_PAYMENT', async () => {
      const order = makeOrder({ status: OrderStatus.CONFIRMED });

      await expect(service.createRetrySession(order, user)).rejects.toThrow(BadRequestException);
    });

    it('should return existing payUrl if active attempt is still valid', async () => {
      const order = makeOrder({
        paymentSession: { payUrl: PAY_URL, reference: PAYMENT_REF },
      });
      attemptModel.findOne.mockReturnValue({
        sort: jest
          .fn()
          .mockResolvedValue(
            makeAttempt({ providerExpiresAt: new Date(Date.now() + 10 * 60 * 1000) }),
          ),
      });
      konnectService.getPaymentDetails.mockResolvedValue({
        payment: { id: KONNECT_PAYMENT_ID, amount: 10000, status: 'pending' },
      });

      const result = await service.createRetrySession(order, user);

      expect(result.payUrl).toBe(PAY_URL);
      expect(konnectService.initPayment).not.toHaveBeenCalled();
    });

    it('should open a fresh session when the previous attempt FAILED (dead payUrl)', async () => {
      const order = makeOrder({
        paymentSession: { payUrl: PAY_URL, reference: PAYMENT_REF },
      });
      attemptModel.findOne.mockReturnValue({
        sort: jest.fn().mockResolvedValue(
          // still within lifespan, but Konnect says the payment failed
          makeAttempt({ providerExpiresAt: new Date(Date.now() + 10 * 60 * 1000) }),
        ),
      });
      konnectService.getPaymentDetails.mockResolvedValue({
        payment: { id: KONNECT_PAYMENT_ID, amount: 10000, status: 'failed' },
      });
      attemptModel.findOneAndUpdate.mockResolvedValue({ _id: ATTEMPT_ID });

      const result = await service.createRetrySession(order, user);

      // Old (failed) session must be superseded, not reused
      expect(attemptModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: ATTEMPT_ID, status: 'pending' },
        expect.objectContaining({ status: 'expired', active: false }),
      );
      expect(konnectService.initPayment).toHaveBeenCalledTimes(1);
      expect(result.paymentRef).toBe(PAYMENT_REF);
    });

    it('should detect completed payment and throw after updating', async () => {
      const order = makeOrder();
      const attempt = makeAttempt();

      // findOne is called twice:
      // 1) createRetrySession: .findOne({orderId, active}).sort(...)
      // 2) handleOrderWebhook: .findOne({reference})
      let findOneCallCount = 0;
      // First call returns a query stub (.sort chain); second returns a promise.
      attemptModel.findOne.mockImplementation((): unknown => {
        findOneCallCount++;
        if (findOneCallCount === 1) {
          return { sort: jest.fn().mockResolvedValue(attempt) };
        }
        return Promise.resolve(attempt);
      });

      konnectService.getPaymentDetails.mockResolvedValue({
        payment: { id: KONNECT_PAYMENT_ID, amount: 10000, status: 'completed' },
      });

      // handleOrderWebhook will be called internally — mock the chain
      attemptModel.findOneAndUpdate.mockResolvedValue(makeAttempt({ status: 'processing' }));
      orderModel.findById.mockResolvedValue(order);
      attemptModel.findByIdAndUpdate.mockResolvedValue({});
      orderModel.findByIdAndUpdate.mockResolvedValue({});
      establishmentModel.findById.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({ _id: ESTABLISHMENT_ID, ownerId: MERCHANT_ID }),
        }),
      });
      walletTxModel.create.mockResolvedValue({});
      walletModel.findOneAndUpdate.mockResolvedValue({});
      platformTxModel.create.mockResolvedValue({});

      // Asserts the code the client branches on, not the English copy.
      await expect(service.createRetrySession(order, user)).rejects.toMatchObject({
        response: { code: 'PAYMENT_ALREADY_SUCCEEDED' },
      });
    });

    it('should expire old attempt and create new session when provider session expired', async () => {
      const order = makeOrder();
      attemptModel.findOne.mockReturnValue({
        sort: jest.fn().mockResolvedValue(
          makeAttempt({
            providerExpiresAt: new Date(Date.now() - 60 * 1000), // expired 1 min ago
          }),
        ),
      });
      konnectService.getPaymentDetails.mockResolvedValue({
        payment: { id: KONNECT_PAYMENT_ID, amount: 10000, status: 'pending' },
      });
      attemptModel.findByIdAndUpdate.mockResolvedValue({});

      // initOrderPayment chain
      orderModel.findByIdAndUpdate.mockResolvedValue({ ...order, paymentAttemptSequence: 2 });
      attemptModel.create.mockResolvedValue({});

      const result = await service.createRetrySession(order, user);

      expect(attemptModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: ATTEMPT_ID, status: 'pending' },
        expect.objectContaining({ status: 'expired', active: false }),
      );
      expect(result.payUrl).toBe(PAY_URL);
    });

    it('refuses to open a second session while the first payment is being settled', async () => {
      const order = makeOrder();
      attemptModel.findOne.mockReturnValue({
        sort: jest
          .fn()
          .mockResolvedValue(makeAttempt({ providerExpiresAt: new Date(Date.now() - 60 * 1000) })),
      });
      konnectService.getPaymentDetails.mockResolvedValue({
        payment: { id: KONNECT_PAYMENT_ID, amount: 10000, status: 'pending' },
      });
      attemptModel.findOneAndUpdate.mockResolvedValue(null); // not pending any more
      attemptModel.findById.mockReturnValue(query({ status: 'processing' }));

      await expect(service.createRetrySession(order, user)).rejects.toThrow(BadRequestException);

      expect(konnectService.initPayment).not.toHaveBeenCalled();
    });

    it('should handle no active attempt gracefully and create new session', async () => {
      const order = makeOrder();
      attemptModel.findOne.mockReturnValue({
        sort: jest.fn().mockResolvedValue(null),
      });

      orderModel.findByIdAndUpdate.mockResolvedValue({ ...order, paymentAttemptSequence: 1 });
      attemptModel.create.mockResolvedValue({});

      const result = await service.createRetrySession(order, user);

      expect(result.payUrl).toBe(PAY_URL);
    });

    it('should handle Konnect API failure during verification and create new session', async () => {
      const order = makeOrder();
      attemptModel.findOne.mockReturnValue({
        sort: jest.fn().mockResolvedValue(makeAttempt()),
      });
      konnectService.getPaymentDetails.mockRejectedValue(new Error('Network error'));
      attemptModel.findByIdAndUpdate.mockResolvedValue({});

      orderModel.findByIdAndUpdate.mockResolvedValue({ ...order, paymentAttemptSequence: 2 });
      attemptModel.create.mockResolvedValue({});

      const result = await service.createRetrySession(order, user);

      expect(result.payUrl).toBe(PAY_URL);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // processPickupConfirmation
  // ═══════════════════════════════════════════════════════════════════════════

  /** What the payment credited to pending for this order - the SALE row. */
  const saleOf = (amount: number | null) => {
    walletTxModel.findOne.mockReturnValue({
      select: jest.fn().mockReturnValue({
        session: jest.fn().mockReturnValue({
          // A SALE row records the wallet and merchant it credited, and the
          // reversal reads them from it rather than from the order.
          lean: jest
            .fn()
            .mockResolvedValue(
              amount === null
                ? null
                : { amount, establishmentId: ESTABLISHMENT_ID, merchantId: MERCHANT_ID },
            ),
        }),
      }),
    });
  };

  describe('processPickupConfirmation', () => {
    it('moves the SALE amount out of pending and merchantAmount into available', async () => {
      const order = makeOrder({ pricing: { subtotal: 10.0, deliveryFee: 0, total: 10.0 } });
      saleOf(10);
      walletModel.findOneAndUpdate.mockResolvedValue({});

      await service.processPickupConfirmation(order, 10);

      expect(walletModel.findOneAndUpdate).toHaveBeenCalledWith(
        { establishmentId: order.establishmentId },
        { $inc: { pendingBalance: -10, availableBalance: 10 } },
        expect.anything(),
      );
    });

    it('is a no-op when the payment never credited the wallet (a delivery)', async () => {
      saleOf(null);

      await service.processPickupConfirmation(makeOrder(), 10);

      expect(walletModel.findOneAndUpdate).not.toHaveBeenCalled();
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // processRefundRequest
  // ═══════════════════════════════════════════════════════════════════════════

  describe('processRefundRequest', () => {
    const mockSession = {} as any;

    /** The platform rows the payment booked for this order. */
    const bookedAtPayment = (rows: Array<Record<string, unknown>>) => {
      (platformTxModel as unknown as { find: jest.Mock }).find = jest.fn().mockReturnValue({
        session: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(rows) }),
      });
    };

    /** What an online payment booked before revenue moved to completion. */
    const legacyRows = (net: number, donation: number) => [
      { type: 'NET_COMMISSION', amount: net, currency: 'TND', reference: 'COMMISSION-ORD-1' },
      { type: 'DONATION', amount: donation, currency: 'TND', reference: 'DONATION-ORD-1' },
    ];

    beforeEach(() => {
      walletModel.findOneAndUpdate.mockResolvedValue({});
      walletTxModel.create.mockResolvedValue({});
      platformTxModel.create.mockResolvedValue({});
      refundRequestModel.create.mockResolvedValue({});
      saleOf(10); // a pickup sale made under the model: 100% credited
      bookedAtPayment([]); // paid after the change: payment booked no revenue
    });

    it('books no negative revenue for an order whose payment booked none', async () => {
      await service.processRefundRequest(makeOrder(), CUSTOMER_ID, 'consumer_cancel', mockSession);

      // Recomputing a 19% reversal here would book revenue the sale never produced.
      expect(platformTxModel.create).not.toHaveBeenCalled();
    });

    it('reverses the legacy payment-time rows by exactly what they booked', async () => {
      bookedAtPayment(legacyRows(1.805, 0.095));

      await service.processRefundRequest(makeOrder(), CUSTOMER_ID, 'consumer_cancel', mockSession);

      expect(platformTxModel.create).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            type: 'NET_COMMISSION',
            amount: -1.805,
            reference: 'REFUND-COMMISSION-ORD-1',
          }),
          expect.objectContaining({
            type: 'DONATION',
            amount: -0.095,
            reference: 'REFUND-DONATION-ORD-1',
          }),
        ],
        // Several documents with a session: Mongoose requires ordered:true.
        { session: mockSession, ordered: true },
      );
    });

    it('should reverse wallet balance, create refund records', async () => {
      const order = makeOrder({
        pricing: { subtotal: 10.0, deliveryFee: 0, total: 10.0 },
        paymentSession: { reference: PAYMENT_REF },
      });

      await service.processRefundRequest(order, CUSTOMER_ID, 'consumer_cancel', mockSession);

      // Reverse exactly what the SALE credited to pending
      expect(walletModel.findOneAndUpdate).toHaveBeenCalledWith(
        { establishmentId: order.establishmentId },
        { $inc: { pendingBalance: -10 } },
        { session: mockSession },
      );

      // REFUND wallet transaction
      expect(walletTxModel.create).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            type: 'REFUND',
            amount: -10,
          }),
        ],
        { session: mockSession },
      );

      // Refund request record
      expect(refundRequestModel.create).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            reason: 'consumer_cancel',
            amount: 10.0,
            status: 'pending',
            providerReference: PAYMENT_REF,
          }),
        ],
        { session: mockSession },
      );
    });

    it('should handle merchant_cancel reason', async () => {
      const order = makeOrder({ pricing: { subtotal: 5.0, deliveryFee: 0, total: 5.0 } });

      await service.processRefundRequest(order, MERCHANT_ID, 'merchant_cancel', mockSession);

      expect(refundRequestModel.create).toHaveBeenCalledWith(
        [expect.objectContaining({ reason: 'merchant_cancel' })],
        { session: mockSession },
      );
    });

    it('reverses a sale paid under the old 81% rule by exactly what it credited', async () => {
      saleOf(8.1);

      await service.processRefundRequest(makeOrder(), CUSTOMER_ID, 'consumer_cancel', mockSession);

      expect(walletModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.anything(),
        { $inc: { pendingBalance: -8.1 } },
        expect.anything(),
      );
    });

    it('touches no merchant wallet for a delivery, which was never credited', async () => {
      saleOf(null);

      await service.processRefundRequest(makeOrder(), CUSTOMER_ID, 'consumer_cancel', mockSession);

      expect(walletModel.findOneAndUpdate).not.toHaveBeenCalled();
      const refundRows = walletTxModel.create.mock.calls.filter(
        (call: unknown[]) => (call[0] as { type?: string }[])[0]?.type === 'REFUND',
      );
      expect(refundRows).toHaveLength(0);
      // The customer's refund itself is still requested.
      expect(refundRequestModel.create).toHaveBeenCalled();
    });

    it('should calculate correct amounts for non-round totals', async () => {
      const order = makeOrder({ pricing: { subtotal: 7.55, deliveryFee: 0, total: 7.55 } });
      saleOf(7.55);
      // What the old payment path booked for 7.55: 1.435 gross, 0.072 pledged.
      bookedAtPayment(legacyRows(1.363, 0.072));

      await service.processRefundRequest(order, CUSTOMER_ID, 'consumer_cancel', mockSession);

      const merchantAmount = 7.55; // what the SALE credited

      expect(walletModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.anything(),
        { $inc: { pendingBalance: -merchantAmount } },
        expect.anything(),
      );

      const platformRecords = platformTxModel.create.mock.calls[0][0];
      expect(platformRecords[0].amount).toBe(-1.363);
      expect(platformRecords[1].amount).toBe(-0.072);
    });
  });
});
