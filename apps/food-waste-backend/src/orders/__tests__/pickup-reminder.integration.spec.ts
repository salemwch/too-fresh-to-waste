/**
 * The 2-hour pickup reminder, against a real MongoDB.
 *
 * Two paths can send it: the delayed queue job (which Redis can lose) and the
 * sweep. Both go through PickupReminderService.sendIfDue, whose atomic claim
 * on `pickupReminderSentAt` lets exactly one send. These cases pin who is
 * reminded (pickup orders still to be collected, between the 2-hour mark and
 * the end of the pickup window) and that nobody is reminded twice.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { ORDER_GRACE_PERIOD_MS } from '@foodwaste/shared';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import type { NotificationService } from '../../notifications/services/notification.service';
import { OrderSchema, OrderStatus, type OrderDocument } from '../schemas/order.schema';
import {
  PICKUP_REMINDER_LATE_LIMIT_MS,
  PICKUP_REMINDER_LEAD_MS,
  PickupReminderService,
  REMINDER_ELIGIBLE_STATUSES,
} from '../services/pickup-reminder.service';

const MONGO_URI = requireMongoTestUri();
const MINUTE = 60_000;
const NOW = new Date('2026-10-14T12:00:00.000Z');

/** expiresAt for a pickup window that ends `offset` ms from NOW. */
const windowEndingIn = (offset: number) => new Date(NOW.getTime() + offset + ORDER_GRACE_PERIOD_MS);

describe('PickupReminderService (real MongoDB)', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let service: PickupReminderService;
  const sendNotification = jest.fn();
  let establishmentId: Types.ObjectId;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `pickup_reminder_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    const establishmentModel = connection.model('Establishment', EstablishmentSchema);
    establishmentId = new Types.ObjectId();
    await establishmentModel.collection.insertOne({
      _id: establishmentId,
      name: 'Boulangerie Lac',
    });
    service = new PickupReminderService(orderModel, {
      sendNotification,
    } as unknown as NotificationService);
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    sendNotification.mockReset();
    sendNotification.mockResolvedValue({ success: true });
    await orderModel.collection.deleteMany({});
  });

  async function order(fields: Record<string, unknown> = {}): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    await orderModel.collection.insertOne({
      _id,
      orderNumber: `ORD-${_id.toHexString()}`,
      customerId: new Types.ObjectId(),
      establishmentId,
      items: [{ offerTitle: 'Surprise bag' }],
      deliveryMode: 'pickup',
      status: OrderStatus.CONFIRMED,
      // Due: the 2-hour mark passed 10 minutes ago.
      expiresAt: windowEndingIn(PICKUP_REMINDER_LEAD_MS - 10 * MINUTE),
      createdAt: new Date(NOW.getTime() - 24 * 60 * MINUTE),
      ...fields,
    });
    return _id;
  }

  const sentAt = async (id: Types.ObjectId) =>
    (await orderModel.collection.findOne({ _id: id }))?.['pickupReminderSentAt'];

  it('sends a due reminder once, with the order and establishment, and records it', async () => {
    const id = await order();

    expect(await service.sendDueReminders(NOW)).toBe(1);

    expect(sendNotification).toHaveBeenCalledTimes(1);
    const request = sendNotification.mock.calls[0][0];
    expect(request.payload.body).toContain('Surprise bag');
    expect(request.payload.body).toContain('Boulangerie Lac');
    expect(request.payload.data).toEqual({ trigger: 'pickup_reminder_2h', orderId: id.toString() });
    expect(await sentAt(id)).toEqual(NOW);

    expect(await service.sendDueReminders(NOW)).toBe(0);
    expect(sendNotification).toHaveBeenCalledTimes(1);
  });

  it.each(REMINDER_ELIGIBLE_STATUSES)('reminds a pickup order in status %s', async status => {
    await order({ status });

    expect(await service.sendDueReminders(NOW)).toBe(1);
  });

  it.each([
    OrderStatus.PENDING_PAYMENT,
    OrderStatus.PICKED_UP,
    OrderStatus.COMPLETED,
    OrderStatus.CANCELLED,
    OrderStatus.EXPIRED,
    OrderStatus.REFUNDED,
  ])('never reminds an order in status %s', async status => {
    await order({ status });

    expect(await service.sendDueReminders(NOW)).toBe(0);
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it('never reminds a delivery order', async () => {
    await order({ deliveryMode: 'delivery' });

    expect(await service.sendDueReminders(NOW)).toBe(0);
  });

  it.each([
    ['before the 2-hour mark', PICKUP_REMINDER_LEAD_MS + MINUTE],
    [
      'more than the late limit after the 2-hour mark ("in 2 hours" would be false)',
      PICKUP_REMINDER_LEAD_MS - PICKUP_REMINDER_LATE_LIMIT_MS - MINUTE,
    ],
    ['once the pickup window has ended', -MINUTE],
  ])('does not remind %s', async (_label, offset) => {
    await order({ expiresAt: windowEndingIn(offset) });

    expect(await service.sendDueReminders(NOW)).toBe(0);
  });

  it('does not remind an order created after its 2-hour mark (it never was)', async () => {
    const expiresAt = windowEndingIn(PICKUP_REMINDER_LEAD_MS - 10 * MINUTE);
    await order({ expiresAt, createdAt: new Date(NOW.getTime() - 5 * MINUTE) });

    expect(await service.sendDueReminders(NOW)).toBe(0);
  });

  it('reminds exactly at the 2-hour mark', async () => {
    await order({ expiresAt: windowEndingIn(PICKUP_REMINDER_LEAD_MS) });

    expect(await service.sendDueReminders(NOW)).toBe(1);
  });

  it('skips an order whose reminder was already sent', async () => {
    await order({ pickupReminderSentAt: new Date(NOW.getTime() - MINUTE) });

    expect(await service.sendDueReminders(NOW)).toBe(0);
  });

  it('sends once when the queue job and the sweep reach the order together', async () => {
    const id = await order();

    const [byJob, bySweep] = await Promise.all([
      service.sendIfDue(id.toString(), NOW),
      service.sendDueReminders(NOW),
    ]);

    expect(Number(byJob) + bySweep).toBe(1);
    expect(sendNotification).toHaveBeenCalledTimes(1);
  });

  it('keeps the claim when delivery fails, so a customer is never retried every sweep', async () => {
    sendNotification.mockResolvedValue({ success: false, error: 'No device token' });
    const id = await order();

    expect(await service.sendIfDue(id.toString(), NOW)).toBe(true);
    expect(await sentAt(id)).toEqual(NOW);
    expect(await service.sendDueReminders(NOW)).toBe(0);
    expect(sendNotification).toHaveBeenCalledTimes(1);
  });

  it('ignores a malformed order id', async () => {
    expect(await service.sendIfDue('not-an-id', NOW)).toBe(false);
    expect(sendNotification).not.toHaveBeenCalled();
  });
});
