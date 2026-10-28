/**
 * `POST /admin/drivers`, over real HTTP against a real MongoDB replica set.
 *
 * Two production failures on 2026-10-27, both answered 500 "unexpected error":
 *
 * - An email that already had an account reached the unique `email_1` index as
 *   E11000. The admin was not told the email was taken.
 * - Every other email failed too. `lastKnownLocation` was declared as an inline
 *   object whose own key is `type`, which Mongoose read as a nested path, so a
 *   new profile was saved with `{ type: { type: 'Point', coordinates: [] } }`.
 *   The 2dsphere index refuses that ("Can't extract geo keys"), the transaction
 *   rolled back, and no driver could be created at all.
 *
 * The indexes are built from the schemas, as the release step builds them in
 * production, because the second failure only exists when the index does.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import type { CanActivate, INestApplication } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model } from 'mongoose';

import { UserRole, UserStatus } from '@foodwaste/shared';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { DriversService } from '../../drivers/drivers.service';
import {
  DriverProfile,
  DriverProfileSchema,
  type DriverProfileDocument,
} from '../../drivers/schemas/driver-profile.schema';
import { Order, OrderSchema } from '../../orders/schemas/order.schema';
import { User, UserSchema, type UserDocument } from '../../users/schemas/user.schema';
import { AdminDriversController } from '../controllers/admin-drivers.controller';
import { AdminOnlyGuard } from '../guards/admin-only.guard';
import { DriverManagementService } from '../services/driver-management.service';

const MONGO_URI = requireMongoTestUri();

type Json = Record<string, unknown>;

const allow: CanActivate = { canActivate: () => true };

const driver = (overrides: Json = {}): Json => ({
  firstName: 'Mehdi',
  lastName: 'Trabelsi',
  email: 'mehdi.driver@example.tn',
  phoneNumber: '+21622123456',
  idCardNumber: '12806319',
  address: 'Sousse',
  ...overrides,
});

describe('POST /admin/drivers (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let userModel: Model<UserDocument>;
  let profileModel: Model<DriverProfileDocument>;
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `admin_create_driver_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    userModel = connection.model(User.name, UserSchema) as unknown as Model<UserDocument>;
    profileModel = connection.model(
      DriverProfile.name,
      DriverProfileSchema,
    ) as unknown as Model<DriverProfileDocument>;
    const orderModel = connection.model(Order.name, OrderSchema);
    // As the release step does in production: the 2dsphere index on
    // lastKnownLocation and the partial unique index on email both exist.
    await userModel.createIndexes();
    await profileModel.createIndexes();

    const moduleRef = await Test.createTestingModule({
      controllers: [AdminDriversController],
      providers: [
        DriverManagementService,
        { provide: getModelToken(User.name), useValue: userModel },
        { provide: getModelToken(Order.name), useValue: orderModel },
        { provide: getModelToken(DriverProfile.name), useValue: profileModel },
        { provide: getConnectionToken(), useValue: connection },
        // Read paths only; creation never touches it.
        { provide: DriversService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(allow)
      .overrideGuard(AdminOnlyGuard)
      .useValue(allow)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  }, 60_000);

  beforeEach(async () => {
    await userModel.collection.deleteMany({});
    await profileModel.collection.deleteMany({});
  });

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  const post = async (body: Json, locale = 'en'): Promise<{ status: number; body: Json }> => {
    const res = await fetch(`${base}/admin/drivers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'accept-language': locale },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Json };
  };

  const existingUser = async (email: string, extra: Json = {}): Promise<void> => {
    await userModel.collection.insertOne({
      email,
      firstName: 'Salem',
      lastName: 'Consumer',
      role: UserRole.CONSUMER,
      status: UserStatus.ACTIVE,
      ...extra,
    });
  };

  describe('a new email', () => {
    it('creates the driver user and its profile in one go', async () => {
      const res = await post(driver());

      expect(res.status).toBe(201);
      const user = await userModel.collection.findOne({ email: 'mehdi.driver@example.tn' });
      expect(user).toEqual(
        expect.objectContaining({ role: UserRole.DRIVER, requiresPasswordChange: true }),
      );
      const profile = await profileModel.collection.findOne({ userId: user?._id });
      expect(profile).toEqual(
        expect.objectContaining({ idCardNumber: '12806319', address: 'Sousse', isOnline: false }),
      );
    });

    it('stores no position until the driver app reports one', async () => {
      await post(driver());

      const profile = await profileModel.collection.findOne({});
      // Absent, not an empty point: the sparse 2dsphere index skips it.
      expect(profile).not.toHaveProperty('lastKnownLocation');
    });

    it('returns a one-time password and never the hash', async () => {
      const res = await post(driver());

      const data = res.body['data'] as Json;
      expect(data['temporaryPassword']).toMatch(/^Drv-[0-9a-f]{6}-[0-9a-f]{6}$/);
      expect(JSON.stringify(res.body)).not.toContain('$argon2');
    });

    it('stores the email in lower case, trimmed', async () => {
      const res = await post(driver({ email: '  Mehdi.Driver@Example.TN ' }));

      expect(res.status).toBe(201);
      expect(await userModel.collection.countDocuments({ email: 'mehdi.driver@example.tn' })).toBe(
        1,
      );
    });
  });

  describe('a position written later', () => {
    it('is a valid GeoJSON point that a $near search finds', async () => {
      await post(driver());
      const profile = await profileModel.findOne({}).exec();
      expect(profile).not.toBeNull();

      // Through Mongoose, so the schema's casting is what is under test.
      await profileModel
        .updateOne(
          { _id: profile?._id },
          { $set: { lastKnownLocation: { type: 'Point', coordinates: [10.6346, 35.8256] } } },
        )
        .exec();

      const near = await profileModel
        .find({
          lastKnownLocation: {
            $near: {
              $geometry: { type: 'Point', coordinates: [10.64, 35.83] },
              $maxDistance: 2000,
            },
          },
        })
        .lean()
        .exec();
      expect(near).toHaveLength(1);
      expect(near[0]?.lastKnownLocation).toEqual({
        type: 'Point',
        coordinates: [10.6346, 35.8256],
      });
    });
  });

  describe('an email that already has an account', () => {
    it('answers 409 EMAIL_ALREADY_REGISTERED instead of a server error', async () => {
      await existingUser('salem@example.tn');

      const res = await post(driver({ email: 'salem@example.tn' }));

      expect(res.status).toBe(409);
      expect(res.body['code']).toBe('EMAIL_ALREADY_REGISTERED');
      expect(res.body['message']).toBe('An account with this email already exists.');
    });

    it('matches regardless of case and surrounding spaces', async () => {
      await existingUser('salem@example.tn');

      const res = await post(driver({ email: ' Salem@Example.TN' }));

      expect(res.status).toBe(409);
      expect(res.body['code']).toBe('EMAIL_ALREADY_REGISTERED');
    });

    it('answers in the admin page language', async () => {
      await existingUser('salem@example.tn');

      const fr = await post(driver({ email: 'salem@example.tn' }), 'fr');
      const ar = await post(driver({ email: 'salem@example.tn' }), 'ar');

      expect(fr.body['message']).not.toBe('An account with this email already exists.');
      expect(ar.body['message']).toMatch(/[؀-ۿ]/);
    });

    it('creates nothing: the existing account is untouched and no profile appears', async () => {
      await existingUser('salem@example.tn');

      await post(driver({ email: 'salem@example.tn' }));

      const users = await userModel.collection.find({}).toArray();
      expect(users).toHaveLength(1);
      expect(users[0]?.['role']).toBe(UserRole.CONSUMER);
      expect(await profileModel.collection.countDocuments({})).toBe(0);
    });
  });

  describe('two admins submitting the same new email at once', () => {
    it('creates one driver and tells the other the email is taken', async () => {
      // Forced overlap, so this is not left to timing: the first request holds
      // its transaction open (before writing the profile) until the second has
      // tried to insert the same email. That insert meets the open transaction
      // as a write conflict, which only a retrying transaction survives; the
      // retry then meets the committed row as E11000.
      const insertUser = userModel.create.bind(userModel);
      const insertProfile = profileModel.create.bind(profileModel);
      let userInserts = 0;
      let secondInsertTried!: () => void;
      const collided = new Promise<void>(resolve => {
        secondInsertTried = resolve;
      });
      const userSpy = jest.spyOn(userModel, 'create').mockImplementation((async (
        ...args: Parameters<typeof insertUser>
      ) => {
        userInserts += 1;
        try {
          const created = await insertUser(...args);
          return created;
        } finally {
          if (userInserts >= 2) {
            secondInsertTried();
          }
        }
      }) as never);
      let held = false;
      const profileSpy = jest.spyOn(profileModel, 'create').mockImplementation((async (
        ...args: Parameters<typeof insertProfile>
      ) => {
        if (!held) {
          held = true;
          await collided;
        }
        const created = await insertProfile(...args);
        return created;
      }) as never);

      const [a, b] = await Promise.all([post(driver()), post(driver())]);

      userSpy.mockRestore();
      profileSpy.mockRestore();
      expect([a.status, b.status].sort()).toEqual([201, 409]);
      const loser = a.status === 409 ? a : b;
      expect(loser.body['code']).toBe('EMAIL_ALREADY_REGISTERED');
      // First insert, the colliding one, and at least one retry.
      expect(userInserts).toBeGreaterThanOrEqual(3);
      expect(await userModel.collection.countDocuments({})).toBe(1);
      expect(await profileModel.collection.countDocuments({})).toBe(1);
    });
  });

  describe('a profile that cannot be written', () => {
    it('leaves no driver user behind', async () => {
      // The geo-index failure above was this path in production: the user
      // insert succeeded inside the transaction, the profile insert did not.
      const spy = jest
        .spyOn(profileModel, 'create')
        .mockRejectedValueOnce(new Error('profile write failed'));

      const res = await post(driver());

      spy.mockRestore();
      expect(res.status).toBe(500);
      expect(await userModel.collection.countDocuments({})).toBe(0);
    });
  });
});
