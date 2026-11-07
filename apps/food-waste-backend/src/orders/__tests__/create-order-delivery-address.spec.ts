/**
 * OrdersService.create - a delivery without an address is refused up front.
 *
 * The distance-based delivery fee needs the address's coordinates. This used
 * to be a non-null assertion deep in the transaction: a delivery order with no
 * address threw a TypeError (a 500) after offers had already been marked sold
 * out. CreateOrderDto stops it over HTTP; the service now stops it for every
 * caller, before any database work.
 */

import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

import { appError } from '../../common/errors';
import { OrdersService } from '../order.service';

import type { CreateOrderDto } from '../DTO/create-order.dto';

const buildService = () => {
  const startSession = jest.fn().mockRejectedValue(new Error('reached the database'));
  const service = Object.create(OrdersService.prototype) as OrdersService;
  // No switch set, as on a fresh deploy: delivery orders are on.
  const configService = { get: (_key: string, fallback?: unknown) => fallback };
  Object.assign(service, { orderModel: { db: { startSession } }, configService });
  return { service, startSession };
};

const order = (extra: Partial<CreateOrderDto>): CreateOrderDto =>
  ({
    offerId: new Types.ObjectId().toString(),
    quantity: 1,
    paymentMethod: 'pay_on_delivery',
    deliveryMode: 'delivery',
    ...extra,
  }) as CreateOrderDto;

describe('OrdersService.create - delivery address', () => {
  it('refuses a delivery with no address before touching the database', async () => {
    const { service, startSession } = buildService();

    await expect(service.create(order({}), new Types.ObjectId().toString())).rejects.toThrow(
      new BadRequestException(appError('DELIVERY_ADDRESS_REQUIRED')),
    );
    expect(startSession).not.toHaveBeenCalled();
  });

  it('refuses a delivery whose address has no coordinates', async () => {
    const { service, startSession } = buildService();
    const noCoordinates = { street: '1 rue de Marseille', city: 'Tunis' };

    await expect(
      service.create(
        order({ deliveryAddress: noCoordinates } as unknown as Partial<CreateOrderDto>),
        new Types.ObjectId().toString(),
      ),
    ).rejects.toThrow(new BadRequestException(appError('DELIVERY_ADDRESS_REQUIRED')));
    expect(startSession).not.toHaveBeenCalled();
  });

  it('lets a pickup through without an address (it reaches the database step)', async () => {
    const { service, startSession } = buildService();

    await expect(
      service.create(
        order({
          deliveryMode: 'pickup',
          paymentMethod: 'cash_on_pickup',
        } as Partial<CreateOrderDto>),
        new Types.ObjectId().toString(),
      ),
    ).rejects.toThrow('reached the database');
    expect(startSession).toHaveBeenCalledTimes(1);
  });

  it('lets a delivery with coordinates through to the database step', async () => {
    const { service, startSession } = buildService();
    const address = {
      street: '1 rue de Marseille',
      city: 'Tunis',
      coordinates: { lat: 36.8, lng: 10.18 },
    };

    await expect(
      service.create(
        order({ deliveryAddress: address } as unknown as Partial<CreateOrderDto>),
        new Types.ObjectId().toString(),
      ),
    ).rejects.toThrow('reached the database');
    expect(startSession).toHaveBeenCalledTimes(1);
  });
});
