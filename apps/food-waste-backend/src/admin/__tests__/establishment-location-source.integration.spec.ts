/**
 * The admin review reads say where an establishment's location came from
 * (`locationSource`): `manual` for a business entered by hand, which has no
 * Google place id and whose duplicates only the review can catch. Against a
 * real MongoDB replica set: the three reads are aggregations, which return the
 * stored document without schema defaults, so an establishment stored before
 * the field existed must still read as `google_places`.
 *
 * Requires the local stack:
 *   docker compose up -d mongodb mongo-init
 *   pnpm --filter @foodwaste/backend test:db:local <this file>
 */

import { Logger } from '@nestjs/common';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import {
  Establishment,
  EstablishmentSchema,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { OrderSchema } from '../../orders/schemas/order.schema';
import { User, UserSchema } from '../../users/schemas/user.schema';
import { EstablishmentManagementService } from '../services/establishment-management.service';

const MONGO_URI = requireMongoTestUri();

describe('Admin establishment review: locationSource (real MongoDB)', () => {
  let connection: Connection;
  let establishmentModel: Model<EstablishmentDocument>;
  let admin: EstablishmentManagementService;
  const owner = new Types.ObjectId();

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `establishment_location_source_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    establishmentModel = connection.model(
      Establishment.name,
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    connection.model(User.name, UserSchema);
    await connection.collection('users').insertOne({
      _id: owner,
      role: 'merchant',
      firstName: 'Amel',
      lastName: 'Owner',
      email: 'amel@example.com',
    });

    // Built from its prototype, as the other admin specs build it: only the
    // models the three reads use are real.
    admin = Object.create(
      EstablishmentManagementService.prototype,
    ) as EstablishmentManagementService;
    Object.assign(admin, {
      establishmentModel,
      orderModel: connection.model('Order', OrderSchema),
      offerModel: connection.model('Offer', OfferSchema),
      regexSecurityUtil: {},
      logger: new Logger('EstablishmentLocationSourceSpec'),
    });
  }, 60_000);

  beforeEach(async () => {
    await establishmentModel.collection.deleteMany({});
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  /** A pending establishment stored as given; `locationSource` absent unless passed. */
  async function pendingShop(name: string, extra: Record<string, unknown> = {}): Promise<string> {
    const _id = new Types.ObjectId();
    await establishmentModel.collection.insertOne({
      _id,
      ownerId: owner,
      name,
      type: 'bakery',
      status: 'pending',
      isActive: false,
      isVerified: false,
      isDeleted: false,
      email: `${name.toLowerCase().replace(/\s+/g, '-')}@example.tn`,
      address: {
        street: '1 Rue du Lac',
        city: 'Tunis',
        country: 'TN',
        coordinates: { type: 'Point', coordinates: [10.23, 36.84] },
      },
      createdAt: new Date(),
      updatedAt: new Date(),
      ...extra,
    } as never);
    return _id.toHexString();
  }

  const sourcesByName = (rows: Array<{ name: string; locationSource: string }>) =>
    Object.fromEntries(rows.map(row => [row.name, row.locationSource]));

  it('pending approvals: manual, google_places, and absent read as google_places', async () => {
    await pendingShop('Hand Made', { locationSource: 'manual' });
    await pendingShop('From Places', { locationSource: 'google_places', googlePlaceId: 'ChIJ1' });
    await pendingShop('Before The Field', { googlePlaceId: 'ChIJ2' });

    const rows = await admin.getPendingApprovals(50);

    expect(sourcesByName(rows)).toEqual({
      'Hand Made': 'manual',
      'From Places': 'google_places',
      'Before The Field': 'google_places',
    });
  });

  it('search: each row carries its locationSource', async () => {
    await pendingShop('Hand Made', { locationSource: 'manual' });
    await pendingShop('Before The Field', { googlePlaceId: 'ChIJ2' });

    const page = await admin.searchEstablishments({});

    expect(sourcesByName(page.establishments)).toEqual({
      'Hand Made': 'manual',
      'Before The Field': 'google_places',
    });
  });

  it('by id: a manual establishment reads manual; one stored before the field reads google_places', async () => {
    const manual = await pendingShop('Hand Made', { locationSource: 'manual' });
    const legacy = await pendingShop('Before The Field', { googlePlaceId: 'ChIJ2' });

    expect((await admin.getEstablishmentById(manual)).locationSource).toBe('manual');
    expect((await admin.getEstablishmentById(legacy)).locationSource).toBe('google_places');
  });
});
