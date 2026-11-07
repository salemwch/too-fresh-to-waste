/**
 * A person's data export gives a delivered order its completion time exactly
 * as it gives a picked-up one, against a real MongoDB. It read `pickedUpAt`
 * only, so every delivered order was exported as never completed; a delivery
 * completes at `deliveredAt` (`.claude/work/order-handover-code.md`,
 * finding 7). An order that has not reached the customer has no completion
 * time.
 *
 *   pnpm --filter @foodwaste/backend test:db:local <this file>
 */
import mongoose, { Connection, Types } from 'mongoose';

import {
  FULFILMENT_KINDS,
  fulfilmentOrder,
  isFulfilledKind,
} from '../../../test/helpers/fulfilment-order-fixtures';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { PrivacyComplianceService } from '../services/privacy-compliance.service';

const MONGO_URI = requireMongoTestUri();
const ORDERED_AT = new Date('2026-10-10T09:00:00Z');
/** `fulfilmentOrder` completes an order one hour after it was placed. */
const COMPLETED_AT = new Date('2026-10-10T10:00:00Z');

interface PrivateExport {
  getUserOrders: (userId: string) => Promise<Array<{ completedAt?: Date; orderDate?: Date }>>;
}

describe('Privacy export: a delivered order is completed like a picked-up one (real MongoDB)', () => {
  let connection: Connection;
  let service: PrivateExport;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `privacy_export_delivered_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();

    const privacy = Object.create(PrivacyComplianceService.prototype) as PrivacyComplianceService;
    Object.assign(privacy, { connection, logger: { error: jest.fn() } });
    service = privacy as unknown as PrivateExport;
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  it.each(FULFILMENT_KINDS)('a %s order', async kind => {
    const customerId = new Types.ObjectId();
    await connection.collection('orders').insertOne(
      fulfilmentOrder({
        kind,
        merchantId: new Types.ObjectId(),
        establishmentId: new Types.ObjectId(),
        customerId,
        quantity: 1,
        createdAt: ORDERED_AT,
      }),
    );

    const [exported] = await service.getUserOrders.call(service, customerId.toString());

    expect(exported?.orderDate).toEqual(ORDERED_AT);
    if (isFulfilledKind(kind)) {
      expect(exported?.completedAt).toEqual(COMPLETED_AT);
    } else {
      expect(exported).not.toHaveProperty('completedAt');
    }
  });
});
