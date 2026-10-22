/**
 * The nightly archive used to copy closed accounts whole into archive_data and
 * remove them from users 30 days after closing. A user row is never removed
 * now (orders, payments and reviews point at it); closed accounts are
 * anonymised in place by UsersService.anonymizeClosedAccounts. Real
 * ArchiveService on a real replica set.
 *
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import { UserStatus } from '@foodwaste/shared';
import mongoose, { Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { UserDonationSchema } from '../../donations/schemas/user-donation.schema';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { OrderSchema } from '../../orders/schemas/order.schema';
import { ReviewSchema } from '../../reviews/schemas/review.schema';
import { ArchiveService } from '../archive.service';
import { ArchiveDataSchema } from '../schemas/archive-data.schema';

const MONGO_URI = requireMongoTestUri();
const DAY_MS = 24 * 60 * 60 * 1000;

describe('Nightly archive and user rows - against a real MongoDB replica set', () => {
  let connection: Connection;
  let archive: ArchiveService;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `archive_users_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    archive = new ArchiveService(
      connection.model('ArchiveData', ArchiveDataSchema) as never,
      connection.model('Order', OrderSchema) as never,
      connection.model('Review', ReviewSchema) as never,
      connection.model('Offer', OfferSchema) as never,
      connection.model('Establishment', EstablishmentSchema) as never,
      connection.model('UserDonation', UserDonationSchema) as never,
    );
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  it('neither removes nor copies an account closed long ago', async () => {
    const id = new Types.ObjectId();
    await connection.collection('users').insertOne({
      _id: id,
      email: 'closed@test.local',
      role: 'consumer',
      status: UserStatus.DELETED,
      deletedAt: new Date(Date.now() - 90 * DAY_MS),
    });

    await archive.archiveAllExpired();

    expect(await connection.collection('users').findOne({ _id: id })).not.toBeNull();
    expect(await connection.collection('archive_data').countDocuments({ originalId: id })).toBe(0);
  });

  it('still archives a soft-deleted order past the window (unchanged behaviour)', async () => {
    const id = new Types.ObjectId();
    await connection.collection('orders').insertOne({
      _id: id,
      isDeleted: true,
      deletedAt: new Date(Date.now() - 90 * DAY_MS),
    });

    await archive.archiveAllExpired();

    expect(await connection.collection('orders').findOne({ _id: id })).toBeNull();
    expect(
      await connection
        .collection('archive_data')
        .countDocuments({ originalId: id, sourceCollection: 'orders' }),
    ).toBe(1);
  });
});
