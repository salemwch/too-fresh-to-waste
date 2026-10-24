import { plainToClass } from 'class-transformer';

import { OrderCompletedEvent } from '../../../common/events';
import { buildOrderCompletedEvent, CompletableOrder } from '../order-completed-event.util';

const order = (overrides: Partial<CompletableOrder> = {}): CompletableOrder => ({
  _id: 'order-1',
  customerId: 'customer-1',
  merchantId: 'merchant-1',
  establishmentId: 'establishment-1',
  items: [
    { quantity: 2, offerId: 'offer-1' },
    { quantity: 1, offerId: 'offer-2' },
  ],
  pricing: { total: 18, subtotal: 15 },
  ...overrides,
});

const completedAt = new Date('2026-10-23T12:00:00.000Z');

describe('buildOrderCompletedEvent', () => {
  it.each([
    ['a delivery', 'delivery', 'delivery'],
    ['a pickup', 'pickup', 'pickup'],
    ['an order stored before deliveryMode existed', undefined, 'pickup'],
  ] as const)('tells loyalty how %s was received', (_label, deliveryMode, expected) => {
    const event = buildOrderCompletedEvent(
      order(deliveryMode === undefined ? {} : { deliveryMode }),
      completedAt,
    );

    expect(event.metadata?.deliveryMode).toBe(expected);
  });

  it('keeps the delivery mode through the JSON round trip RabbitMQ makes', () => {
    const sent = JSON.parse(
      JSON.stringify(buildOrderCompletedEvent(order({ deliveryMode: 'delivery' }), completedAt)),
    ) as object;

    const received = plainToClass(OrderCompletedEvent, sent);

    expect(received.metadata?.deliveryMode).toBe('delivery');
    expect(received.metadata?.itemCount).toBe(3);
  });

  it('counts every bag and splits subtotal from total', () => {
    const event = buildOrderCompletedEvent(order(), completedAt);

    expect(event).toMatchObject({
      orderId: 'order-1',
      userId: 'customer-1',
      merchantId: 'merchant-1',
      offerId: 'offer-1',
      totalAmount: 18,
      subtotalAmount: 15,
      establishmentId: 'establishment-1',
      completedAt,
    });
    expect(event.metadata?.itemCount).toBe(3);
  });
});
