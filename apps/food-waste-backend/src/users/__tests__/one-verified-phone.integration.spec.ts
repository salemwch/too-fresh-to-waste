/**
 * One account per verified phone number (owner, 2026-11-07), over HTTP on a
 * real replica set. Unverified numbers may repeat, so typing someone else's
 * number cannot block them; changing a number clears "verified" until the new
 * one is confirmed by SMS; a closed account frees its number. The database
 * holds the rule (`one_verified_phone`) and the code says so before it gets
 * there.
 *
 * No SMS provider exists yet (owner, 2026-11-07): nobody can become verified
 * and the index is dormant, so what matters today is that a number is valid and
 * stored as E.164, and that nothing refuses a repeat. Every case here runs with
 * SMS off, except asking for a code, which only SMS can answer.
 *
 * Real: UsersController, UsersService, PhoneNumberService, the validation
 * pipe, the exception filter, the response envelope and the schema's indexes.
 * Stand-ins: the sign-in (a fixed caller), the SMS sender and file storage.
 *
 *   LOCAL_DB_ENV_FILE=<root .env> pnpm --filter @foodwaste/backend test:db:local src/users/__tests__/one-verified-phone
 */
import { UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import { type Connection, Types, type Model } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { PasswordHistoryService } from '../../auth/services/password-history.service';
import { PasswordPolicyService } from '../../auth/services/password-policy.service';
import { EN } from '../../common/errors/catalog/en';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { PhoneNumberService } from '../../common/services/phone-number.service';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { RegexSecurityUtil } from '../../common/utils/regex-security.util';
import { SmsNotificationService } from '../../notifications/services/sms-notification.service';
import { User, UserSchema, type UserDocument } from '../schemas/user.schema';
import { UsersController } from '../user.controller';
import { UsersService } from '../user.service';
import { anonymizedAccountUpdate } from '../utils/account-anonymization.util';

const MONGO_URI = requireMongoTestUri();
type Json = Record<string, unknown>;

const NUMBER = '+21620123456';
const SAME_NUMBER_OTHER_FORMAT = '20 123 456';
const OTHER_NUMBER = '+21622345678';
const CODE = '482913';
const PASSWORD = 'Kq7@vW2!mZp9$Lx';
const AUTH_PROVIDERS = ['local', 'google', 'facebook', 'apple'] as const;
const ALREADY_REGISTERED = { status: 409, code: 'PHONE_ALREADY_REGISTERED' };

describe('One account per verified phone number (HTTP, real MongoDB)', () => {
  let app: INestApplication;
  let base: string;
  let connection: Connection;
  let userModel: Model<UserDocument>;
  let caller: Types.ObjectId;
  let hashedCode: string;
  const sendCode = jest.fn();
  let smsOn = false;
  let seq = 0;

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx
        .switchToHttp()
        .getRequest<{ user?: unknown; headers: Record<string, string | undefined> }>();
      req.user = {
        // Two accounts at once name themselves; everything else is `caller`.
        userId: req.headers['x-test-caller'] ?? caller.toHexString(),
        email: 'caller@test.tn',
        role: UserRole.ADMIN,
      };
      return true;
    },
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(MONGO_URI, { dbName: `one_verified_phone_${Date.now()}` }),
        MongooseModule.forFeature([{ name: User.name, schema: UserSchema }]),
      ],
      controllers: [UsersController],
      providers: [
        UsersService,
        PhoneNumberService,
        RegexSecurityUtil,
        {
          provide: PasswordPolicyService,
          useValue: {
            validatePassword: () => ({ isValid: true, score: 4, feedback: [] }),
            validatePasswordStrength: () => undefined,
          },
        },
        { provide: PasswordHistoryService, useValue: {} },
        {
          provide: SmsNotificationService,
          useValue: { isSmsEnabled: () => smsOn, sendVerificationCode: sendCode },
        },
        { provide: EventBusService, useValue: { emit: jest.fn().mockResolvedValue(undefined) } },
        { provide: SupabaseStorageService, useValue: {} },
        // POST /users is guarded by SignupOpenGuard; no FEATURE_* set = sign-ups open.
        { provide: ConfigService, useValue: new ConfigService({}) },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(signedIn)
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    connection = moduleRef.get<Connection>(getConnectionToken());
    userModel = connection.model<UserDocument>(User.name);
    // The partial unique index decides the race below, as it does in production.
    await userModel.init();
    hashedCode = await argon2.hash(CODE);
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await app.close();
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    sendCode.mockReset();
    sendCode.mockResolvedValue({ success: true });
    smsOn = false;
    await userModel.collection.deleteMany({});
  });

  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const json = (await res.json()) as Json;
    return { status: res.status, code: json['code'], json };
  };

  /** An account as the database holds it; the caller unless it is to be someone else. */
  const account = async (fields: Json = {}): Promise<Types.ObjectId> => {
    const _id = new Types.ObjectId();
    seq += 1;
    await userModel.collection.insertOne({
      _id,
      email: `phone-${seq}@example.test`,
      firstName: 'One',
      role: 'consumer',
      status: 'active',
      authProvider: 'local',
      isEmailVerified: true,
      isPhoneVerified: false,
      deletedAt: null,
      ...fields,
    } as never);
    return _id;
  };
  const asCaller = async (fields: Json = {}): Promise<void> => {
    caller = await account(fields);
  };
  const verifiedHolder = async (fields: Json = {}): Promise<Types.ObjectId> => {
    const id = await account({ phoneNumber: NUMBER, isPhoneVerified: true, ...fields });
    return id;
  };
  const closed = { deletedAt: new Date(Date.now() - 86_400_000), status: 'deleted' };
  const pendingCode = () => ({
    phoneNumber: NUMBER,
    phoneVerificationCode: hashedCode,
    phoneVerificationExpires: new Date(Date.now() + 600_000),
    phoneVerificationAttempts: 2,
  });

  const stored = async (id: Types.ObjectId = caller): Promise<Json> => {
    const doc = await userModel.collection.findOne({ _id: id });
    if (!doc) {
      throw new Error('account gone');
    }
    return doc as Json;
  };
  const verifiedCount = async (number = NUMBER): Promise<number> => {
    const n = await userModel.collection.countDocuments({
      phoneNumber: number,
      isPhoneVerified: true,
      deletedAt: null,
    });
    return n;
  };

  const profile = async (body: Json) => {
    const reply = await call('PATCH', '/users/profile', body);
    return reply;
  };
  const requestCode = async (phoneNumber = NUMBER) => {
    const reply = await call('POST', '/users/phone/verify-request', { phoneNumber });
    return reply;
  };
  const verify = async (phoneNumber = NUMBER, code = CODE) => {
    const reply = await call('POST', '/users/phone/verify', { phoneNumber, code });
    return reply;
  };

  describe('changing the number (PATCH /users/profile)', () => {
    it('another number: unverified, and the pending code is gone', async () => {
      await asCaller({ ...pendingCode(), isPhoneVerified: true });

      const reply = await profile({ phone: OTHER_NUMBER });

      expect(reply.status).toBe(200);
      const doc = await stored();
      expect(doc['phoneNumber']).toBe(OTHER_NUMBER);
      expect(doc['isPhoneVerified']).toBe(false);
      expect(doc).not.toHaveProperty('phoneVerificationCode');
      expect(doc).not.toHaveProperty('phoneVerificationExpires');
      expect(doc).not.toHaveProperty('phoneVerificationAttempts');
    });

    it('the same number in another format: still verified, stored as E.164', async () => {
      await asCaller({ phoneNumber: NUMBER, isPhoneVerified: true });

      const reply = await profile({ phone: SAME_NUMBER_OTHER_FORMAT });

      expect(reply.status).toBe(200);
      expect(await stored()).toMatchObject({ phoneNumber: NUMBER, isPhoneVerified: true });
    });

    it('a number stored before normalisation, sent as E.164, is the same number', async () => {
      await asCaller({ phoneNumber: SAME_NUMBER_OTHER_FORMAT, isPhoneVerified: true });

      expect((await profile({ phone: NUMBER })).status).toBe(200);

      expect(await stored()).toMatchObject({ phoneNumber: NUMBER, isPhoneVerified: true });
    });

    it('a new number is stored as E.164, not as typed', async () => {
      await asCaller();

      await profile({ phone: '22 345 678' });

      expect((await stored())['phoneNumber']).toBe(OTHER_NUMBER);
    });

    it('a number that is not one is refused, and nothing moves', async () => {
      await asCaller({ phoneNumber: NUMBER, isPhoneVerified: true });

      const reply = await profile({ phone: 'not-a-number', firstName: 'Changed' });

      expect({ status: reply.status, code: reply.code }).toEqual({
        status: 400,
        code: 'INVALID_PHONE',
      });
      expect(await stored()).toMatchObject({
        phoneNumber: NUMBER,
        isPhoneVerified: true,
        firstName: 'One',
      });
    });

    it('null clears the number and its verification', async () => {
      await asCaller({ ...pendingCode(), isPhoneVerified: true });

      const reply = await profile({ phone: null });

      expect(reply.status).toBe(200);
      const doc = await stored();
      expect(doc).not.toHaveProperty('phoneNumber');
      expect(doc['isPhoneVerified']).toBe(false);
      expect(doc).not.toHaveProperty('phoneVerificationCode');
    });

    it('an empty phone is no change: the DTO reads it as absent', async () => {
      await asCaller({ phoneNumber: NUMBER, isPhoneVerified: true });

      expect((await profile({ phone: '   ' })).status).toBe(200);

      expect(await stored()).toMatchObject({ phoneNumber: NUMBER, isPhoneVerified: true });
    });

    it('a profile write that does not name the number leaves it verified', async () => {
      await asCaller({ phoneNumber: NUMBER, isPhoneVerified: true });

      expect((await profile({ firstName: 'Changed' })).status).toBe(200);

      expect(await stored()).toMatchObject({
        phoneNumber: NUMBER,
        isPhoneVerified: true,
        firstName: 'Changed',
      });
    });

    it('a number another live account verified is refused, as at sign-up', async () => {
      await verifiedHolder();
      await asCaller({ phoneNumber: OTHER_NUMBER, isPhoneVerified: true });

      const reply = await profile({ phone: NUMBER });

      expect({ status: reply.status, code: reply.code }).toEqual(ALREADY_REGISTERED);
      expect(await stored()).toMatchObject({ phoneNumber: OTHER_NUMBER, isPhoneVerified: true });
    });

    it('correcting a kept number onto one another account verified: 409, never a 500', async () => {
      await verifiedHolder();
      await asCaller({ phoneNumber: SAME_NUMBER_OTHER_FORMAT, isPhoneVerified: true });

      const reply = await profile({ phone: NUMBER });

      expect({ status: reply.status, code: reply.code }).toEqual(ALREADY_REGISTERED);
      expect(await stored()).toMatchObject({
        phoneNumber: SAME_NUMBER_OTHER_FORMAT,
        isPhoneVerified: true,
      });
    });

    it('a number another account only typed may repeat', async () => {
      await account({ phoneNumber: NUMBER });
      await asCaller();

      expect((await profile({ phone: NUMBER })).status).toBe(200);

      expect(await stored()).toMatchObject({ phoneNumber: NUMBER, isPhoneVerified: false });
    });

    it('the admin route (PATCH /users/:id) follows the same rule', async () => {
      const someone = await account({ ...pendingCode(), isPhoneVerified: true });
      caller = await account({ role: 'admin' });

      const reply = await call('PATCH', `/users/${someone.toHexString()}`, {
        phoneNumber: OTHER_NUMBER,
      });

      expect(reply.status).toBe(200);
      const doc = await stored(someone);
      expect(doc).toMatchObject({ phoneNumber: OTHER_NUMBER, isPhoneVerified: false });
      expect(doc).not.toHaveProperty('phoneVerificationCode');
    });

    it('an account that is gone answers 404', async () => {
      caller = new Types.ObjectId();

      expect((await profile({ phone: NUMBER })).status).toBe(404);
    });
  });

  describe('today: no SMS provider, nobody verified', () => {
    it('the number the checkout sheet sends is saved as it is', async () => {
      await asCaller();

      expect((await profile({ phone: '+21620123456' })).status).toBe(200);

      expect(await stored()).toMatchObject({ phoneNumber: NUMBER, isPhoneVerified: false });
    });

    it('a number of the right length that is no number: 400 with the catalog message', async () => {
      await asCaller({ phoneNumber: NUMBER });

      const reply = await profile({ phone: '+21612345678' });

      expect({ status: reply.status, code: reply.code, message: reply.json['message'] }).toEqual({
        status: 400,
        code: 'INVALID_PHONE',
        message: EN.INVALID_PHONE,
      });
      expect((await stored())['phoneNumber']).toBe(NUMBER);
    });

    it('two accounts may save the same number', async () => {
      await asCaller();
      expect((await profile({ phone: NUMBER })).status).toBe(200);
      await asCaller();
      expect((await profile({ phone: NUMBER })).status).toBe(200);

      expect(await userModel.collection.countDocuments({ phoneNumber: NUMBER })).toBe(2);
    });

    it.each(['   ', ''])(
      'a blank phone (%j) is no change and never a stored number',
      async blank => {
        await asCaller({ phoneNumber: NUMBER });

        expect((await profile({ phone: blank })).status).toBe(200);

        expect((await stored())['phoneNumber']).toBe(NUMBER);
      },
    );

    it.each(['   ', ''])('a blank phone (%j) on an account with none stores none', async blank => {
      await asCaller();

      expect((await profile({ phone: blank })).status).toBe(200);

      expect(await stored()).not.toHaveProperty('phoneNumber');
    });

    it.each(['   ', ''])(
      'a blank phoneNumber (%j), the field the edit screen sends, is refused, never stored',
      async blank => {
        await asCaller({ phoneNumber: NUMBER });

        expect((await profile({ phoneNumber: blank })).status).toBe(400);

        expect((await stored())['phoneNumber']).toBe(NUMBER);
      },
    );

    it('asking for a code answers 503, and nothing is written', async () => {
      await asCaller({ phoneNumber: OTHER_NUMBER });

      const reply = await requestCode();

      expect({ status: reply.status, code: reply.code }).toEqual({
        status: 503,
        code: 'PHONE_VERIFICATION_UNAVAILABLE',
      });
      expect((await stored())['phoneNumber']).toBe(OTHER_NUMBER);
    });
  });

  describe('asking for a code (POST /users/phone/verify-request)', () => {
    beforeEach(() => {
      smsOn = true;
    });

    it('a verified live holder blocks it: no SMS, nothing written', async () => {
      await verifiedHolder();
      await asCaller({ phoneNumber: OTHER_NUMBER });

      const reply = await requestCode();

      expect({ status: reply.status, code: reply.code }).toEqual(ALREADY_REGISTERED);
      expect(sendCode).not.toHaveBeenCalled();
      const doc = await stored();
      expect(doc['phoneNumber']).toBe(OTHER_NUMBER);
      expect(doc).not.toHaveProperty('phoneVerificationCode');
    });

    it('a holder appearing after the number was typed blocks it too', async () => {
      await asCaller({ phoneNumber: NUMBER });
      await verifiedHolder();

      const reply = await requestCode();

      expect({ status: reply.status, code: reply.code }).toEqual(ALREADY_REGISTERED);
      expect(sendCode).not.toHaveBeenCalled();
    });

    it('an unverified holder does not block it', async () => {
      await account({ phoneNumber: NUMBER });
      await asCaller();

      const reply = await requestCode();

      expect(reply.status).toBe(200);
      expect(sendCode).toHaveBeenCalledTimes(1);
      expect(await stored()).toMatchObject({ phoneNumber: NUMBER, isPhoneVerified: false });
    });

    it('a closed holder does not block it', async () => {
      await verifiedHolder(closed);
      await asCaller();

      expect((await requestCode()).status).toBe(200);
    });

    it('a code for a new number clears the old verification', async () => {
      await asCaller({ phoneNumber: OTHER_NUMBER, isPhoneVerified: true });

      expect((await requestCode()).status).toBe(200);

      expect(await stored()).toMatchObject({ phoneNumber: NUMBER, isPhoneVerified: false });
    });

    it('the verified number in another format: nothing to verify, nothing sent', async () => {
      await asCaller({ phoneNumber: NUMBER, isPhoneVerified: true });

      const reply = await requestCode('+216 20 123 456');

      expect(reply.json['success']).toBe(false);
      expect(sendCode).not.toHaveBeenCalled();
      expect((await stored())['isPhoneVerified']).toBe(true);
    });
  });

  describe('confirming the code (POST /users/phone/verify)', () => {
    it('confirms a number nobody holds', async () => {
      await asCaller(pendingCode());

      expect((await verify()).status).toBe(200);

      const doc = await stored();
      expect(doc['isPhoneVerified']).toBe(true);
      expect(doc).not.toHaveProperty('phoneVerificationCode');
    });

    it('two accounts at once: one wins, the other is told and stays unverified', async () => {
      const first = await account(pendingCode());
      const second = await account(pendingCode());

      const replies = await Promise.all(
        [first, second].map(async id => {
          const res = await fetch(`${base}/users/phone/verify`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-test-caller': id.toHexString() },
            body: JSON.stringify({ phoneNumber: NUMBER, code: CODE }),
          });
          const json = (await res.json()) as Json;
          return { status: res.status, code: json['code'] };
        }),
      );

      expect(replies.map(r => r.status).sort()).toEqual([200, 409]);
      expect(replies.find(r => r.status === 409)?.code).toBe('PHONE_ALREADY_REGISTERED');
      expect(await verifiedCount()).toBe(1);
    });

    it('someone else verified since the code went out: refused, unverified', async () => {
      await asCaller(pendingCode());
      await verifiedHolder();

      const reply = await verify();

      expect({ status: reply.status, code: reply.code }).toEqual(ALREADY_REGISTERED);
      expect((await stored())['isPhoneVerified']).toBe(false);
    });

    it('the index decides when the read is overtaken: 409, never a 500', async () => {
      await asCaller(pendingCode());
      await verifiedHolder();
      // The holder verified just after this request looked.
      jest.spyOn(userModel, 'exists').mockResolvedValueOnce(null);

      const reply = await verify();

      expect({ status: reply.status, code: reply.code }).toEqual(ALREADY_REGISTERED);
      expect((await stored())['isPhoneVerified']).toBe(false);
    });

    it('a double tap: the account is not refused by its own number', async () => {
      await asCaller(pendingCode());
      // The first request verified this account while the second checked the code.
      const exists = userModel.exists.bind(userModel);
      jest.spyOn(userModel, 'exists').mockImplementationOnce((async (filter: never) => {
        await userModel.collection.updateOne({ _id: caller }, { $set: { isPhoneVerified: true } });
        const holder = await exists(filter);
        return holder;
      }) as never);

      expect((await verify()).status).toBe(200);

      expect(await verifiedCount()).toBe(1);
    });

    it('the number changed while the code was checked: the write does not land', async () => {
      await asCaller(pendingCode());
      // The profile write lands between the holder read and the verified write.
      jest.spyOn(userModel, 'exists').mockImplementationOnce((async () => {
        await userModel.collection.updateOne(
          { _id: caller },
          { $set: { phoneNumber: OTHER_NUMBER } },
        );
        return null;
      }) as never);

      const reply = await verify();

      expect({ status: reply.status, code: reply.code }).toEqual({
        status: 400,
        code: 'PHONE_MISMATCH',
      });
      expect(await stored()).toMatchObject({ phoneNumber: OTHER_NUMBER, isPhoneVerified: false });
    });

    it('a closed holder frees the number', async () => {
      await verifiedHolder(closed);
      await asCaller(pendingCode());

      expect((await verify()).status).toBe(200);

      expect((await stored())['isPhoneVerified']).toBe(true);
    });

    it('an anonymised holder keeps no number and frees it', async () => {
      const holder = await verifiedHolder();
      await userModel.collection.updateOne(
        { _id: holder },
        anonymizedAccountUpdate(new Date()) as never,
      );
      const gone = await stored(holder);
      expect(gone).not.toHaveProperty('phoneNumber');
      expect(gone['isPhoneVerified']).toBe(false);
      await asCaller(pendingCode());

      expect((await verify()).status).toBe(200);
    });

    it('a wrong code changes nothing about the number', async () => {
      await asCaller(pendingCode());

      const reply = await verify(NUMBER, '000000');

      expect(reply.status).toBe(400);
      expect((await stored())['isPhoneVerified']).toBe(false);
    });
  });

  describe('signing up (POST /users)', () => {
    const signUp = async (phoneNumber: string) => {
      seq += 1;
      const reply = await call('POST', '/users', {
        email: `signup-${seq}@example.test`,
        password: PASSWORD,
        firstName: 'New',
        phoneNumber,
      });
      return reply;
    };

    it('an unverified holder does not block it', async () => {
      await account({ phoneNumber: NUMBER });

      expect((await signUp(NUMBER)).status).toBe(201);
    });

    it('two sign-ups may type the same number', async () => {
      expect((await signUp(NUMBER)).status).toBe(201);
      expect((await signUp(NUMBER)).status).toBe(201);
    });

    it.each(['   ', ''])('a blank number (%j) is never stored', async blank => {
      const reply = await signUp(blank);

      expect(reply.status).toBe(400);
      expect(await userModel.collection.countDocuments({})).toBe(0);
    });

    it('a verified live holder blocks it', async () => {
      await verifiedHolder();

      const reply = await signUp(NUMBER);

      expect({ status: reply.status, code: reply.code }).toEqual(ALREADY_REGISTERED);
    });

    it('a closed holder does not block it', async () => {
      await verifiedHolder(closed);

      expect((await signUp(NUMBER)).status).toBe(201);
    });
  });

  describe('restoring a closed account (PATCH /users/:id/restore)', () => {
    const restore = async (id: Types.ObjectId) => {
      const reply = await call('PATCH', `/users/${id.toHexString()}/restore`, undefined);
      return reply;
    };

    beforeEach(async () => {
      caller = await account({ role: 'admin' });
    });

    it('its number taken meanwhile: restored, unverified, the number kept', async () => {
      const closedAccount = await verifiedHolder(closed);
      await verifiedHolder();

      const reply = await restore(closedAccount);

      expect(reply.status).toBe(200);
      expect(await stored(closedAccount)).toMatchObject({
        status: 'active',
        deletedAt: null,
        phoneNumber: NUMBER,
        isPhoneVerified: false,
      });
      expect(await verifiedCount()).toBe(1);
    });

    it('its number taken meanwhile: a pending code goes with the verification', async () => {
      const closedAccount = await verifiedHolder({ ...closed, ...pendingCode() });
      await verifiedHolder();

      expect((await restore(closedAccount)).status).toBe(200);

      const row = await stored(closedAccount);
      expect(row).not.toHaveProperty('phoneVerificationCode');
      expect(row).not.toHaveProperty('phoneVerificationExpires');
      expect(row).not.toHaveProperty('phoneVerificationAttempts');
    });

    it('its number still free: restored and still verified', async () => {
      const closedAccount = await verifiedHolder(closed);

      expect((await restore(closedAccount)).status).toBe(200);

      expect(await stored(closedAccount)).toMatchObject({
        status: 'active',
        isPhoneVerified: true,
      });
    });

    it('its email taken meanwhile: still refused as before', async () => {
      const closedAccount = await verifiedHolder({ ...closed, email: 'shared@example.test' });
      await account({ email: 'shared@example.test' });

      const reply = await restore(closedAccount);

      expect({ status: reply.status, code: reply.code }).toEqual({
        status: 409,
        code: 'EMAIL_ALREADY_REGISTERED',
      });
      expect((await stored(closedAccount))['deletedAt']).toBeInstanceOf(Date);
    });

    it('both taken: refused on the email, and the closed account is unchanged', async () => {
      const closedAccount = await verifiedHolder({ ...closed, email: 'shared@example.test' });
      await account({ email: 'shared@example.test' });
      await verifiedHolder();

      const reply = await restore(closedAccount);

      expect(reply.code).toBe('EMAIL_ALREADY_REGISTERED');
      expect(await stored(closedAccount)).toMatchObject({ isPhoneVerified: true });
    });
  });

  describe.each(AUTH_PROVIDERS)('an account signed in with %s', authProvider => {
    it('changing the number clears the verification', async () => {
      await asCaller({ authProvider, phoneNumber: NUMBER, isPhoneVerified: true });

      expect((await profile({ phone: OTHER_NUMBER })).status).toBe(200);

      expect((await stored())['isPhoneVerified']).toBe(false);
    });

    it('asking for a code, is blocked by a verified holder of another provider', async () => {
      smsOn = true;
      await verifiedHolder({ authProvider });
      await asCaller({ authProvider: authProvider === 'local' ? 'google' : 'local' });

      const reply = await requestCode();

      expect({ status: reply.status, code: reply.code }).toEqual(ALREADY_REGISTERED);
    });

    it('confirms a free number', async () => {
      await asCaller({ authProvider, ...pendingCode() });

      expect((await verify()).status).toBe(200);
    });
  });
});
