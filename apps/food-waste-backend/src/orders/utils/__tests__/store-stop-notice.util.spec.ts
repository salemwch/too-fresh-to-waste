import { Types } from 'mongoose';

import { storeStopNoticeOf } from '../store-stop-notice.util';

const CANCELLED_AT = new Date('2026-12-01T00:05:00Z');

const order = (fields: Record<string, unknown> = {}) => ({
  _id: new Types.ObjectId(),
  orderNumber: 'ORD-12345678',
  customerId: new Types.ObjectId(),
  merchantId: new Types.ObjectId(),
  cancelledAt: CANCELLED_AT,
  ...fields,
});

describe('storeStopNoticeOf', () => {
  it('names the order, its customer and its merchant', () => {
    const source = order();

    expect(storeStopNoticeOf(source)).toEqual({
      orderId: source._id.toHexString(),
      orderNumber: 'ORD-12345678',
      customerId: source.customerId.toHexString(),
      merchantId: source.merchantId.toHexString(),
      refunded: false,
    });
  });

  it.each([
    ['refund_pending', true],
    ['refunded', true],
    ['paid', false],
    ['held', false],
    ['pending', false],
    ['failed', false],
    [undefined, false],
    [null, false],
  ])('payment %s: refunded %s', (paymentStatus, refunded) => {
    expect(storeStopNoticeOf(order({ paymentStatus })).refunded).toBe(refunded);
  });

  it('the driver is the one unassigned at the cancellation instant, not an earlier one', () => {
    const earlier = new Types.ObjectId();
    const released = new Types.ObjectId();

    const notice = storeStopNoticeOf(
      order({
        driverUnassignments: [
          { driverId: earlier, at: new Date(CANCELLED_AT.getTime() - 60_000) },
          { driverId: released, at: new Date(CANCELLED_AT.getTime()) },
        ],
      }),
    );

    expect(notice.driverId).toBe(released.toHexString());
  });

  it.each([
    ['no unassignment', { driverUnassignments: [] }],
    ['no trail at all', { driverUnassignments: undefined }],
    [
      'only an earlier release',
      { driverUnassignments: [{ driverId: new Types.ObjectId(), at: new Date(0) }] },
    ],
    [
      'no cancellation instant',
      {
        cancelledAt: undefined,
        driverUnassignments: [{ driverId: new Types.ObjectId(), at: undefined }],
      },
    ],
  ])('no driver to tell: %s', (_label, fields) => {
    expect(storeStopNoticeOf(order(fields))).not.toHaveProperty('driverId');
  });
});
