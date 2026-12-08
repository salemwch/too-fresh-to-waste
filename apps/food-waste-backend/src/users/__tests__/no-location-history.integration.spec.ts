/**
 * No location history is kept (owner, 2026-12-07; `.claude/work/privacy-opt-outs.md`),
 * against a real MongoDB replica set. A place the app sends, from GPS or chosen
 * by hand, replaces the one stored place (`locationPreferences.defaultLocation`)
 * and nothing more: no trail of where the account has been.
 *
 * History stored before this change is not touched (deleting it in production
 * waits for the owner): it stays readable in the data export and clearable by
 * its owner, and it is no longer taken as the account's current place.
 *
 *   docker compose up -d mongodb mongo-init
 *   pnpm --filter @foodwaste/backend test:db:local src/users/__tests__/no-location-history
 */

import { Logger } from '@nestjs/common';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import type { AuthenticatedRequest } from '../../common/decorators/get-user.decorator';
import { UserLocationService } from '../../geolocation/services/user-location.service';
import { UserSchema, UserStatus, type UserDocument } from '../schemas/user.schema';
import { UsersController } from '../user.controller';
import { UsersService } from '../user.service';

const MONGO_URI = requireMongoTestUri();

const TUNIS = { latitude: 36.8065, longitude: 10.1815 };
const SOUSSE = { latitude: 35.8256, longitude: 10.6346 };
const SFAX = { latitude: 34.7406, longitude: 10.7603 };

/** History stored before the change: an old trail, last entry in Sfax. */
const OLD_TRAIL = [
  { coordinates: TUNIS, timestamp: new Date('2026-11-01T08:00:00Z'), accuracy: 20, source: 'gps' },
  { coordinates: SFAX, timestamp: new Date('2026-11-02T08:00:00Z'), accuracy: 20, source: 'gps' },
];

describe('no location history is kept (real MongoDB)', () => {
  let connection: Connection;
  let userModel: Model<UserDocument>;
  let users: UsersService;
  let controller: UsersController;
  let locations: UserLocationService;

  const account = async (over: Record<string, unknown> = {}): Promise<string> => {
    const _id = new Types.ObjectId();
    await connection.collection('users').insertOne({
      _id,
      email: `place-${_id.toString()}@test.tn`,
      authProvider: 'local',
      firstName: 'Amira',
      role: 'consumer',
      status: UserStatus.ACTIVE,
      isEmailVerified: true,
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...over,
    });
    return _id.toString();
  };

  const requestOf = (userId: string): AuthenticatedRequest =>
    ({ user: { userId } }) as unknown as AuthenticatedRequest;

  const storedPlace = async (userId: string) => {
    const raw = await connection
      .collection('users')
      .findOne({ _id: new Types.ObjectId(userId) }, { projection: { locationPreferences: 1 } });
    return raw?.['locationPreferences'] as
      { defaultLocation?: unknown; locationHistory?: unknown[] } | undefined;
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `no_location_history_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    userModel = connection.model('User', UserSchema) as unknown as Model<UserDocument>;
    await userModel.createCollection();
    await userModel.syncIndexes();

    users = new UsersService(
      userModel,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { emit: jest.fn() } as never,
      {} as never,
    );
    controller = new UsersController(users, {} as never);
    locations = new UserLocationService(userModel, {} as never);
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('PATCH /users/location (the app, on every location fix)', () => {
    it('GPS fixes replace the one stored place and leave no trail', async () => {
      const userId = await account();

      await controller.updateLocation(requestOf(userId), { ...TUNIS, source: 'gps' });
      await controller.updateLocation(requestOf(userId), { ...SOUSSE, source: 'gps' });
      await controller.updateLocation(requestOf(userId), { ...SFAX, source: 'network' });

      const place = await storedPlace(userId);
      expect(place?.defaultLocation).toEqual(SFAX);
      expect(place?.locationHistory ?? []).toEqual([]);
    });

    it('a place chosen by hand is stored as the one place, with no trail', async () => {
      const userId = await account();

      await controller.updateLocation(requestOf(userId), {
        ...SOUSSE,
        locationName: 'Sousse',
        source: 'manual',
      });

      const place = await storedPlace(userId);
      expect(place?.defaultLocation).toEqual(SOUSSE);
      expect(place?.locationHistory ?? []).toEqual([]);
    });

    it('history stored before the change is left exactly as it was', async () => {
      const userId = await account({ locationPreferences: { locationHistory: OLD_TRAIL } });

      await controller.updateLocation(requestOf(userId), { ...SOUSSE, source: 'gps' });

      const place = await storedPlace(userId);
      expect(place?.locationHistory).toEqual(OLD_TRAIL);
      expect(place?.defaultLocation).toEqual(SOUSSE);
    });
  });

  describe('PATCH /users/me/location-preferences (cross-device sync)', () => {
    it.each(['gps', 'manual'] as const)(
      'coordinates from %s replace the stored place and leave no trail',
      async source => {
        const userId = await account();

        await controller.saveLocationPreferences(requestOf(userId), {
          coordinates: TUNIS,
          searchRadius: 10,
          source,
        });
        await controller.saveLocationPreferences(requestOf(userId), {
          coordinates: SOUSSE,
          source,
        });

        const place = await storedPlace(userId);
        expect(place?.defaultLocation).toEqual(SOUSSE);
        expect(place?.locationHistory ?? []).toEqual([]);
      },
    );

    it('reading the preferences returns the stored place, never an entry of an old trail', async () => {
      const userId = await account({
        locationPreferences: { defaultLocation: SOUSSE, locationHistory: OLD_TRAIL },
      });

      const reply = await controller.getLocationPreferences(requestOf(userId));

      expect(reply.data).toEqual({ defaultLocation: SOUSSE, searchRadius: 25 });
    });
  });

  describe('the current place (GET /user-locations/current)', () => {
    it('is the stored place, not the last entry of an old trail', async () => {
      const userId = await account({
        locationPreferences: { defaultLocation: SOUSSE, locationHistory: OLD_TRAIL },
      });

      expect(await locations.getUserCurrentLocation(userId)).toEqual(SOUSSE);
    });

    it('is null for an account with no stored place, whatever its old trail', async () => {
      const userId = await account({ locationPreferences: { locationHistory: OLD_TRAIL } });

      expect(await locations.getUserCurrentLocation(userId)).toBeNull();
    });
  });

  it('the endpoint that appended to the history is gone', () => {
    expect(
      (UserLocationService.prototype as unknown as Record<string, unknown>)[
        'recordLocationHistory'
      ],
    ).toBeUndefined();
  });

  it('an old trail can still be read and cleared by its owner', async () => {
    const userId = await account({ locationPreferences: { locationHistory: OLD_TRAIL } });

    expect(await locations.getLocationHistory(userId)).toHaveLength(OLD_TRAIL.length);
    await locations.clearLocationHistory(userId);

    expect((await storedPlace(userId))?.locationHistory).toEqual([]);
  });
});
