/* eslint-disable require-await */
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { OrderStatus, PaymentStatus } from '@foodwaste/shared';

import { Order } from '../../orders/schemas/order.schema';
import { Offer } from '../../offers/schemas/offer.schema';
import { CronLockService } from '../../common/services/cron-lock.service';
import { SentryService } from '../../common/services/sentry.service';
import { KonnectService } from '../../subscription/services/konnect.service';
import { KonnectOrderService } from '../services/konnect-order.service';
import { PaymentAttempt } from '../schemas/payment-attempt.schema';

import { PaymentExpiryTask } from './payment-expiry.task';
import { CacheService } from '../../common/services/cache.service';
import { UnpaidOrderService } from '../services/unpaid-order.service';

import type { TestingModule } from '@nestjs/testing';

const ORDER_A = new Types.ObjectId();
const ORDER_B = new Types.ObjectId();
const OFFER_ID = new Types.ObjectId();

const makeExpiredOrder = (overrides: Record<string, unknown> = {}) => ({
  _id: ORDER_A,
  status: OrderStatus.PENDING_PAYMENT,
  paymentStatus: PaymentStatus.PENDING,
  paymentExpiresAt: new Date(Date.now() - 60_000),
  paymentSession: { reference: 'ref-abc', payUrl: 'https://pay.test' },
  items: [{ offerId: OFFER_ID, quantity: 2 }],
  ...overrides,
});

/** The claim's filter: still awaiting payment, exactly what made it a candidate. */
const CLAIM = (id: Types.ObjectId) => ({
  _id: id,
  status: OrderStatus.PENDING_PAYMENT,
  paymentStatus: { $ne: PaymentStatus.PAID },
});

const createMockModel = () => ({
  find: jest.fn(),
  findOneAndUpdate: jest.fn().mockResolvedValue(null),
  findByIdAndUpdate: jest.fn().mockResolvedValue({}),
  updateMany: jest.fn().mockResolvedValue({}),
  updateOne: jest.fn().mockResolvedValue({}),
  // settleCompleted re-reads the order and the attempt; null = settled.
  findById: jest.fn(() => ({ select: () => ({ lean: async () => null }) })),
  findOne: jest.fn(() => ({ select: () => ({ lean: async () => null }) })),
});

describe('PaymentExpiryTask', () => {
  let task: PaymentExpiryTask;
  let orderModel: ReturnType<typeof createMockModel>;
  let offerModel: ReturnType<typeof createMockModel>;
  let attemptModel: ReturnType<typeof createMockModel>;
  let konnectService: { getPaymentDetails: jest.Mock };
  let konnectOrderService: { handleOrderWebhook: jest.Mock };

  const claimWins = (...orders: ReturnType<typeof makeExpiredOrder>[]): void => {
    orderModel.findOneAndUpdate.mockImplementation(async (filter: { _id: Types.ObjectId }) => {
      const order = await Promise.resolve(
        orders.find(o => (o._id as Types.ObjectId).equals(filter._id)),
      );
      return order ? { _id: order._id, items: order.items } : null;
    });
  };
  let mockSession: { withTransaction: jest.Mock; endSession: jest.Mock };
  let mockConnection: { startSession: jest.Mock };

  beforeEach(async () => {
    orderModel = createMockModel();
    offerModel = createMockModel();
    attemptModel = createMockModel();
    konnectService = { getPaymentDetails: jest.fn() };
    konnectOrderService = { handleOrderWebhook: jest.fn().mockResolvedValue(undefined) };

    mockSession = {
      withTransaction: jest.fn().mockImplementation(async (fn: () => Promise<void>) => fn()),
      endSession: jest.fn().mockResolvedValue(undefined),
    };
    mockConnection = { startSession: jest.fn().mockResolvedValue(mockSession) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PaymentExpiryTask,
        { provide: getConnectionToken(), useValue: mockConnection },
        { provide: getModelToken(Order.name), useValue: orderModel },
        { provide: getModelToken(Offer.name), useValue: offerModel },
        { provide: getModelToken(PaymentAttempt.name), useValue: attemptModel },
        { provide: KonnectService, useValue: konnectService },
        { provide: KonnectOrderService, useValue: konnectOrderService },
        { provide: CacheService, useValue: { delByPrefix: jest.fn().mockResolvedValue(0) } },
        { provide: SentryService, useValue: { captureMessage: jest.fn() } },
        // The real close: claim, attempts, stock release (on the mocks above).
        UnpaidOrderService,
        // Always wins the lock, so the existing assertions still exercise the
        // real job body. Lock behaviour itself is covered in
        // common/services/__tests__/cron-lock.service.spec.ts.
        {
          provide: CronLockService,
          useValue: {
            runExclusive: jest.fn(
              async (_name: string, _ttl: number, fn: () => Promise<unknown>) => {
                const result = await fn();
                return result;
              },
            ),
          },
        },
      ],
    }).compile();

    task = module.get(PaymentExpiryTask);
  });

  afterEach(() => {
    jest.resetAllMocks();
  });

  describe('handlePaymentExpiry', () => {
    it('should do nothing when no expired orders found', async () => {
      orderModel.find.mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([]),
      });

      await task.handlePaymentExpiry();

      expect(konnectService.getPaymentDetails).not.toHaveBeenCalled();
    });

    it('writes nothing when the claim loses (paid, cancelled or expired since selection)', async () => {
      const order = makeExpiredOrder();
      orderModel.find.mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([order]),
      });
      orderModel.findOneAndUpdate.mockResolvedValue(null);
      konnectService.getPaymentDetails.mockResolvedValue({
        payment: { id: 'p1', amount: 10000, status: 'pending' },
      });

      await task.handlePaymentExpiry();

      expect(orderModel.findOneAndUpdate).toHaveBeenCalledWith(
        CLAIM(ORDER_A),
        expect.anything(),
        expect.anything(),
      );
      expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(attemptModel.updateMany).not.toHaveBeenCalled();
    });

    it('should expire order when Konnect confirms payment is NOT completed', async () => {
      const order = makeExpiredOrder();
      orderModel.find.mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([order]),
      });
      claimWins(order);
      konnectService.getPaymentDetails.mockResolvedValue({
        payment: { id: 'p1', amount: 10000, status: 'pending' },
      });

      await task.handlePaymentExpiry();

      expect(orderModel.findOneAndUpdate).toHaveBeenCalledWith(
        CLAIM(ORDER_A),
        // Also records when and why (UnpaidOrderService.close).
        expect.objectContaining({
          status: OrderStatus.EXPIRED,
          paymentStatus: PaymentStatus.FAILED,
          expiredAt: expect.any(Date),
          cancellationReason: 'Payment not completed in time',
        }),
        expect.objectContaining({ session: mockSession }),
      );
      expect(orderModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('should release inventory on expiry', async () => {
      const order = makeExpiredOrder();
      orderModel.find.mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([order]),
      });
      claimWins(order);
      konnectService.getPaymentDetails.mockResolvedValue({
        payment: { id: 'p1', amount: 10000, status: 'pending' },
      });

      await task.handlePaymentExpiry();

      expect(offerModel.findByIdAndUpdate).toHaveBeenCalledWith(
        OFFER_ID,
        { $inc: { reservedQuantity: -2 } },
        expect.objectContaining({ session: mockSession }),
      );
    });

    it('should expire all active payment attempts', async () => {
      const order = makeExpiredOrder();
      orderModel.find.mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([order]),
      });
      claimWins(order);
      konnectService.getPaymentDetails.mockResolvedValue({
        payment: { id: 'p1', amount: 10000, status: 'pending' },
      });

      await task.handlePaymentExpiry();

      expect(attemptModel.updateMany).toHaveBeenCalledWith(
        { orderId: ORDER_A, active: true },
        { status: 'expired', active: false, failedReason: 'Payment not completed in time' },
        expect.objectContaining({ session: mockSession }),
      );
    });

    it('should process webhook instead of expiring when Konnect says completed', async () => {
      const order = makeExpiredOrder();
      orderModel.find.mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([order]),
      });
      claimWins(order);
      konnectService.getPaymentDetails.mockResolvedValue({
        payment: { id: 'p1', amount: 10000, status: 'completed' },
      });

      await task.handlePaymentExpiry();

      expect(konnectOrderService.handleOrderWebhook).toHaveBeenCalledWith('ref-abc');
      expect(orderModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('should skip order (safe) when Konnect is unreachable — no expiry', async () => {
      const order = makeExpiredOrder();
      orderModel.find.mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([order]),
      });
      claimWins(order);
      konnectService.getPaymentDetails.mockRejectedValue(new Error('Connection timeout'));

      await task.handlePaymentExpiry();

      expect(orderModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(konnectOrderService.handleOrderWebhook).not.toHaveBeenCalled();
    });

    it('should expire directly when order has no paymentSession.reference', async () => {
      const order = makeExpiredOrder({ paymentSession: null });
      orderModel.find.mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([order]),
      });
      claimWins(order);

      await task.handlePaymentExpiry();

      expect(konnectService.getPaymentDetails).not.toHaveBeenCalled();
      expect(orderModel.findOneAndUpdate).toHaveBeenCalledWith(
        CLAIM(ORDER_A),
        expect.objectContaining({ status: OrderStatus.EXPIRED }),
        expect.anything(),
      );
    });

    it('should handle multiple expired orders independently', async () => {
      const orderA = makeExpiredOrder();
      const orderB = makeExpiredOrder({
        _id: ORDER_B,
        paymentSession: { reference: 'ref-xyz' },
        items: [{ offerId: OFFER_ID, quantity: 1 }],
      });
      orderModel.find.mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([orderA, orderB]),
      });
      claimWins(orderA, orderB);
      // First: Konnect unreachable (skip), Second: not completed (expire)
      konnectService.getPaymentDetails
        .mockRejectedValueOnce(new Error('timeout'))
        .mockResolvedValueOnce({
          payment: { id: 'p2', amount: 5000, status: 'failed' },
        });

      await task.handlePaymentExpiry();

      // OrderA skipped, OrderB expired
      expect(orderModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(orderModel.findOneAndUpdate).toHaveBeenCalledWith(
        CLAIM(ORDER_B),
        expect.objectContaining({ status: OrderStatus.EXPIRED }),
        expect.anything(),
      );
    });

    it('should handle order with empty items array during expiry', async () => {
      const order = makeExpiredOrder({ items: [] });
      orderModel.find.mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([order]),
      });
      claimWins(order);
      konnectService.getPaymentDetails.mockResolvedValue({
        payment: { id: 'p1', amount: 10000, status: 'pending' },
      });

      await task.handlePaymentExpiry();

      expect(orderModel.findOneAndUpdate).toHaveBeenCalled();
      expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });
  });
});
