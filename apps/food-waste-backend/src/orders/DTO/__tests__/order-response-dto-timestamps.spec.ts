/**
 * `paidAt`, `pickedUpAt` and `deliveredAt` reach the client through the
 * response DTOs, not just the projection. `excludeExtraneousValues: true`
 * strips every field without `@Expose()`, so a field read by the service but
 * not exposed here is silently dropped from the response: the app's 30-minute
 * cancel window (`paidAt`) and the 24-hour report window (`pickedUpAt` /
 * `deliveredAt`) would then never open. Run the way OrdersController.findOne
 * runs it: JSON round trip of the document (`toPlain`), then plainToInstance.
 */
import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';

import { ConsumerOrderResponseDto, MerchantOrderResponseDto } from '../order-response.dto';

const PAID_AT = new Date('2026-10-21T09:00:00.000Z');
const PICKED_UP_AT = new Date('2026-10-21T12:30:00.000Z');
const DELIVERED_AT = new Date('2026-10-21T13:10:00.000Z');

/** What the controller hands to the DTO: the document after JSON.stringify/parse. */
const toPlain = (doc: unknown): Record<string, unknown> =>
  JSON.parse(JSON.stringify(doc)) as Record<string, unknown>;

const order = (extra: Record<string, unknown>) =>
  toPlain({
    _id: 'order-1',
    orderNumber: 'ORD-1',
    status: 'picked_up',
    paymentStatus: 'paid',
    deliveryMode: 'pickup',
    secretInternalField: 'never sent',
    ...extra,
  });

describe.each<[string, new () => object]>([
  ['ConsumerOrderResponseDto', ConsumerOrderResponseDto],
  ['MerchantOrderResponseDto', MerchantOrderResponseDto],
])('%s', (_name, Dto) => {
  const serialise = (plain: Record<string, unknown>) =>
    toPlain(plainToInstance(Dto, plain, { excludeExtraneousValues: true }));

  it('sends paidAt, pickedUpAt and deliveredAt as ISO strings', () => {
    const body = serialise(
      order({ paidAt: PAID_AT, pickedUpAt: PICKED_UP_AT, deliveredAt: DELIVERED_AT }),
    );

    expect(body).toMatchObject({
      paidAt: PAID_AT.toISOString(),
      pickedUpAt: PICKED_UP_AT.toISOString(),
      deliveredAt: DELIVERED_AT.toISOString(),
    });
    // The DTO still strips what it does not expose.
    expect(body).not.toHaveProperty('secretInternalField');
  });

  it('leaves them out when the order has none (paid before paidAt existed, not yet received)', () => {
    const body = serialise(order({}));

    expect(body).not.toHaveProperty('paidAt');
    expect(body).not.toHaveProperty('pickedUpAt');
    expect(body).not.toHaveProperty('deliveredAt');
  });
});
