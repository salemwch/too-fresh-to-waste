/**
 * Closing and erasing an account, on a real replica set (owner decision
 * 2026-10-22, `.claude/work/account-closure-anonymisation.md`): a user row is
 * never removed, because orders, payments, refunds and reviews point at it.
 *
 * - closed (self delete, admin soft delete): restorable for 30 days, personal
 *   data kept meanwhile;
 * - anonymised by the daily task once 30 days have passed;
 * - erased now (privacy anonymization / complete_deletion, admin hard delete):
 *   anonymised at once, never restorable;
 * - the migration turns the old archive snapshots back into anonymised rows
 *   under their original id and finishes half-anonymised rows.
 *
 * Real code: UsersService (softDelete, eraseAccount, anonymizeClosedAccounts,
 * restore), ClosedAccountAnonymizationTask, UserManagementService (deleteUser,
 * updateUserStatus) and the 20261022-01 migration, on the real User schema and
 * its unique indexes. Stubbed at the boundary only: the event bus (the
 * listeners have their own specs), the cron lock and the admin audit store.
 *
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { UserManagementService } from '../../admin/services/user-management.service';
import { anonymizeClosedAccounts as migration } from '../../database/migrations/20261022-01-anonymize-closed-accounts';
import { UserSchema, UserStatus, type UserDocument } from '../schemas/user.schema';
import { ClosedAccountAnonymizationTask } from '../tasks/closed-account-anonymization.task';
import { UsersService } from '../user.service';
import { ACCOUNT_RESTORE_WINDOW_MS } from '../utils/account-anonymization.util';

const MONGO_URI = requireMongoTestUri();
const DAY_MS = 24 * 60 * 60 * 1000;
const AUDIT = { ipAddress: '41.226.1.2', userAgent: 'jest' };
const ADMIN = { adminId: new Types.ObjectId().toString(), adminEmail: 'admin@test.local' };

type Row = Record<string, unknown> & { _id: Types.ObjectId };

describe('Account closure and erasure - against a real MongoDB replica set', () => {
  let connection: Connection;
  let userModel: Model<UserDocument>;
  let users: UsersService;
  const emit = jest.fn();
  const logUserAction = jest.fn();

  let phoneSeq = 0;

  /**
   * A user with every kind of personal data the schema can hold. Verified, so each
   * needs its own number: the rows of earlier cases stay, and one_verified_phone
   * refuses a second live holder.
   */
  const fullUser = async (over: Record<string, unknown> = {}): Promise<Types.ObjectId> => {
    const _id = new Types.ObjectId();
    phoneSeq += 1;
    const organizationId = new Types.ObjectId();
    await connection.collection('users').insertOne({
      _id,
      email: `amel-${_id.toString()}@test.local`,
      password: '$argon2id$hash',
      authProvider: 'google',
      googleId: `g-${_id.toString()}`,
      firstName: 'Amel',
      lastName: 'Ben Salah',
      phoneNumber: `+216980${String(phoneSeq).padStart(5, '0')}`,
      role: 'consumer',
      organizationId,
      status: UserStatus.ACTIVE,
      isEmailVerified: true,
      isPhoneVerified: true,
      avatar: 'https://cdn/a.png',
      profileImage: 'https://cdn/p.png',
      address: { street: '1 rue de Marseille', city: 'Tunis', postalCode: '1000', country: 'TN' },
      emailVerificationToken: 'evt',
      passwordResetToken: 'prt',
      phoneVerificationCode: '123456',
      invitedBy: 'someone',
      permissions: ['orders:read'],
      tokenRevocationVersion: 3,
      locationPreferences: {
        searchRadius: 5000,
        savedLocations: [
          { id: 'home', name: 'Home', coordinates: { latitude: 36.8, longitude: 10.1 } },
        ],
        locationHistory: [{ coordinates: { latitude: 36.8, longitude: 10.1 }, source: 'gps' }],
      },
      loginHistory: [{ ip: '41.226.1.2', userAgent: 'Chrome' }],
      mfaSettings: { isEnabled: true, totpSecret: 'secret', backupCodes: ['a', 'b'] },
      trustedDevices: [{ fingerprint: 'fp', ipAddress: '41.226.1.2' }],
      securitySettings: { backupEmail: 'backup@test.local', recoveryPhrase: 'words' },
      auditLog: [
        {
          action: 'PHONE_CHANGED',
          timestamp: new Date(),
          ipAddress: '41.226.1.2',
          userAgent: 'Chrome',
          details: { phone: '+216****456', city: 'La Marsa', reason: 'Amel asked by phone' },
        },
      ],
      privacySettings: {
        consentRecords: [
          {
            consentType: 'marketing',
            status: 'given',
            ipAddress: '41.226.1.2',
            userAgent: 'Chrome',
          },
        ],
      },
      createdAt: new Date('2026-01-10T10:00:00Z'),
      deletedAt: null,
      ...over,
    });
    return _id;
  };

  const row = async (id: Types.ObjectId): Promise<Row | null> => {
    const found = await connection.collection('users').findOne({ _id: id });
    return found as Row | null;
  };

  /** Asserts the row is still there and identifies no one. */
  const expectAnonymised = (doc: Row | null, id: Types.ObjectId) => {
    expect(doc).not.toBeNull();
    expect(doc).toMatchObject({
      email: `deleted-${id.toString()}@deleted.invalid`,
      firstName: 'Deleted',
      lastName: 'User',
      status: UserStatus.ANONYMIZED,
      isAnonymized: true,
      isEmailVerified: false,
      isPhoneVerified: false,
      permissions: [],
    });
    expect(doc?.['anonymizedAt']).toBeInstanceOf(Date);
    expect(doc?.['deletedAt']).toBeInstanceOf(Date);
    // Written out, not read from ANONYMIZED_REMOVED_FIELDS: a field dropped from
    // that list must fail here.
    for (const field of [
      'password',
      'googleId',
      'phoneNumber',
      'avatar',
      'profileImage',
      'address',
      'emailVerificationToken',
      'passwordResetToken',
      'phoneVerificationCode',
      'invitedBy',
      'deletionReason',
      'locationPreferences',
      'loginHistory',
      'mfaSettings',
      'trustedDevices',
      'securitySettings',
    ]) {
      expect(doc).not.toHaveProperty(field);
    }
    // The actions stay as proof of what happened; IPs, devices and details go.
    const audit = doc?.['auditLog'] as Array<Record<string, unknown>>;
    expect(audit.length).toBeGreaterThan(0);
    for (const entry of audit) {
      expect(Object.keys(entry).sort()).toEqual(['action', 'timestamp']);
    }
    // Whatever field it sat in, nothing that names, locates or reaches the person.
    expect(JSON.stringify(doc)).not.toMatch(
      /amel|ben salah|41\.226|\+216|chrome|marseille|la marsa|backup@|moving abroad|g-[0-9a-f]{24}/i,
    );
    const consents = (
      doc?.['privacySettings'] as { consentRecords: Array<Record<string, unknown>> }
    ).consentRecords;
    expect(consents).toHaveLength(1);
    expect(consents[0]).toMatchObject({ consentType: 'marketing', status: 'given' });
    expect(consents[0]).not.toHaveProperty('ipAddress');
    expect(consents[0]).not.toHaveProperty('userAgent');
  };

  const deletedEvents = () =>
    emit.mock.calls.filter(([name]) => name === 'admin.user.deleted').map(([, event]) => event);

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `account_erasure_${Date.now()}`,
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
      { emit } as never,
      {} as never,
    );
  }, 60_000);

  beforeEach(() => {
    emit.mockReset();
    logUserAction.mockReset();
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  describe('closing (self delete, admin soft delete)', () => {
    it('closes now and keeps the personal data, so an admin can restore it for 30 days', async () => {
      const id = await fullUser({ phoneNumber: '+21698123456' });

      await users.softDelete(id.toString(), 'Moving abroad', AUDIT);

      const doc = await row(id);
      expect(doc).toMatchObject({
        status: UserStatus.DELETED,
        deletionReason: 'Moving abroad',
        email: `amel-${id.toString()}@test.local`,
        phoneNumber: '+21698123456',
        tokenRevocationVersion: 4,
      });
      expect(doc?.['deletedAt']).toBeInstanceOf(Date);
      expect(deletedEvents()).toEqual([
        expect.objectContaining({ userId: id.toString(), hardDelete: false }),
      ]);
    });

    it('an account already closed (a double submit): succeeds, changes nothing, no second event', async () => {
      const id = await fullUser({
        status: UserStatus.DELETED,
        deletedAt: new Date(Date.now() - 2 * DAY_MS),
        deletionReason: 'Moving abroad',
      });
      const before = await row(id);

      await expect(users.softDelete(id.toString(), 'again', AUDIT)).resolves.toBeUndefined();

      expect(await row(id)).toEqual(before);
      expect(deletedEvents()).toEqual([]);
    });

    it('an account that does not exist: 404, nothing emitted', async () => {
      await expect(
        users.softDelete(new Types.ObjectId().toString(), 'x', AUDIT),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(deletedEvents()).toEqual([]);
    });
  });

  describe('erasing now (privacy anonymization / complete_deletion, admin hard delete)', () => {
    it('an open account: closed and anonymised, the row kept, one event with hardDelete', async () => {
      const id = await fullUser();
      const before = await row(id);

      await users.eraseAccount(id.toString(), 'Forget me', AUDIT);

      const doc = await row(id);
      expectAnonymised(doc, id);
      // What links the row to the rest of the data stays.
      expect(doc).toMatchObject({
        role: 'consumer',
        organizationId: before?.['organizationId'],
        createdAt: before?.['createdAt'],
      });
      // Closed (+1) then anonymised (+1): every session dies.
      expect(doc?.['tokenRevocationVersion']).toBe(5);
      expect(deletedEvents()).toEqual([
        expect.objectContaining({ userId: id.toString(), hardDelete: true }),
      ]);
      // Published, so the daily task does not publish it again.
      expect(doc?.['erasureNotifiedAt']).toBeInstanceOf(Date);
    });

    it('an account closed during its 30 days: anonymised, its closing date kept', async () => {
      const closedAt = new Date(Date.now() - 3 * DAY_MS);
      const id = await fullUser({ status: UserStatus.DELETED, deletedAt: closedAt });

      await users.eraseAccount(id.toString(), 'Forget me now', AUDIT);

      const doc = await row(id);
      expectAnonymised(doc, id);
      expect(doc?.['deletedAt']).toEqual(closedAt);
    });

    it('erasing twice changes nothing the second time but the publication stamp', async () => {
      const id = await fullUser();
      await users.eraseAccount(id.toString(), 'Forget me', AUDIT);
      const first = await row(id);

      await users.eraseAccount(id.toString(), 'Forget me', AUDIT);

      const second = await row(id);
      expectAnonymised(second, id);
      const { erasureNotifiedAt: _firstStamp, ...firstRest } = first as Row;
      const { erasureNotifiedAt: _secondStamp, ...secondRest } = second as Row;
      // Token version, updatedAt and the audit log included: no second bump, no second entry.
      expect(secondRest).toEqual(firstRest);
    });

    it('an account that does not exist: 404, nothing emitted', async () => {
      await expect(
        users.eraseAccount(new Types.ObjectId().toString(), 'x', AUDIT),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(deletedEvents()).toEqual([]);
    });

    it('the same person can sign up again: same email and the same Google account', async () => {
      const id = await fullUser();
      const before = await row(id);
      await users.eraseAccount(id.toString(), 'Forget me', AUDIT);

      const again = await userModel.create({
        email: before?.['email'],
        authProvider: 'google',
        googleId: before?.['googleId'],
        firstName: 'Amel',
        lastName: 'Ben Salah',
        role: 'consumer',
        status: UserStatus.ACTIVE,
        isEmailVerified: true,
        isPhoneVerified: false,
      });

      expect(again._id.toString()).not.toBe(id.toString());
      expect(await row(id)).not.toBeNull();
    });
  });

  describe('the daily task: anonymises accounts closed more than 30 days ago', () => {
    it('only those, once each, with one event each', async () => {
      const now = new Date();
      const old = await fullUser({
        status: UserStatus.DELETED,
        deletedAt: new Date(now.getTime() - ACCOUNT_RESTORE_WINDOW_MS - DAY_MS),
      });
      const justInside = await fullUser({
        status: UserStatus.DELETED,
        deletedAt: new Date(now.getTime() - ACCOUNT_RESTORE_WINDOW_MS + 60_000),
      });
      const active = await fullUser();

      const { anonymized } = await users.anonymizeClosedAccounts(now);

      expect(anonymized).toBeGreaterThanOrEqual(1);
      expectAnonymised(await row(old), old);
      expect(await row(justInside)).toMatchObject({
        status: UserStatus.DELETED,
        email: `amel-${justInside.toString()}@test.local`,
      });
      expect(await row(active)).toMatchObject({ status: UserStatus.ACTIVE });
      expect(deletedEvents()).toContainEqual(
        expect.objectContaining({ userId: old.toString(), hardDelete: true }),
      );
      expect(deletedEvents().map(e => (e as { userId: string }).userId)).not.toContain(
        justInside.toString(),
      );

      emit.mockReset();
      await users.anonymizeClosedAccounts(now);
      expect(deletedEvents().map(e => (e as { userId: string }).userId)).not.toContain(
        old.toString(),
      );
    });

    it('an account restored between the read and the write is left alone', async () => {
      const now = new Date();
      const id = await fullUser({
        status: UserStatus.DELETED,
        deletedAt: new Date(now.getTime() - ACCOUNT_RESTORE_WINDOW_MS - DAY_MS),
      });
      // The read sees it closed; an admin restores it before the write.
      const find = userModel.find.bind(userModel);
      const spy = jest.spyOn(userModel, 'find').mockImplementationOnce(((...args: unknown[]) => ({
        select: (fields: string) => ({
          lean: async () => {
            const query = (find as (...a: unknown[]) => ReturnType<typeof userModel.find>)(...args);
            const found = await query.select(fields).lean();
            await connection
              .collection('users')
              .updateOne({ _id: id }, { $set: { status: UserStatus.ACTIVE, deletedAt: null } });
            return found;
          },
        }),
      })) as never);
      try {
        await users.anonymizeClosedAccounts(now);
        // The first find is the read of closed accounts (the second, the unpublished erasures).
        expect((spy.mock.calls as unknown[][])[0]?.[0]).toMatchObject({
          status: UserStatus.DELETED,
        });
      } finally {
        spy.mockRestore();
      }

      expect(await row(id)).toMatchObject({
        status: UserStatus.ACTIVE,
        email: `amel-${id.toString()}@test.local`,
      });
      // Nothing was erased, so no listener is told it was.
      expect(deletedEvents().map(e => (e as { userId: string }).userId)).not.toContain(
        id.toString(),
      );
    });

    it('one account failing does not stop the others', async () => {
      const now = new Date();
      const closedAt = new Date(now.getTime() - ACCOUNT_RESTORE_WINDOW_MS - DAY_MS);
      const first = await fullUser({ status: UserStatus.DELETED, deletedAt: closedAt });
      const second = await fullUser({ status: UserStatus.DELETED, deletedAt: closedAt });
      const updateOne = userModel.updateOne.bind(userModel);
      const spy = jest.spyOn(userModel, 'updateOne').mockImplementation(((
        filter: { _id?: Types.ObjectId },
        ...rest: unknown[]
      ) => {
        if (String(filter._id) === first.toString()) {
          throw new Error('WriteConflict');
        }
        return (updateOne as (...a: unknown[]) => unknown)(filter, ...rest);
      }) as never);
      try {
        await users.anonymizeClosedAccounts(now);
      } finally {
        spy.mockRestore();
      }

      expect(await row(first)).toMatchObject({ status: UserStatus.DELETED });
      expectAnonymised(await row(second), second);
    });

    it('publishes the erasure of an anonymised row that never got it, once, then stamps it', async () => {
      // As the migration leaves a row, or a crash between the anonymisation and the event.
      const id = await fullUser();
      await connection
        .collection('users')
        .updateOne({ _id: id }, { $set: { status: UserStatus.ANONYMIZED, isAnonymized: true } });

      const { notified } = await users.anonymizeClosedAccounts();

      expect(notified).toBeGreaterThanOrEqual(1);
      expect(deletedEvents()).toContainEqual(
        expect.objectContaining({ userId: id.toString(), hardDelete: true }),
      );
      expect((await row(id))?.['erasureNotifiedAt']).toBeInstanceOf(Date);

      emit.mockReset();
      await users.anonymizeClosedAccounts();
      expect(deletedEvents().map(e => (e as { userId: string }).userId)).not.toContain(
        id.toString(),
      );
    });

    it('a publish that fails leaves the row unstamped, and the next run publishes it', async () => {
      const id = await fullUser();
      emit.mockRejectedValueOnce(new Error('broker down'));

      await expect(users.eraseAccount(id.toString(), 'Forget me', AUDIT)).rejects.toThrow(
        'broker down',
      );

      // Anonymised all the same; only the publication is owed.
      expectAnonymised(await row(id), id);
      expect((await row(id))?.['erasureNotifiedAt'] ?? null).toBeNull();

      emit.mockReset();
      await users.anonymizeClosedAccounts();
      expect(deletedEvents()).toContainEqual(
        expect.objectContaining({ userId: id.toString(), hardDelete: true }),
      );
      expect((await row(id))?.['erasureNotifiedAt']).toBeInstanceOf(Date);
    });

    it('the cron task runs it under its lock, and a failure is logged, never thrown', async () => {
      const id = await fullUser({
        status: UserStatus.DELETED,
        deletedAt: new Date(Date.now() - ACCOUNT_RESTORE_WINDOW_MS - DAY_MS),
      });
      const runExclusive = jest.fn(async (_name: string, _ttl: number, fn: () => Promise<void>) => {
        await fn();
      });
      const task = new ClosedAccountAnonymizationTask(users, { runExclusive } as never);

      await task.handleAnonymization();

      expect(runExclusive).toHaveBeenCalledWith(
        'users.closed-account-anonymization',
        expect.any(Number),
        expect.any(Function),
      );
      expectAnonymised(await row(id), id);

      const failing = jest
        .spyOn(users, 'anonymizeClosedAccounts')
        .mockRejectedValueOnce(new Error('primary stepped down'));
      try {
        await expect(task.handleAnonymization()).resolves.toBeUndefined();
        expect(failing).toHaveBeenCalledTimes(1);
      } finally {
        failing.mockRestore();
      }
    });
  });

  describe('restoring', () => {
    it('within its 30 days: active again, closing date and reason cleared', async () => {
      const id = await fullUser({
        status: UserStatus.DELETED,
        deletedAt: new Date(),
        deletionReason: 'Moving abroad',
      });

      await users.restore(id.toString(), AUDIT, ADMIN);

      const doc = await row(id);
      expect(doc).toMatchObject({ status: UserStatus.ACTIVE, deletedAt: null });
      expect(doc).not.toHaveProperty('deletionReason');
    });

    it('an anonymised account: USER_ANONYMIZED, and it stays anonymised', async () => {
      const id = await fullUser();
      await users.eraseAccount(id.toString(), 'Forget me', AUDIT);

      await expect(users.restore(id.toString(), AUDIT, ADMIN)).rejects.toThrow(BadRequestException);
      await expect(users.restore(id.toString(), AUDIT, ADMIN)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'USER_ANONYMIZED' }),
      });
      expectAnonymised(await row(id), id);
    });

    it('closed more than 30 days ago: USER_RESTORE_WINDOW_ENDED, even before the daily task ran', async () => {
      const id = await fullUser({
        status: UserStatus.DELETED,
        deletedAt: new Date(Date.now() - ACCOUNT_RESTORE_WINDOW_MS - 60_000),
      });

      await expect(users.restore(id.toString(), AUDIT, ADMIN)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'USER_RESTORE_WINDOW_ENDED' }),
      });
      expect(await row(id)).toMatchObject({ status: UserStatus.DELETED });
    });

    it('the window ends between the read and the write: not restored', async () => {
      // The read sees a closure inside the window; the row has passed it by the write.
      const id = await fullUser({
        status: UserStatus.DELETED,
        deletedAt: new Date(Date.now() - ACCOUNT_RESTORE_WINDOW_MS - 60_000),
      });
      const spy = jest.spyOn(userModel, 'findById').mockImplementationOnce((() => ({
        select: () => ({
          lean: async () => {
            const stale = await Promise.resolve({
              _id: id,
              status: UserStatus.DELETED,
              deletedAt: new Date(),
            });
            return stale;
          },
        }),
      })) as never);
      try {
        await expect(users.restore(id.toString(), AUDIT, ADMIN)).rejects.toThrow(
          BadRequestException,
        );
      } finally {
        spy.mockRestore();
      }
      expect(await row(id)).toMatchObject({ status: UserStatus.DELETED });
    });

    it('a closed row with another status (closed by older code): restored', async () => {
      const id = await fullUser({ status: UserStatus.SUSPENDED, deletedAt: new Date() });

      await users.restore(id.toString(), AUDIT, ADMIN);

      expect(await row(id)).toMatchObject({ status: UserStatus.ACTIVE, deletedAt: null });
    });

    it('an account that is not closed: USER_NOT_DELETED', async () => {
      const id = await fullUser();

      await expect(users.restore(id.toString(), AUDIT, ADMIN)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'USER_NOT_DELETED' }),
      });
    });

    it('anonymised between the read and the write: USER_ANONYMIZED, and it stays anonymised', async () => {
      const id = await fullUser({ status: UserStatus.DELETED, deletedAt: new Date() });
      const findOneAndUpdate = userModel.findOneAndUpdate.bind(userModel) as (...a: unknown[]) => {
        select: (f: string) => Promise<unknown>;
      };
      const spy = jest.spyOn(userModel, 'findOneAndUpdate').mockImplementationOnce(((
        ...args: unknown[]
      ) => ({
        select: async (fields: string) => {
          await users.eraseAccount(id.toString(), 'Forget me', AUDIT);
          const found = await findOneAndUpdate(...args).select(fields);
          return found;
        },
      })) as never);
      try {
        await expect(users.restore(id.toString(), AUDIT, ADMIN)).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'USER_ANONYMIZED' }),
        });
        expect(spy).toHaveBeenCalledTimes(1);
      } finally {
        spy.mockRestore();
      }
      expectAnonymised(await row(id), id);
      expect(emit.mock.calls.map(([name]) => name)).not.toContain('admin.user.restored');
    });

    it('its email registered again meanwhile: 409, and the account stays closed', async () => {
      const id = await fullUser({ status: UserStatus.DELETED, deletedAt: new Date() });
      const before = await row(id);
      await userModel.create({
        email: before?.['email'],
        authProvider: 'local',
        firstName: 'Someone',
        lastName: 'Else',
        role: 'consumer',
        status: UserStatus.ACTIVE,
        isEmailVerified: true,
        isPhoneVerified: false,
      });

      await expect(users.restore(id.toString(), AUDIT, ADMIN)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(await row(id)).toMatchObject({ status: UserStatus.DELETED });
    });
  });

  describe('admin delete (UserManagementService.deleteUser)', () => {
    const admin = () =>
      new UserManagementService(
        userModel,
        {} as never,
        { logUserAction } as never,
        { emit } as never,
        users,
        {} as never,
        {} as never,
      );

    it('hard: the row stays, anonymised; the audit records the state, never the person', async () => {
      const id = await fullUser();

      await admin().deleteUser(
        id.toString(),
        'Fraud report',
        ADMIN.adminId,
        ADMIN.adminEmail,
        AUDIT.ipAddress,
        AUDIT.userAgent,
        true,
      );

      expectAnonymised(await row(id), id);
      expect(deletedEvents()).toEqual([expect.objectContaining({ hardDelete: true })]);
      const audit = logUserAction.mock.calls[0]?.[0] as { previousValue: Record<string, unknown> };
      expect(audit.previousValue).toEqual({
        role: 'consumer',
        status: UserStatus.ACTIVE,
        authProvider: 'google',
        isEmailVerified: true,
        createdAt: expect.any(Date),
        deletedAt: null,
      });
      expect(JSON.stringify(audit.previousValue)).not.toMatch(/amel|argon2|\+216|g-/i);
    });

    it.each([UserStatus.DELETED, UserStatus.ANONYMIZED])(
      'the status endpoint refuses to set %s: closing and erasing go through delete',
      async status => {
        const id = await fullUser();
        const before = await row(id);

        await expect(
          admin().updateUserStatus(
            id.toString(),
            { status, reason: 'shortcut' } as never,
            ADMIN.adminId,
            ADMIN.adminEmail,
            AUDIT.ipAddress,
            AUDIT.userAgent,
          ),
        ).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'USER_STATUS_USE_DELETE' }),
        });
        expect(await row(id)).toEqual(before);
        expect(emit).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['closed', { status: UserStatus.DELETED, deletedAt: new Date() }],
      ['closed by older code', { status: UserStatus.SUSPENDED, deletedAt: new Date() }],
      ['anonymised', { status: UserStatus.ANONYMIZED, isAnonymized: true, deletedAt: new Date() }],
      // The old privacy anonymisation set no deletedAt.
      ['anonymised by older code', { status: UserStatus.ANONYMIZED, isAnonymized: true }],
    ])(
      'the status endpoint refuses to change a %s account: reopening goes through restore',
      async (_label, state) => {
        const id = await fullUser(state);
        const before = await row(id);

        await expect(
          admin().updateUserStatus(
            id.toString(),
            { status: UserStatus.ACTIVE, reason: 'reopen' } as never,
            ADMIN.adminId,
            ADMIN.adminEmail,
            AUDIT.ipAddress,
            AUDIT.userAgent,
          ),
        ).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'USER_ACCOUNT_CLOSED' }),
        });
        expect(await row(id)).toEqual(before);
      },
    );

    it('soft: closed, personal data kept for the restore window', async () => {
      const id = await fullUser();

      await admin().deleteUser(
        id.toString(),
        'Asked by phone',
        ADMIN.adminId,
        ADMIN.adminEmail,
        AUDIT.ipAddress,
        AUDIT.userAgent,
        false,
      );

      expect(await row(id)).toMatchObject({
        status: UserStatus.DELETED,
        email: `amel-${id.toString()}@test.local`,
      });
      expect(deletedEvents()).toEqual([expect.objectContaining({ hardDelete: false })]);
    });
  });

  describe('the 20261022-01 migration', () => {
    const run = async () => {
      const lines: string[] = [];
      await migration.up({
        db: connection.db as never,
        connection,
        log: (message: string) => lines.push(message),
      });
      return lines;
    };

    /** An archive snapshot as the old nightly archive wrote it: the whole user. */
    const snapshot = async (over: Record<string, unknown> = {}) => {
      const originalId = new Types.ObjectId();
      const organizationId = new Types.ObjectId();
      await connection.collection('archive_data').insertOne({
        sourceCollection: 'users',
        originalId,
        archivedAt: new Date('2026-06-01T05:00:00Z'),
        document: {
          _id: originalId,
          email: 'gone@test.local',
          password: '$argon2id$hash',
          firstName: 'Sami',
          phoneNumber: '+21697000000',
          googleId: 'g-gone',
          role: 'merchant',
          authProvider: 'google',
          organizationId,
          status: UserStatus.DELETED,
          createdAt: new Date('2025-11-01T00:00:00Z'),
          deletedAt: new Date('2026-04-20T00:00:00Z'),
          ...over,
        },
      });
      return { originalId, organizationId };
    };

    it('an archived account comes back as an anonymised row under its id, and the snapshot goes', async () => {
      const { originalId, organizationId } = await snapshot();

      await run();

      const doc = await connection.collection('users').findOne({ _id: originalId });
      expect(doc).toMatchObject({
        email: `deleted-${originalId.toString()}@deleted.invalid`,
        firstName: 'Deleted',
        role: 'merchant',
        authProvider: 'google',
        organizationId,
        status: UserStatus.ANONYMIZED,
        createdAt: new Date('2025-11-01T00:00:00Z'),
        deletedAt: new Date('2026-04-20T00:00:00Z'),
      });
      expect(JSON.stringify(doc)).not.toMatch(/Sami|gone@|argon2|\+216|g-gone/);
      expect(await connection.collection('archive_data').countDocuments({ originalId })).toBe(0);
      // Readable through the model, as every order view reads it.
      expect(await userModel.findById(originalId).lean()).not.toBeNull();
    });

    it('a row the old anonymisation left half done loses its phone, photo and Google id', async () => {
      const id = await fullUser({
        status: UserStatus.ANONYMIZED,
        isAnonymized: true,
        email: `anonymized_${new Types.ObjectId().toString()}@deleted.local`,
        firstName: 'Anonymized',
        lastName: 'User',
      });

      await run();

      expectAnonymised(await row(id), id);
    });

    it('a live row under the archived id is left alone, and so is its snapshot', async () => {
      const { originalId } = await snapshot();
      await connection.collection('users').insertOne({
        _id: originalId,
        email: 'live@test.local',
        firstName: 'Live',
        role: 'consumer',
        status: UserStatus.ACTIVE,
      });

      const lines = await run();

      expect(await connection.collection('users').findOne({ _id: originalId })).toMatchObject({
        email: 'live@test.local',
        status: UserStatus.ACTIVE,
      });
      expect(await connection.collection('archive_data').countDocuments({ originalId })).toBe(1);
      expect(lines.join('\n')).toContain(originalId.toString());
      await connection.collection('archive_data').deleteMany({ originalId });
    });

    it('running it again changes nothing that matters (rerun after a failure)', async () => {
      const { originalId } = await snapshot();
      await run();
      const first = await connection.collection('users').findOne({ _id: originalId });

      await run();

      const second = await connection.collection('users').findOne({ _id: originalId });
      expect(second).toEqual(first);
      expect(await connection.collection('users').countDocuments({ _id: originalId })).toBe(1);
    });
  });
});
