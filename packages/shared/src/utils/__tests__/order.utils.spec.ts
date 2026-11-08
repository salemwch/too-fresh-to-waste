import { OrderStatus, PaymentStatus } from '../../enums/order.enum';
import {
  getEstablishmentImage,
  getEstablishmentName,
  getOfferImage,
  isActiveOrder,
  isHistoryOrder,
} from '../order.utils';

import type { Order, PopulatedEstablishment, PopulatedOffer } from '../../types/order.types';

/**
 * `order.establishmentId` is a raw id on older endpoints and a populated object
 * on my-orders / order detail, and `items[].offerId` has the same split. These
 * helpers are the one place that union is resolved, so every shape a real
 * response can take - including the malformed ones a populate can produce - is
 * enumerated here.
 */

type OrderItem = Order['items'][number];

const item = (offerId: OrderItem['offerId']): OrderItem => ({
  offerId,
  offerTitle: 'Surprise bag',
  quantity: 1,
  unitPrice: 5,
  totalPrice: 5,
  originalPrice: 15,
  discountAmount: 10,
});

const makeOrder = (overrides: Partial<Order> = {}): Order => ({
  _id: 'order-1',
  orderNumber: 'ORD-0001',
  customerId: 'customer-1',
  establishmentId: 'est-1',
  merchantId: 'merchant-1',
  items: [item('offer-1')],
  status: OrderStatus.PENDING,
  paymentStatus: PaymentStatus.PENDING,
  pickupDetails: {
    timeSlot: { startTime: '18:00', endTime: '19:00' },
    scheduledDate: '2026-10-12',
    qrCode: 'qr',
  },
  paymentDetails: { method: 'cash_on_pickup', amount: 5, currency: 'TND' },
  pricing: {
    subtotal: 5,
    discountAmount: 10,
    taxAmount: 0,
    deliveryFee: 0,
    total: 5,
    currency: 'TND',
  },
  donationAmount: 0.0475,
  createdAt: '2026-10-12T10:00:00.000Z',
  updatedAt: '2026-10-12T10:00:00.000Z',
  ...overrides,
});

const establishment = (fields: Partial<PopulatedEstablishment>): PopulatedEstablishment => ({
  _id: 'est-1',
  name: 'Boulangerie du Lac',
  ...fields,
});

/** A runtime shape outside the declared type, as a populate or old API can return. */
const withRawEstablishment = (value: unknown): Order =>
  makeOrder({ establishmentId: value as Order['establishmentId'] });

describe('getEstablishmentName', () => {
  it('returns the populated name', () => {
    const order = makeOrder({ establishmentId: establishment({ name: 'Boulangerie du Lac' }) });
    expect(getEstablishmentName(order)).toBe('Boulangerie du Lac');
  });

  it('keeps a non-Latin name intact', () => {
    const order = makeOrder({ establishmentId: establishment({ name: 'مخبزة البحيرة' }) });
    expect(getEstablishmentName(order)).toBe('مخبزة البحيرة');
  });

  it.each([
    ['a raw id string (unpopulated)', 'est-1'],
    ['a populated object with an empty name', { _id: 'est-1', name: '' }],
    ['a populated object with no name field', { _id: 'est-1' }],
    ['null (populate of a deleted establishment)', null],
    ['undefined', undefined],
  ])('falls back to "Restaurant" for %s', (_label, value) => {
    // A blank or missing name must never render as an empty title.
    expect(getEstablishmentName(withRawEstablishment(value))).toBe('Restaurant');
  });
});

describe('getEstablishmentImage', () => {
  it('returns the first image of a populated establishment', () => {
    const order = makeOrder({
      establishmentId: establishment({ images: ['https://cdn/a.jpg', 'https://cdn/b.jpg'] }),
    });
    expect(getEstablishmentImage(order)).toBe('https://cdn/a.jpg');
  });

  it.each([
    ['a raw id string (unpopulated)', 'est-1'],
    ['a populated object with an empty images array', { _id: 'est-1', name: 'X', images: [] }],
    ['a populated object with no images field', { _id: 'est-1', name: 'X' }],
    [
      'a populated object whose images is not an array',
      { _id: 'est-1', name: 'X', images: 'a.jpg' },
    ],
    ['undefined', undefined],
  ])('is undefined for %s', (_label, value) => {
    expect(getEstablishmentImage(withRawEstablishment(value))).toBeUndefined();
  });

  it('returns an empty-string first image as-is rather than treating it as absent', () => {
    // Current behaviour: only array length is checked, not the URL itself.
    const order = makeOrder({
      establishmentId: establishment({ images: ['', 'https://cdn/b.jpg'] }),
    });
    expect(getEstablishmentImage(order)).toBe('');
  });

  it('throws on a null establishment, unlike getEstablishmentName', () => {
    // Reported gap: `typeof null === 'object'` passes the guard and `.images`
    // is then read from null. A populate whose establishment was deleted
    // yields exactly this null. Flip when the guard gains a null check.
    expect(() => getEstablishmentImage(withRawEstablishment(null))).toThrow(TypeError);
  });
});

describe('getOfferImage', () => {
  const populatedOffer = (fields: Partial<PopulatedOffer>): PopulatedOffer => ({
    _id: 'offer-1',
    ...fields,
  });

  it('returns the first image of the first populated offer', () => {
    const order = makeOrder({
      items: [item(populatedOffer({ images: ['https://cdn/o1.jpg', 'https://cdn/o2.jpg'] }))],
    });
    expect(getOfferImage(order)).toBe('https://cdn/o1.jpg');
  });

  it('reads only the first item, even when a later item has an image', () => {
    const order = makeOrder({
      items: [
        item(populatedOffer({ images: [] })),
        item(populatedOffer({ images: ['later.jpg'] })),
      ],
    });
    expect(getOfferImage(order)).toBeUndefined();
  });

  it.each([
    ['an empty items array', []],
    ['a missing items array', undefined],
    ['a null first item', [null]],
  ])('is undefined for %s', (_label, items) => {
    expect(getOfferImage(makeOrder({ items: items as unknown as Order['items'] }))).toBeUndefined();
  });

  it.each([
    ['a raw offer id string (unpopulated)', 'offer-1'],
    ['a null offerId (populate of a deleted offer)', null],
    ['a populated offer with an empty images array', { _id: 'offer-1', images: [] }],
    ['a populated offer with no images field', { _id: 'offer-1' }],
    ['a populated offer whose images is not an array', { _id: 'offer-1', images: 'o.jpg' }],
  ])('is undefined when the first item has %s', (_label, offerId) => {
    const order = makeOrder({ items: [item(offerId as OrderItem['offerId'])] });
    expect(getOfferImage(order)).toBeUndefined();
  });

  // The copy taken when the order was placed (`items[].offerImage`) wins, so
  // an offer edited or reactivated later never changes a past order's card.
  describe('the copy taken when the order was placed', () => {
    const withCopy = (offerImage: unknown, offerId: OrderItem['offerId']): Order =>
      makeOrder({
        items: [{ ...item(offerId), offerImage } as OrderItem],
      });
    const live = populatedOffer({ images: ['https://cdn/live.jpg'] });

    it('is preferred to the live populated offer', () => {
      expect(getOfferImage(withCopy('https://cdn/copy.jpg', live))).toBe('https://cdn/copy.jpg');
    });

    it('is used when the offer is not populated', () => {
      expect(getOfferImage(withCopy('https://cdn/copy.jpg', 'offer-1'))).toBe(
        'https://cdn/copy.jpg',
      );
    });

    it.each([
      ['an empty copy', ''],
      ['no copy (an order placed before it)', undefined],
      ['a copy that is not a string', 42],
    ])('falls back to the live offer for %s', (_label, copy) => {
      expect(getOfferImage(withCopy(copy, live))).toBe('https://cdn/live.jpg');
    });

    it('is undefined with no copy and an unpopulated offer', () => {
      expect(getOfferImage(withCopy(undefined, 'offer-1'))).toBeUndefined();
    });
  });
});

/**
 * Every OrderStatus must land in exactly one of the two lists. Typing the table
 * as a Record<OrderStatus, ...> makes a new enum member a compile error here,
 * and iterating Object.values(OrderStatus) makes it a test failure too.
 */
const EXPECTED_BUCKET: Record<OrderStatus, 'active' | 'history'> = {
  [OrderStatus.PENDING]: 'active',
  [OrderStatus.PENDING_PAYMENT]: 'active',
  [OrderStatus.RESERVED]: 'active',
  [OrderStatus.CONFIRMED]: 'active',
  [OrderStatus.READY_FOR_PICKUP]: 'active',
  [OrderStatus.PICKED_UP]: 'history',
  [OrderStatus.COMPLETED]: 'history',
  [OrderStatus.DRIVER_ASSIGNED]: 'active',
  [OrderStatus.OUT_FOR_DELIVERY]: 'active',
  [OrderStatus.DELIVERED]: 'history',
  [OrderStatus.CANCELLED]: 'history',
  [OrderStatus.EXPIRED]: 'history',
  [OrderStatus.REFUNDED]: 'history',
};

describe('isActiveOrder / isHistoryOrder', () => {
  describe.each(Object.values(OrderStatus))('status %s', status => {
    const order = makeOrder({ status });

    it('has an expected bucket (a newly added status must be classified here)', () => {
      expect(EXPECTED_BUCKET[status]).toMatch(/^(active|history)$/);
    });

    it('is classified as its expected bucket', () => {
      const bucket = EXPECTED_BUCKET[status];
      expect(isActiveOrder(order)).toBe(bucket === 'active');
      expect(isHistoryOrder(order)).toBe(bucket === 'history');
    });

    it('is in exactly one bucket, so no order shows in both tabs or in neither', () => {
      expect(Number(isActiveOrder(order)) + Number(isHistoryOrder(order))).toBe(1);
    });
  });

  it.each([
    [
      'pickup',
      [
        OrderStatus.PENDING,
        OrderStatus.RESERVED,
        OrderStatus.CONFIRMED,
        OrderStatus.READY_FOR_PICKUP,
      ],
      OrderStatus.PICKED_UP,
    ],
    [
      'delivery',
      [
        OrderStatus.PENDING,
        OrderStatus.CONFIRMED,
        OrderStatus.DRIVER_ASSIGNED,
        OrderStatus.OUT_FOR_DELIVERY,
      ],
      OrderStatus.DELIVERED,
    ],
  ] as const)(
    'the %s chain stays active until its terminal step moves it to history',
    (deliveryMode, inProgress, terminal) => {
      for (const status of inProgress) {
        const order = makeOrder({ status, deliveryMode });
        expect([status, isActiveOrder(order), isHistoryOrder(order)]).toEqual([
          status,
          true,
          false,
        ]);
      }
      const done = makeOrder({ status: terminal, deliveryMode });
      expect([isActiveOrder(done), isHistoryOrder(done)]).toEqual([false, true]);
    },
  );

  it('classifies by status alone, whatever the delivery mode', () => {
    for (const status of Object.values(OrderStatus)) {
      const pickup = makeOrder({ status, deliveryMode: 'pickup' });
      const delivery = makeOrder({ status, deliveryMode: 'delivery' });
      const legacy = makeOrder({ status });
      expect(isActiveOrder(pickup)).toBe(isActiveOrder(delivery));
      expect(isActiveOrder(legacy)).toBe(isActiveOrder(delivery));
      expect(isHistoryOrder(pickup)).toBe(isHistoryOrder(delivery));
    }
  });

  it('puts an unknown status (a backend value this build does not know) in neither bucket', () => {
    // Current behaviour: an order with a status added server-side after this
    // build shipped appears in neither the active nor the history list.
    const order = makeOrder({ status: 'archived' as OrderStatus });
    expect([isActiveOrder(order), isHistoryOrder(order)]).toEqual([false, false]);
  });
});
