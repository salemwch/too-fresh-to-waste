/**
 * OrdersService.create obeys FEATURE_DELIVERY_ORDERS.
 *
 * The switch stops new delivery orders during an incident. The apps hide
 * delivery while it is off, but an app that could not read the switch, or a
 * direct API call, must still be refused, before anything is reserved (the
 * database is never reached, so no stock moves). Pickup orders and delivery
 * orders already placed are never affected: `kill-switch-sites.spec.ts` holds
 * the switch to this one creation path.
 */

import { ForbiddenException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Types } from 'mongoose';

import { appError } from '../../common/errors';
import type { CreateOrderDto } from '../DTO/create-order.dto';
import { OrdersService } from '../order.service';

const buildService = (deliverySwitch: string | undefined) => {
  const startSession = jest.fn().mockRejectedValue(new Error('reached the database'));
  const configService = {
    get: (key: string, fallback?: unknown) =>
      key === 'FEATURE_DELIVERY_ORDERS' ? (deliverySwitch ?? fallback) : fallback,
  } as unknown as ConfigService;
  const service = Object.create(OrdersService.prototype) as OrdersService;
  Object.assign(service, { orderModel: { db: { startSession } }, configService });
  return { service, startSession };
};

const deliveryOrder = (): CreateOrderDto =>
  ({
    offerId: new Types.ObjectId().toString(),
    quantity: 1,
    paymentMethod: 'pay_on_delivery',
    deliveryMode: 'delivery',
    deliveryAddress: { street: 'Rue de Marseille', city: 'Tunis', coordinates: [10.18, 36.8] },
  }) as unknown as CreateOrderDto;

const pickupOrder = (): CreateOrderDto =>
  ({
    offerId: new Types.ObjectId().toString(),
    quantity: 1,
    paymentMethod: 'cash_on_pickup',
    deliveryMode: 'pickup',
  }) as unknown as CreateOrderDto;

const customer = () => new Types.ObjectId().toString();

describe('OrdersService.create - FEATURE_DELIVERY_ORDERS', () => {
  it.each(['false', 'FALSE', ' false ', 'off', '0', 'no'])(
    'refuses a new delivery order before touching the database when the switch is %j',
    async value => {
      const { service, startSession } = buildService(value);

      await expect(service.create(deliveryOrder(), customer())).rejects.toThrow(
        new ForbiddenException(appError('DELIVERY_UNAVAILABLE')),
      );
      expect(startSession).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, '', '  ', 'true', 'True'])(
    'takes a delivery order when the switch is %j (missing or empty means on)',
    async value => {
      const { service, startSession } = buildService(value);

      await expect(service.create(deliveryOrder(), customer())).rejects.toThrow(
        'reached the database',
      );
      expect(startSession).toHaveBeenCalledTimes(1);
    },
  );

  it('never blocks a pickup order, even with delivery off', async () => {
    const { service, startSession } = buildService('false');

    await expect(service.create(pickupOrder(), customer())).rejects.toThrow('reached the database');
    expect(startSession).toHaveBeenCalledTimes(1);
  });
});
