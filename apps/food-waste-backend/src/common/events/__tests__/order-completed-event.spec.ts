import { OrderCompletedEvent } from '../order.events';

describe('OrderCompletedEvent', () => {
  it('carries establishmentId when constructed with one', () => {
    const event = new OrderCompletedEvent(
      'order-1',
      'user-1',
      'merchant-1',
      'offer-1',
      12.5,
      new Date(),
      { itemCount: 1 },
      10,
      'establishment-1',
    );

    expect(event.establishmentId).toBe('establishment-1');
    expect(event.subtotalAmount).toBe(10);
  });
});
