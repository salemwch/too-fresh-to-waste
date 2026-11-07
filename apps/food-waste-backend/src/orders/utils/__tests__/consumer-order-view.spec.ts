import { UserRole } from '@foodwaste/shared';
import { Types } from 'mongoose';

import { deliveryCodeFor, toConsumerOrderView } from '../consumer-order-view';

/**
 * Who sees an order's code on the consumer side: the customer of a delivery
 * order, as `deliveryCode`, and nobody ever as `pickupDetails.pickupCode`.
 * The list projection (DELIVERY_CODE_PROJECTION) runs in MongoDB and is held
 * to the same rule by `test/flows/order-handover-code.integration.spec.ts`.
 */

const CODE = '0427';
const customer = new Types.ObjectId();

const order = (mode: 'pickup' | 'delivery', customerRef: unknown = { _id: customer }) => ({
  _id: new Types.ObjectId(),
  deliveryMode: mode,
  customerId: customerRef,
  pickupDetails: { pickupCode: CODE, qrCode: 'QR-1', timeSlot: { startTime: '18:00' } },
});

const me = { userId: customer.toString(), role: UserRole.CONSUMER };

describe('deliveryCodeFor', () => {
  it.each<[string, ReturnType<typeof order>, typeof me, string | undefined]>([
    ['the customer, delivery, populated customer', order('delivery'), me, CODE],
    ['the customer, delivery, stored id', order('delivery', customer), me, CODE],
    ['the customer, delivery, id as a string', order('delivery', customer.toString()), me, CODE],
    ['the customer, pickup', order('pickup'), me, undefined],
    [
      'another consumer, delivery',
      order('delivery'),
      { userId: new Types.ObjectId().toString(), role: UserRole.CONSUMER },
      undefined,
    ],
    ...[UserRole.MERCHANT, UserRole.ADMIN, UserRole.DRIVER, UserRole.MODERATOR].map(
      role =>
        [
          `the customer's id under the ${role} role, delivery`,
          order('delivery'),
          { userId: customer.toString(), role },
          undefined,
        ] as [string, ReturnType<typeof order>, typeof me, undefined],
    ),
  ])('%s', (_label, o, viewer, expected) => {
    expect(deliveryCodeFor(o, viewer)).toBe(expected);
  });

  it.each([
    ['no customer', { deliveryMode: 'delivery', pickupDetails: { pickupCode: CODE } }],
    ['no pickupDetails', { deliveryMode: 'delivery', customerId: customer }],
    [
      'a null pickupDetails',
      { deliveryMode: 'delivery', customerId: customer, pickupDetails: null },
    ],
    [
      'a code that is not a string',
      { deliveryMode: 'delivery', customerId: customer, pickupDetails: { pickupCode: 427 } },
    ],
  ])('gives nothing for %s', (_label, o) => {
    expect(deliveryCodeFor(o, me)).toBeUndefined();
  });
});

describe('toConsumerOrderView', () => {
  it("adds the customer's delivery code and removes pickupDetails.pickupCode", () => {
    const view = toConsumerOrderView(order('delivery'), me) as Record<string, unknown>;

    expect(view['deliveryCode']).toBe(CODE);
    expect(view['pickupDetails']).toEqual({ qrCode: 'QR-1', timeSlot: { startTime: '18:00' } });
  });

  it('a pickup order: no code anywhere', () => {
    const view = toConsumerOrderView(order('pickup'), me) as Record<string, unknown>;

    expect(view).not.toHaveProperty('deliveryCode');
    expect(view['pickupDetails']).not.toHaveProperty('pickupCode');
  });

  it('drops a deliveryCode the input already carried when the viewer may not see it', () => {
    const view = toConsumerOrderView({ ...order('pickup'), deliveryCode: CODE }, me);

    expect(view).not.toHaveProperty('deliveryCode');
  });

  it('never changes the order it was given', () => {
    const input = order('delivery');

    toConsumerOrderView(input, me);

    expect(input.pickupDetails.pickupCode).toBe(CODE);
    expect(input).not.toHaveProperty('deliveryCode');
  });

  it('leaves an order without pickupDetails as it is', () => {
    const input = { _id: 'x', deliveryMode: 'pickup', customerId: customer, pickupDetails: null };

    expect(toConsumerOrderView(input, me)).toEqual(input);
  });
});
