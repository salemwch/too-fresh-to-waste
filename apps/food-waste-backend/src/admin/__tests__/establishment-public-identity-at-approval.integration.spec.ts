/**
 * A store approved from now on gets its public page address and, on or before
 * 2026-12-31 (Tunis), its Founding Partner date, at the approval itself: by
 * the approval route and by an admin status change from PENDING to ACTIVE.
 * Real MongoDB replica set; the stores approved before this change are
 * migration 20261123-02's.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/admin/__tests__/establishment-public-identity-at-approval
 */
import { Logger } from '@nestjs/common';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { defaultBagListingStub } from '../../../test/helpers/default-bag-listing-stub';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { storePageRevalidationStub } from '../../../test/helpers/store-page-revalidation-stub';
import {
  Establishment,
  EstablishmentSchema,
  EstablishmentStatus,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import * as publicIdentity from '../../establishments/utils/public-identity.util';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { OrderSchema } from '../../orders/schemas/order.schema';
import type {
  ApproveEstablishmentDto,
  UpdateEstablishmentStatusDto,
} from '../dto/establishment-management.dto';
import { EstablishmentManagementService } from '../services/establishment-management.service';

const ADMIN_ID = new Types.ObjectId().toHexString();
const ADMIN_EMAIL = 'ops@toofreshtowaste.com';

describe('Public identity at approval (real MongoDB replica set)', () => {
  let connection: Connection;
  let establishmentModel: Model<EstablishmentDocument>;
  let admin: EstablishmentManagementService;

  beforeAll(async () => {
    connection = mongoose.createConnection(requireMongoTestUri(), {
      dbName: `public_identity_approval_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    establishmentModel = connection.model(
      Establishment.name,
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    // The unique address index decides two approvals of the same name.
    await establishmentModel.createIndexes();

    // Built from its prototype, as the other admin specs build it.
    admin = Object.create(
      EstablishmentManagementService.prototype,
    ) as EstablishmentManagementService;
    Object.assign(admin, {
      establishmentModel,
      orderModel: connection.model('Order', OrderSchema),
      offerModel: connection.model('Offer', OfferSchema),
      auditService: { logEstablishmentAction: jest.fn().mockResolvedValue(undefined) },
      eventBus: { emit: jest.fn().mockResolvedValue(undefined) },
      configService: { get: jest.fn() },
      regexSecurityUtil: {},
      notificationService: { sendNotification: jest.fn().mockResolvedValue({ success: true }) },
      cacheService: { del: jest.fn().mockResolvedValue(undefined) },
      logger: new Logger('PublicIdentityAtApprovalSpec'),
      storePages: storePageRevalidationStub(),
      defaultBag: defaultBagListingStub(),
      storeStop: {
        settleSafely: jest
          .fn()
          .mockResolvedValue({ offersWithdrawn: 0, cancelled: [], failed: [] }),
      },
    });
  }, 60_000);

  beforeEach(async () => {
    await establishmentModel.collection.deleteMany({});
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  /** Only Date moves: the driver's timers must keep running. */
  const clockAt = (iso: string): void => {
    jest.useFakeTimers({
      now: new Date(iso),
      doNotFake: [
        'nextTick',
        'setImmediate',
        'clearImmediate',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'queueMicrotask',
        'hrtime',
        'performance',
      ],
    });
  };

  const pending = async (fields: Record<string, unknown> = {}): Promise<string> => {
    const _id = new Types.ObjectId();
    await establishmentModel.collection.insertOne({
      _id,
      name: 'Chez Ali',
      description: 'Bakery',
      ownerId: new Types.ObjectId(),
      type: 'bakery',
      status: EstablishmentStatus.PENDING,
      isActive: true,
      isVerified: false,
      isDeleted: false,
      email: 'shop@test.tn',
      phoneNumber: '+21620000000',
      address: {
        street: '1 rue',
        city: 'Tunis',
        postalCode: '1000',
        country: 'TN',
        coordinates: { type: 'Point', coordinates: [10.18, 36.8] },
      },
      createdAt: new Date('2026-11-01T09:00:00+01:00'),
      ...fields,
    });
    return _id.toHexString();
  };
  const read = async (id: string) => {
    const doc = await establishmentModel.collection.findOne({ _id: new Types.ObjectId(id) });
    return doc;
  };

  const approve = async (id: string, approved = true): Promise<void> => {
    await admin.approveEstablishment(
      id,
      { approved, reason: 'checked' } as ApproveEstablishmentDto,
      ADMIN_ID,
      ADMIN_EMAIL,
      '127.0.0.1',
      'jest',
    );
  };
  const setStatus = async (id: string, status: EstablishmentStatus): Promise<void> => {
    await admin.updateEstablishmentStatus(
      id,
      { status, reason: 'checked' } as UpdateEstablishmentStatusDto,
      ADMIN_ID,
      ADMIN_EMAIL,
      '127.0.0.1',
      'jest',
    );
  };

  it('an approval before the cutoff gives the address and Founding Partner at the approval instant', async () => {
    clockAt('2026-12-31T23:30:00+01:00');
    const id = await pending();

    await approve(id);

    const doc = await read(id);
    expect(doc?.['publicSlug']).toBe('chez-ali-tunis');
    expect(doc?.['foundingPartnerAt']).toEqual(new Date('2026-12-31T23:30:00+01:00'));
    expect(doc?.['foundingPartnerAt']).toEqual(doc?.['verifiedAt']);
  });

  it('an approval on 1 January in Tunis gives the address but not Founding Partner', async () => {
    clockAt('2026-12-31T23:00:00Z');
    const id = await pending();

    await approve(id);

    const doc = await read(id);
    expect(doc?.['publicSlug']).toBe('chez-ali-tunis');
    expect(doc).not.toHaveProperty('foundingPartnerAt');
  });

  it('a rejection gives neither', async () => {
    const id = await pending();

    await approve(id, false);

    const doc = await read(id);
    expect(doc).not.toHaveProperty('publicSlug');
    expect(doc).not.toHaveProperty('foundingPartnerAt');
  });

  it('an admin status change from PENDING to ACTIVE gives both', async () => {
    clockAt('2026-11-23T10:00:00+01:00');
    const id = await pending();

    await setStatus(id, EstablishmentStatus.ACTIVE);

    const doc = await read(id);
    expect(doc?.['publicSlug']).toBe('chez-ali-tunis');
    expect(doc?.['foundingPartnerAt']).toEqual(new Date('2026-11-23T10:00:00+01:00'));
  });

  it('a suspension gives neither', async () => {
    const id = await pending({ status: EstablishmentStatus.ACTIVE });

    await setStatus(id, EstablishmentStatus.SUSPENDED);

    const doc = await read(id);
    expect(doc).not.toHaveProperty('publicSlug');
    expect(doc).not.toHaveProperty('foundingPartnerAt');
  });

  it('a reactivation keeps the address and the date the store already has, even after a rename', async () => {
    const since = new Date('2026-10-01T00:00:00+01:00');
    const id = await pending({
      status: EstablishmentStatus.SUSPENDED,
      name: 'New Name',
      publicSlug: 'chez-ali-tunis',
      foundingPartnerAt: since,
    });

    await setStatus(id, EstablishmentStatus.ACTIVE);

    const doc = await read(id);
    expect(doc?.['publicSlug']).toBe('chez-ali-tunis');
    expect(doc?.['foundingPartnerAt']).toEqual(since);
  });

  it('two stores of the same name in one city get two addresses', async () => {
    const first = await pending();
    const second = await pending();

    await approve(first);
    await approve(second);

    expect((await read(first))?.['publicSlug']).toBe('chez-ali-tunis');
    expect((await read(second))?.['publicSlug']).toBe('chez-ali-tunis-2');
  });

  it('a claim that fails leaves the approval saved, and says so', async () => {
    const id = await pending();
    jest
      .spyOn(publicIdentity, 'claimPublicIdentity')
      .mockRejectedValueOnce(new Error('primary stepped down'));
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await approve(id);

    const doc = await read(id);
    expect(doc?.['status']).toBe(EstablishmentStatus.ACTIVE);
    expect(doc).not.toHaveProperty('publicSlug');
    expect(logged).toHaveBeenCalledWith(
      `Public page address not claimed for establishment ${id}`,
      expect.any(Error),
    );
  });

  it('a store every candidate address is taken for is approved, and says it has no address', async () => {
    const id = await pending();
    const shortId = id.slice(-6);
    for (const slug of [
      'chez-ali-tunis',
      ...Array.from({ length: 8 }, (_, n) => `chez-ali-tunis-${n + 2}`),
      `chez-ali-tunis-${shortId}`,
    ]) {
      await pending({ status: EstablishmentStatus.ACTIVE, publicSlug: slug });
    }
    const warned = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    await approve(id);

    const doc = await read(id);
    expect(doc?.['status']).toBe(EstablishmentStatus.ACTIVE);
    expect(doc).not.toHaveProperty('publicSlug');
    expect(warned).toHaveBeenCalledWith(
      `Establishment ${id} approved without a public page address: every candidate is taken`,
    );
  });
});
