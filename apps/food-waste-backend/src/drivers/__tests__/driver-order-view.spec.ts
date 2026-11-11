import { lastValueFrom, of } from 'rxjs';
import mongoose, { Types } from 'mongoose';

import { OrderSchema } from '../../orders/schemas/order.schema';
import { DriverOrderViewInterceptor } from '../interceptors/driver-order-view.interceptor';
import { toDriverView } from '../utils/driver-order-view';

/**
 * A driver never receives an order's pickup code or QR code: he types the
 * customer's code at the door, so reading it would make it prove nothing.
 * Every DriversController response goes through this; the routes themselves
 * are proved over HTTP in `test/flows/order-handover-code.integration.spec.ts`.
 */

const OrderModel = new mongoose.Mongoose().model('Order', OrderSchema);

const orderDoc = () =>
  new OrderModel({
    orderNumber: 'ORD-1',
    pickupDetails: {
      timeSlot: { startTime: '18:00', endTime: '19:00' },
      scheduledDate: new Date('2026-11-04T10:00:00.000Z'),
      qrCode: 'QR-SECRET',
      pickupCode: '0427',
    },
  });

/** What the driver would have received before the strip. */
const asJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe('toDriverView', () => {
  it('a Mongoose order: the same JSON, minus the two credentials', () => {
    const doc = orderDoc();

    const view = toDriverView(doc) as Record<string, Record<string, unknown>>;

    const expected = asJson(doc) as { pickupDetails: Record<string, unknown> };
    delete expected.pickupDetails['pickupCode'];
    delete expected.pickupDetails['qrCode'];
    expect(view).toEqual(expected);
    expect(view['pickupDetails']).toEqual(
      expect.objectContaining({ timeSlot: { startTime: '18:00', endTime: '19:00' } }),
    );
  });

  it('a list of orders and a page of them', () => {
    const page = { orders: [orderDoc(), orderDoc()], total: 2, page: 1, limit: 20 };

    const text = JSON.stringify([toDriverView([orderDoc()]), toDriverView(page)]);

    expect(text).not.toContain('pickupCode');
    expect(text).not.toContain('qrCode');
    expect(text).not.toContain('QR-SECRET');
    expect((toDriverView(page) as { total: number }).total).toBe(2);
  });

  it('a plain order object, nested anywhere', () => {
    const plain = { data: { order: { pickupDetails: { pickupCode: '0427', instructions: 'x' } } } };

    expect(toDriverView(plain)).toEqual({
      data: { order: { pickupDetails: { instructions: 'x' } } },
    });
    // The input is not changed.
    expect(plain.data.order.pickupDetails.pickupCode).toBe('0427');
  });

  it('ids and dates come out as JSON writes them', () => {
    const id = new Types.ObjectId();
    const at = new Date('2026-11-04T10:00:00.000Z');

    expect(toDriverView({ id, at, n: 3, s: 'x', b: false, none: null })).toEqual({
      id: id.toHexString(),
      at: at.toISOString(),
      n: 3,
      s: 'x',
      b: false,
      none: null,
    });
  });

  it.each([null, undefined, 0, 'text', true])('passes %p through', value => {
    expect(toDriverView(value)).toBe(value);
  });

  it('strips an object with no prototype too', () => {
    const bare = Object.assign(Object.create(null) as object, {
      pickupDetails: { pickupCode: '0427', instructions: 'x' },
    });

    expect(JSON.stringify(toDriverView(bare))).toBe('{"pickupDetails":{"instructions":"x"}}');
  });

  it('hands back an object that is not plain, untouched', () => {
    const map = new Map([['pickupCode', '0427']]);

    expect(toDriverView(map)).toBe(map);
  });

  it("drops the store's commission decision and what the order settled, at any depth", () => {
    const order = {
      commission: { dueBefore: 5.7, dueAfter: 1.9, collectingBefore: 5.7, collectingAfter: 0 },
      pricing: { subtotal: 10, commissionSettled: 5.7, merchantAmount: 4.3 },
      driverInstruction: { payMerchant: 4.3 },
      payMerchantEstimate: 4.3,
    };

    expect(toDriverView({ orders: [order], total: 1 })).toEqual({
      orders: [
        {
          pricing: { subtotal: 10, merchantAmount: 4.3 },
          driverInstruction: { payMerchant: 4.3 },
          payMerchantEstimate: 4.3,
        },
      ],
      total: 1,
    });
    // The input is not changed.
    expect(order.pricing.commissionSettled).toBe(5.7);
  });

  it('drops a stored decision from a Mongoose order', () => {
    const doc = orderDoc();
    doc.set('commission', {
      model: 'V2',
      kind: 'SETTLEMENT',
      accrued: 1.9,
      settled: 5.7,
      merchantAmount: 4.3,
      dueBefore: 5.7,
      dueAfter: 1.9,
      collectingBefore: 5.7,
      collectingAfter: 0,
      appliedAt: new Date(),
    });
    expect(JSON.stringify(doc)).toContain('dueBefore'); // not vacuous

    expect(JSON.stringify(toDriverView(doc))).not.toContain('dueBefore');
  });

  it('leaves a pickupDetails that is not an object alone', () => {
    expect(toDriverView({ pickupDetails: 'n/a' })).toEqual({ pickupDetails: 'n/a' });
  });
});

describe('DriverOrderViewInterceptor', () => {
  it('strips what the route handler returned', async () => {
    const interceptor = new DriverOrderViewInterceptor();

    const body = await lastValueFrom(
      interceptor.intercept({} as never, { handle: () => of(orderDoc()) }),
    );

    expect(JSON.stringify(body)).not.toContain('0427');
    expect(JSON.stringify(body)).not.toContain('QR-SECRET');
  });
});
