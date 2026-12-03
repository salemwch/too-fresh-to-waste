/**
 * Scheduled establishment reactivation, against a real MongoDB.
 *
 * "Suspended until <date>" never ended on its own: the delayed job went to a
 * Bull queue that was never registered, so the code logged "MANUAL
 * REACTIVATION REQUIRED" and stored nothing. The schedule is now stored on the
 * establishment and a sweep carries it out. These cases drive the real admin
 * method that suspends, then the sweep.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { ConfigService } from '@nestjs/config';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { defaultBagListingStub } from '../../../test/helpers/default-bag-listing-stub';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { storePageRevalidationStub } from '../../../test/helpers/store-page-revalidation-stub';
import type { CacheService } from '../../common/services/cache.service';
import type { EventBusService } from '../../common/services/event-bus/event-bus.service';
import type { RegexSecurityUtil } from '../../common/utils/regex-security.util';
import {
  EstablishmentSchema,
  EstablishmentStatus,
  EstablishmentType,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { OfferSchema, type OfferDocument } from '../../offers/schemas/offer.schema';
import { OrderSchema, type OrderDocument } from '../../orders/schemas/order.schema';
import type { NotificationService } from '../../notifications/services/notification.service';
import type { UpdateEstablishmentStatusDto } from '../dto/establishment-management.dto';
import type { AdminAuditService } from '../services/admin-audit.service';
import { EstablishmentManagementService } from '../services/establishment-management.service';

const MONGO_URI = requireMongoTestUri();
const DAY = 24 * 60 * 60 * 1000;
const ADMIN_ID = new Types.ObjectId().toString();
const ADMIN_EMAIL = 'ops@toofreshtowaste.com';

describe('scheduled establishment reactivation (real MongoDB)', () => {
  let connection: Connection;
  let establishmentModel: Model<EstablishmentDocument>;
  let service: EstablishmentManagementService;
  const logEstablishmentAction = jest.fn();
  const emit = jest.fn();
  const sendNotification = jest.fn();

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `establishment_reactivation_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    establishmentModel = connection.model(
      'Establishment',
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    service = new EstablishmentManagementService(
      establishmentModel,
      connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>,
      connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>,
      { logEstablishmentAction } as unknown as AdminAuditService,
      { emit } as unknown as EventBusService,
      { get: jest.fn() } as unknown as ConfigService,
      {} as RegexSecurityUtil,
      { del: jest.fn().mockResolvedValue(undefined) } as unknown as CacheService,
      // The stop itself is store-stop.integration.spec.ts; here only the schedule.
      {
        settleSafely: jest
          .fn()
          .mockResolvedValue({ offersWithdrawn: 0, cancelled: [], failed: [] }),
      } as never,
      storePageRevalidationStub(),
      defaultBagListingStub(),
      { sendNotification } as unknown as NotificationService,
    );
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    logEstablishmentAction.mockReset();
    emit.mockReset();
    sendNotification.mockReset();
    sendNotification.mockResolvedValue({ success: true });
    await establishmentModel.deleteMany({});
  });

  async function establishment(): Promise<string> {
    const doc = await establishmentModel.create({
      name: 'Boulangerie Lac',
      description: 'Bread and pastries',
      ownerId: new Types.ObjectId(),
      type: EstablishmentType.BAKERY,
      status: EstablishmentStatus.ACTIVE,
      isActive: true,
      address: {
        street: '1 Rue du Lac',
        city: 'Tunis',
        postalCode: '1053',
        country: 'TN',
        coordinates: { type: 'Point', coordinates: [10.23, 36.84] },
      },
      phoneNumber: '+21622123456',
      email: 'lac@example.tn',
    });
    return doc._id.toString();
  }

  const setStatus = async (
    id: string,
    status: EstablishmentStatus,
    reactivationDate?: Date | string,
  ): Promise<void> => {
    await service.updateEstablishmentStatus(
      id,
      {
        status,
        reason: 'Hygiene inspection',
        sendNotification: false,
        ...(reactivationDate ? { reactivationDate } : {}),
      } as UpdateEstablishmentStatusDto,
      ADMIN_ID,
      ADMIN_EMAIL,
      '127.0.0.1',
      'jest',
    );
  };

  const read = async (id: string) => {
    const doc = await establishmentModel.findById(id).lean().exec();
    return doc;
  };

  it('stores the schedule, with who set it, when an admin suspends until a date', async () => {
    const id = await establishment();
    const until = new Date(Date.now() + 3 * DAY);

    await setStatus(id, EstablishmentStatus.SUSPENDED, until);

    const schedule = (await read(id))?.metadata?.scheduledReactivation;
    expect(schedule).toEqual(
      expect.objectContaining({
        scheduledFor: until,
        status: 'pending',
        scheduledByAdminId: ADMIN_ID,
        scheduledByAdminEmail: ADMIN_EMAIL,
      }),
    );
  });

  it('reactivates once the date has passed, audited under the scheduling admin', async () => {
    const id = await establishment();
    const until = new Date(Date.now() + 3 * DAY);
    await setStatus(id, EstablishmentStatus.SUSPENDED, until);
    logEstablishmentAction.mockReset();
    emit.mockReset();

    expect(await service.reactivateDueEstablishments(new Date(until.getTime() - 1))).toBe(0);
    expect(await service.reactivateDueEstablishments(new Date(until.getTime() + 1))).toBe(1);

    const doc = await read(id);
    expect(doc?.status).toBe(EstablishmentStatus.ACTIVE);
    expect(doc?.isActive).toBe(true);
    expect(doc?.metadata?.scheduledReactivation?.status).toBe('completed');
    expect(logEstablishmentAction).toHaveBeenCalledWith(
      expect.objectContaining({ adminId: ADMIN_ID, adminEmail: ADMIN_EMAIL, establishmentId: id }),
    );
    expect(emit).toHaveBeenCalledWith(
      'admin.establishment.status_changed',
      expect.objectContaining({ newStatus: EstablishmentStatus.ACTIVE }),
    );
  });

  it('acts once, however many runs overlap', async () => {
    const id = await establishment();
    const until = new Date(Date.now() + DAY);
    await setStatus(id, EstablishmentStatus.SUSPENDED, until);
    const later = new Date(until.getTime() + 1);

    const runs = await Promise.all([
      service.reactivateDueEstablishments(later),
      service.reactivateDueEstablishments(later),
      service.reactivateDueEstablishments(later),
    ]);

    expect(runs.reduce((a, b) => a + b, 0)).toBe(1);
  });

  it.each([
    ['reactivates by hand', EstablishmentStatus.ACTIVE],
    ['rejects', EstablishmentStatus.REJECTED],
  ])('cancels the schedule when an admin %s first', async (_label, status) => {
    const id = await establishment();
    const until = new Date(Date.now() + DAY);
    await setStatus(id, EstablishmentStatus.SUSPENDED, until);

    await setStatus(id, status);
    expect((await read(id))?.metadata?.scheduledReactivation?.status).toBe('cancelled');

    expect(await service.reactivateDueEstablishments(new Date(until.getTime() + 1))).toBe(0);
    expect((await read(id))?.status).toBe(status);
  });

  it('never fires an old, cancelled schedule after a later suspension without a date', async () => {
    const id = await establishment();
    const until = new Date(Date.now() + DAY);
    await setStatus(id, EstablishmentStatus.SUSPENDED, until);
    await setStatus(id, EstablishmentStatus.ACTIVE); // cancels it
    await setStatus(id, EstablishmentStatus.SUSPENDED); // indefinitely this time

    expect(await service.reactivateDueEstablishments(new Date(until.getTime() + 1))).toBe(0);
    expect((await read(id))?.status).toBe(EstablishmentStatus.SUSPENDED);
  });

  it.each([
    ['in the past', new Date(Date.now() - DAY).toISOString(), 'REACTIVATION_DATE_IN_PAST'],
    ['not a date', 'next tuesday', 'INVALID_DATE'],
  ])(
    'rejects a reactivation date that is %s with a 400, before suspending anything',
    async (_label, date, code) => {
      const id = await establishment();

      await expect(setStatus(id, EstablishmentStatus.SUSPENDED, date)).rejects.toMatchObject({
        status: 400,
        response: expect.objectContaining({ code }),
      });

      const doc = await read(id);
      expect(doc?.status).toBe(EstablishmentStatus.ACTIVE);
      expect(doc?.metadata?.scheduledReactivation?.scheduledFor).toBeUndefined();
    },
  );

  it('accepts the date as the ISO string JSON delivers', async () => {
    const id = await establishment();
    const until = new Date(Date.now() + DAY);

    await setStatus(id, EstablishmentStatus.SUSPENDED, until.toISOString());

    expect((await read(id))?.metadata?.scheduledReactivation?.scheduledFor).toEqual(until);
  });

  it('cancels the schedule when an already suspended establishment is re-suspended without a date', async () => {
    const id = await establishment();
    const until = new Date(Date.now() + DAY);
    await setStatus(id, EstablishmentStatus.SUSPENDED, until);

    await setStatus(id, EstablishmentStatus.SUSPENDED); // now indefinitely

    expect((await read(id))?.metadata?.scheduledReactivation?.status).toBe('cancelled');
    expect(await service.reactivateDueEstablishments(new Date(until.getTime() + 1))).toBe(0);
  });

  it('cancels the schedule when the status changes through any other save (model hook)', async () => {
    const id = await establishment();
    const until = new Date(Date.now() + DAY);
    await setStatus(id, EstablishmentStatus.SUSPENDED, until);

    // As trial extension or mark-as-paid do: load, change status, save.
    const doc = await establishmentModel.findById(id);
    if (!doc) {
      throw new Error('fixture missing');
    }
    doc.status = EstablishmentStatus.ACTIVE;
    await doc.save();
    await establishmentModel.updateOne(
      { _id: id },
      { $set: { status: EstablishmentStatus.SUSPENDED } },
    );

    expect((await read(id))?.metadata?.scheduledReactivation?.status).toBe('cancelled');
    expect(await service.reactivateDueEstablishments(new Date(until.getTime() + 1))).toBe(0);
  });

  it('keeps an establishment whose subscription lapsed during the suspension inactive', async () => {
    const id = await establishment();
    const until = new Date(Date.now() + DAY);
    await setStatus(id, EstablishmentStatus.SUSPENDED, until);
    await establishmentModel.updateOne({ _id: id }, { $set: { subscriptionStatus: 'suspended' } });

    expect(await service.reactivateDueEstablishments(new Date(until.getTime() + 1))).toBe(1);

    const doc = await read(id);
    expect(doc?.status).toBe(EstablishmentStatus.ACTIVE);
    expect(doc?.isActive).toBe(false);
  });

  it('emits the reactivated event other modules listen to', async () => {
    const id = await establishment();
    const until = new Date(Date.now() + DAY);
    await setStatus(id, EstablishmentStatus.SUSPENDED, until);
    emit.mockReset();

    await service.reactivateDueEstablishments(new Date(until.getTime() + 1));

    // The offers module re-shows the establishment's offers on this event.
    // The owner email goes through the same sender as the admin path, which
    // does not send today (see Known limits in .claude/work/durable-deadlines.md).
    expect(emit).toHaveBeenCalledWith('admin.establishment.reactivated', expect.anything());
  });

  it('still emits the events and reactivates the rest when an audit write fails', async () => {
    const first = await establishment();
    const second = await establishment();
    const until = new Date(Date.now() + DAY);
    await setStatus(first, EstablishmentStatus.SUSPENDED, until);
    await setStatus(second, EstablishmentStatus.SUSPENDED, until);
    logEstablishmentAction.mockRejectedValue(new Error('audit store down'));
    emit.mockReset();

    expect(await service.reactivateDueEstablishments(new Date(until.getTime() + 1))).toBe(2);
    expect(
      emit.mock.calls.filter(([name]) => name === 'admin.establishment.reactivated'),
    ).toHaveLength(2);
  });

  it('leaves a suspension with no date suspended', async () => {
    const id = await establishment();
    await setStatus(id, EstablishmentStatus.SUSPENDED);

    expect(await service.reactivateDueEstablishments(new Date(Date.now() + 365 * DAY))).toBe(0);
    expect((await read(id))?.status).toBe(EstablishmentStatus.SUSPENDED);
  });
});
