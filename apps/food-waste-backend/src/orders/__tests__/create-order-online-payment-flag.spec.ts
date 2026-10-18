/**
 * OrdersService.create obeys FEATURE_ONLINE_PAYMENT.
 *
 * The flag was only reported to the apps (GET /config/features), which hide
 * online payment while it is off. The server accepted `online` anyway, so a
 * direct API call created an order waiting for a payment that could never
 * start, holding its stock until the expiry sweep. It is now refused before
 * anything is reserved.
 */

import { BadRequestException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Types } from 'mongoose';

import { appError } from '../../common/errors';
import type { CreateOrderDto } from '../DTO/create-order.dto';
import { OrdersService } from '../order.service';

const buildService = (onlinePaymentFlag: string | undefined) => {
  const startSession = jest.fn().mockRejectedValue(new Error('reached the database'));
  const configService = {
    get: (key: string, fallback?: unknown) =>
      key === 'FEATURE_ONLINE_PAYMENT' ? (onlinePaymentFlag ?? fallback) : fallback,
  } as unknown as ConfigService;
  const service = Object.create(OrdersService.prototype) as OrdersService;
  Object.assign(service, { orderModel: { db: { startSession } }, configService });
  return { service, startSession };
};

/** `paymentMethod` is a plain string so the test can send what a client could. */
const order = (paymentMethod: string): CreateOrderDto =>
  ({
    offerId: new Types.ObjectId().toString(),
    quantity: 1,
    paymentMethod,
    deliveryMode: 'pickup',
  }) as unknown as CreateOrderDto;

const customer = () => new Types.ObjectId().toString();

describe('OrdersService.create - FEATURE_ONLINE_PAYMENT', () => {
  it.each([undefined, 'false', '', 'TRUE', '1'])(
    'refuses an online order before touching the database when the flag is %j',
    async flag => {
      const { service, startSession } = buildService(flag);

      await expect(service.create(order('online'), customer())).rejects.toThrow(
        new BadRequestException(appError('ONLINE_PAYMENT_UNAVAILABLE')),
      );
      expect(startSession).not.toHaveBeenCalled();
    },
  );

  it('lets an online order through when the flag is "true"', async () => {
    const { service, startSession } = buildService('true');

    await expect(service.create(order('online'), customer())).rejects.toThrow(
      'reached the database',
    );
    expect(startSession).toHaveBeenCalledTimes(1);
  });

  it('never blocks a cash order, whatever the flag', async () => {
    const { service, startSession } = buildService('false');

    await expect(service.create(order('cash_on_pickup'), customer())).rejects.toThrow(
      'reached the database',
    );
    expect(startSession).toHaveBeenCalledTimes(1);
  });
});
