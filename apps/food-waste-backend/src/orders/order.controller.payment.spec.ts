import { BadRequestException, HttpStatus, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';

import { UserRole } from '@foodwaste/shared';

import { GUARDS_METADATA } from '@nestjs/common/constants';
import { THROTTLER_LIMIT, THROTTLER_TTL } from '@nestjs/throttler/dist/throttler.constants';

import { ROLES_KEY } from '../common/decorators/roles.decorator';
import { createAppValidationPipe } from '../common/errors/validation-pipe';
import { RolesGuard } from '../auth/guards/roles.guard';
import { UserThrottlerGuard } from '../common/guards/user-throttler.guard';

import { CheckPaymentDto } from './DTO/check-payment.dto';
import { OrdersController } from './order.controller';

import type { AuthenticatedRequest } from '../common/decorators/get-user.decorator';

const ORDER_ID = new Types.ObjectId().toString();
const USER_ID = new Types.ObjectId().toString();
const PAY_URL = 'https://konnect.network/pay/test-ref';

const makeReq = (overrides: Record<string, unknown> = {}): AuthenticatedRequest =>
  ({
    user: {
      userId: USER_ID,
      email: 'consumer@test.com',
      role: UserRole.CONSUMER,
    },
    ...overrides,
  }) as any;

const makeOrder = (overrides: Record<string, unknown> = {}) => ({
  _id: ORDER_ID,
  orderNumber: 'ORD-100',
  status: 'pending_payment',
  paymentMethod: 'online',
  customerId: {
    _id: new Types.ObjectId(),
    firstName: 'Ahmed',
    lastName: 'Test',
    email: 'ahmed@test.com',
  },
  pricing: { total: 15, currency: 'TND' },
  ...overrides,
});

describe('OrdersController — retryPayment', () => {
  let controller: OrdersController;
  let ordersService: { findById: jest.Mock };
  let konnectOrderService: { createRetrySession: jest.Mock };
  let logger: Record<string, jest.Mock>;
  let merchantSalesService: { summary: jest.Mock; chart: jest.Mock };
  let unpaidOrders: { checkOrderPayment: jest.Mock };

  beforeEach(() => {
    ordersService = { findById: jest.fn() };
    unpaidOrders = { checkOrderPayment: jest.fn() };
    konnectOrderService = { createRetrySession: jest.fn() };
    logger = {
      log: jest.fn(),
      error: jest.fn(),
      warn: jest.fn(),
      debug: jest.fn(),
      setContext: jest.fn(),
    };
    merchantSalesService = { summary: jest.fn(), chart: jest.fn() };

    controller = new OrdersController(
      ordersService as any,
      logger as any,
      konnectOrderService as any,
      merchantSalesService as any,
      unpaidOrders as any,
    );
  });

  afterEach(() => {
    jest.resetAllMocks();
  });

  it('should return payUrl on successful retry', async () => {
    ordersService.findById.mockResolvedValue(makeOrder());
    konnectOrderService.createRetrySession.mockResolvedValue({
      payUrl: PAY_URL,
      paymentRef: 'test-ref',
    });

    const result = await controller.retryPayment(ORDER_ID, makeReq());

    expect(result).toEqual({
      statusCode: HttpStatus.OK,
      message: 'Payment session ready',
      data: { payUrl: PAY_URL },
    });
  });

  it('should pass customer info from populated order', async () => {
    ordersService.findById.mockResolvedValue(makeOrder());
    konnectOrderService.createRetrySession.mockResolvedValue({
      payUrl: PAY_URL,
      paymentRef: 'ref',
    });

    await controller.retryPayment(ORDER_ID, makeReq());

    expect(konnectOrderService.createRetrySession).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        firstName: 'Ahmed',
        lastName: 'Test',
        email: 'ahmed@test.com',
      }),
    );
  });

  it('should fall back to req.user.email when customer email is missing', async () => {
    ordersService.findById.mockResolvedValue(
      makeOrder({
        customerId: { _id: new Types.ObjectId(), firstName: 'X', lastName: 'Y' },
      }),
    );
    konnectOrderService.createRetrySession.mockResolvedValue({
      payUrl: PAY_URL,
      paymentRef: 'ref',
    });

    await controller.retryPayment(ORDER_ID, makeReq());

    expect(konnectOrderService.createRetrySession).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ email: 'consumer@test.com' }),
    );
  });

  it('should throw if order is not found', async () => {
    ordersService.findById.mockRejectedValue(new NotFoundException('Order not found'));

    await expect(controller.retryPayment('bad-id', makeReq())).rejects.toThrow(NotFoundException);
  });

  it('should propagate BadRequestException from createRetrySession', async () => {
    ordersService.findById.mockResolvedValue(makeOrder({ status: 'confirmed' }));
    konnectOrderService.createRetrySession.mockRejectedValue(
      new BadRequestException('Order is not awaiting payment'),
    );

    await expect(controller.retryPayment(ORDER_ID, makeReq())).rejects.toThrow(
      'Order is not awaiting payment',
    );
  });

  it('should call ordersService.findById with correct userId and role', async () => {
    ordersService.findById.mockResolvedValue(makeOrder());
    konnectOrderService.createRetrySession.mockResolvedValue({
      payUrl: PAY_URL,
      paymentRef: 'ref',
    });

    await controller.retryPayment(ORDER_ID, makeReq());

    expect(ordersService.findById).toHaveBeenCalledWith(ORDER_ID, USER_ID, UserRole.CONSUMER);
  });

  it('should use empty strings for missing customer firstName/lastName', async () => {
    ordersService.findById.mockResolvedValue(
      makeOrder({ customerId: { _id: new Types.ObjectId() } }),
    );
    konnectOrderService.createRetrySession.mockResolvedValue({
      payUrl: PAY_URL,
      paymentRef: 'ref',
    });

    await controller.retryPayment(ORDER_ID, makeReq());

    expect(konnectOrderService.createRetrySession).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ firstName: '', lastName: '' }),
    );
  });
});

describe('OrdersController - checkPayment (POST /orders/:id/payment/check)', () => {
  const calls: string[] = [];
  let ordersService: { findById: jest.Mock };
  let unpaidOrders: { checkOrderPayment: jest.Mock };
  let controller: OrdersController;

  // Built per test: the suite above calls jest.resetAllMocks() after each test.
  beforeEach(() => {
    calls.length = 0;
    ordersService = {
      findById: jest.fn(async () => {
        calls.push('read');
        const order = await Promise.resolve(
          makeOrder({ status: 'reserved', paymentStatus: 'paid', commission: { rate: 0.19 } }),
        );
        return order;
      }),
    };
    unpaidOrders = {
      checkOrderPayment: jest.fn(async () => {
        calls.push('check');
        await Promise.resolve();
      }),
    };
    controller = new OrdersController(
      ordersService as any,
      { log: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() } as any,
      {} as any,
      {} as any,
      unpaidOrders as any,
    );
  });

  it.each([[{ outcome: 'failed' as const }], [{}]])(
    'checks with Konnect for the caller, then answers with the order as it is now (%o)',
    async dto => {
      const result = await controller.checkPayment(ORDER_ID, dto, makeReq());

      expect(unpaidOrders.checkOrderPayment).toHaveBeenCalledWith(
        ORDER_ID,
        USER_ID,
        'outcome' in dto ? dto.outcome : undefined,
      );
      expect(ordersService.findById).toHaveBeenCalledWith(ORDER_ID, USER_ID, UserRole.CONSUMER);
      expect(calls).toEqual(['check', 'read']);
      expect(result.statusCode).toBe(HttpStatus.OK);
      expect(result.data).toMatchObject({ status: 'reserved', paymentStatus: 'paid' });
    },
  );

  it('answers with the consumer view: the merchant commission never reaches the customer', async () => {
    const result = await controller.checkPayment(ORDER_ID, {}, makeReq());
    expect(JSON.stringify(result.data)).not.toContain('commission');
  });

  it('an order that is not the caller is refused before anything is read back', async () => {
    unpaidOrders.checkOrderPayment.mockRejectedValueOnce(new NotFoundException('ORDER_NOT_FOUND'));
    await expect(controller.checkPayment(ORDER_ID, {}, makeReq())).rejects.toThrow(
      NotFoundException,
    );
    expect(ordersService.findById).not.toHaveBeenCalled();
  });
});

describe('POST /orders/:id/payment/check - what the route itself enforces', () => {
  const handler = OrdersController.prototype.checkPayment;

  it('is for consumers, behind the role guard and the per-user throttle', () => {
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual([UserRole.CONSUMER]);
    const guards = Reflect.getMetadata(GUARDS_METADATA, handler) as unknown[];
    expect(guards).toEqual(expect.arrayContaining([RolesGuard, UserThrottlerGuard]));
  });

  it('allows 30 checks a minute per user (each one is a live Konnect call)', () => {
    expect(Reflect.getMetadata(`${THROTTLER_LIMIT}default`, handler)).toBe(30);
    expect(Reflect.getMetadata(`${THROTTLER_TTL}default`, handler)).toBe(60_000);
  });

  describe('its body, through the application validation pipe', () => {
    const pipe = createAppValidationPipe();
    const validate = async (body: unknown): Promise<unknown> => {
      const r = await pipe.transform(body, { type: 'body', metatype: CheckPaymentDto });
      return r;
    };

    it.each([[{}], [{ outcome: 'failed' }]])('accepts %o', async body => {
      await expect(validate(body)).resolves.toEqual(body);
    });

    it.each([
      ['an unknown outcome', { outcome: 'success' }],
      ['an outcome that is not a string', { outcome: 1 }],
      ['an extra field', { outcome: 'failed', paid: true }],
    ])('refuses %s', async (_label, body) => {
      await expect(validate(body)).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
