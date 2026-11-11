/**
 * The two-step release step (release-steps/mfa-secrets-at-rest.ts) against a
 * real MongoDB replica set.
 *
 * Contract: `.claude/work/merchant-signup-followups.md`, "R1 deploy, reversed",
 * F3 and the second-round findings E1 to E5 and E10. Every deploy: arms a
 * booted reader marker; refuses (the release fails) while a stored value
 * names a key neither configured key provides, whatever the setting; removes
 * emergency tokens. With MFA_SECRETS_AT_REST on and a reader marker found:
 * seals plaintext and previous-key secrets under the current key; wraps bare
 * code hashes; drops the legacy `methods[].backupCodes`; leaves a user
 * changed meanwhile for the next deploy; logs what each key id still holds,
 * with what it can never convert counted apart. Off, with nothing sealed: no
 * key needed. That converted accounts still sign in over HTTP, and that the
 * app writes sealed only once the marker is armed, is proved in
 * auth/__tests__/mfa-settings.integration.spec.ts.
 */
import { createHash, randomBytes } from 'crypto';

import mongoose, { Connection, Types, type mongo } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import {
  MFA_DEVELOPMENT_KEY,
  MFA_READER_MARKER,
  MfaSecretVault,
} from '../../auth/utils/mfa-secret-vault';
import { runMigrations } from '../migration-runner';
import { RELEASE_MARKERS_COLLECTION } from '../release-markers';
import { mfaSecretsAtRest } from '../release-steps/mfa-secrets-at-rest';

const MONGO_URI = requireMongoTestUri();
const ENV_NAMES = ['MFA_ENCRYPTION_KEY', 'MFA_ENCRYPTION_KEY_PREVIOUS', 'MFA_SECRETS_AT_REST'];
/** One more than a batch. */
const PAST_ONE_BATCH = 201;
const LONG_AGO = new Date('2026-09-01T09:00:00.000Z');

type Json = Record<string, unknown>;

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
const newKey = (): string => randomBytes(32).toString('base64');
const base32Secret = (): string => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  return Array.from(randomBytes(32), byte => alphabet.charAt(byte & 31)).join('');
};

describe('Release step mfa-secrets-at-rest (real MongoDB replica set)', () => {
  let connection: Connection;
  let key: string;
  let previousKey: string;
  let vault: MfaSecretVault;
  let previousVault: MfaSecretVault;
  const logs: string[] = [];
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(async () => {
    logs.length = 0;
    for (const name of ENV_NAMES) {
      savedEnv[name] = process.env[name];
      delete process.env[name];
    }
    key = newKey();
    previousKey = newKey();
    vault = new MfaSecretVault(key);
    previousVault = new MfaSecretVault(previousKey);
    process.env['MFA_ENCRYPTION_KEY'] = key;
    process.env['MFA_SECRETS_AT_REST'] = 'true';
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `tftw_mfa_at_rest_${process.pid}_${Date.now()}`,
      autoIndex: false,
    });
    await connection.asPromise();
  });

  afterEach(async () => {
    for (const name of ENV_NAMES) {
      if (savedEnv[name] === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = savedEnv[name];
      }
    }
    await connection.dropDatabase();
    await connection.close();
  });

  const db = () => {
    if (!connection.db) {
      throw new Error('no db');
    }
    return connection.db;
  };
  const users = () => db().collection('users');
  const markers = () =>
    db().collection<{ _id: string; bootedAt: Date; armedAt?: Date }>(RELEASE_MARKERS_COLLECTION);
  /** The reader marker as the app (booted) and a later release step (armed) leave it. */
  const markReader = async (state: 'booted' | 'armed'): Promise<void> => {
    await markers().insertOne({
      _id: MFA_READER_MARKER,
      bootedAt: LONG_AGO,
      ...(state === 'armed' ? { armedAt: LONG_AGO } : {}),
    });
  };
  const EMERGENCY_NONE = 'emergency tokens (accepted nowhere) removed from 0 account(s)';
  const UNREADABLE = (n: number): string =>
    `unreadable (unknown format, or sealed for another account or altered; left as they are): ${n} value(s)`;

  const run = async (dryRun = false): Promise<void> => {
    await mfaSecretsAtRest.run({ db: db(), connection, dryRun, log: m => logs.push(m) });
  };

  const insert = async (
    mfaSettings: Json | undefined,
    over: Json = {},
  ): Promise<Types.ObjectId> => {
    const _id = new Types.ObjectId();
    await users().insertOne({
      _id,
      email: `${_id.toHexString()}@example.com`,
      updatedAt: LONG_AGO,
      ...(mfaSettings !== undefined ? { mfaSettings } : {}),
      ...over,
    });
    return _id;
  };

  const stored = async (id: unknown): Promise<Json> => {
    const doc = await users().findOne({ _id: id as Types.ObjectId });
    if (doc === null) {
      throw new Error('user gone');
    }
    return doc as Json;
  };
  const mfaOf = async (id: unknown): Promise<Json> =>
    ((await stored(id))['mfaSettings'] as Json | undefined) ?? {};

  const expectSealedFor = (value: unknown, id: Types.ObjectId, secret: string): void => {
    expect(String(value)).toMatch(new RegExp(`^enc:v1:${vault.currentKeyId}:`));
    expect(vault.openTotpSecret(String(value), id.toHexString())).toEqual({ ok: true, secret });
  };

  describe('MFA_SECRETS_AT_REST off', () => {
    it.each([
      ['unset', undefined],
      ['false', 'false'],
    ])('(%s): converts nothing and needs no key', async (_label, value) => {
      if (value === undefined) {
        delete process.env['MFA_SECRETS_AT_REST'];
      } else {
        process.env['MFA_SECRETS_AT_REST'] = value;
      }
      delete process.env['MFA_ENCRYPTION_KEY'];
      const id = await insert({
        isEnabled: true,
        totpSecret: base32Secret(),
        backupCodes: [sha256('BACKUP01')],
        methods: [{ type: 'totp', isActive: true, backupCodes: [sha256('OLD00001')] }],
      });
      const before = await stored(id);

      await run();

      expect(await stored(id)).toEqual(before);
      expect(logs).toEqual(['MFA_SECRETS_AT_REST is off: nothing converted', EMERGENCY_NONE]);
    });

    it('a value that is neither true nor false fails the release, naming the variable', async () => {
      process.env['MFA_SECRETS_AT_REST'] = 'yes';
      await expect(run()).rejects.toThrow(/^MFA_SECRETS_AT_REST must be "true" or "false"/);
    });
  });

  describe('MFA_SECRETS_AT_REST on', () => {
    beforeEach(async () => {
      await markReader('armed');
    });

    it('seals every plaintext secret for its own account, wraps every bare code hash, drops legacy method codes', async () => {
      const totp = base32Secret();
      const pending = base32Secret();
      const legacy = base32Secret();
      const inactive = base32Secret();
      const codes = ['BACKUP01', 'BACKUP02'];
      const id = await insert({
        isEnabled: true,
        totpSecret: totp,
        pendingTotpSecret: pending,
        pendingTotpCreatedAt: LONG_AGO,
        methods: [
          {
            type: 'totp',
            isActive: true,
            secret: legacy,
            backupCodes: [sha256('LEGACY01')],
            createdAt: LONG_AGO,
          },
          { type: 'totp', isActive: false, secret: inactive },
          { type: 'sms', isActive: false, backupCodes: [] },
        ],
        backupCodes: codes.map(sha256),
        emergencyTokens: [sha256('EMERG001')],
        lastAuthAt: LONG_AGO,
      });

      await run();

      const mfa = await mfaOf(id);
      expectSealedFor(mfa['totpSecret'], id, totp);
      expectSealedFor(mfa['pendingTotpSecret'], id, pending);
      const methods = mfa['methods'] as Json[];
      expectSealedFor(methods[0]?.['secret'], id, legacy);
      expectSealedFor(methods[1]?.['secret'], id, inactive);
      // The legacy method's unused codes are gone; everything else stays as it was.
      expect(methods.map(({ secret: _secret, ...rest }) => rest)).toEqual([
        { type: 'totp', isActive: true, createdAt: LONG_AGO },
        { type: 'totp', isActive: false },
        { type: 'sms', isActive: false, backupCodes: [] },
      ]);
      expect(mfa['backupCodes']).toEqual(codes.map(code => vault.pepperCode(code)));
      // Accepted nowhere: removed, never converted.
      expect(mfa).not.toHaveProperty('emergencyTokens');
      expect(mfa['isEnabled']).toBe(true);
      expect(mfa['pendingTotpCreatedAt']).toEqual(LONG_AGO);
      expect(mfa['lastAuthAt']).toEqual(LONG_AGO);
      expect((await stored(id))['updatedAt']).toEqual(LONG_AGO);
      for (const code of codes) {
        expect(vault.findCode(code, mfa['backupCodes'] as string[])).not.toBeNull();
      }
      expect(logs).toContain(
        `1 account(s) converted under key ${vault.currentKeyId}, 0 changed meanwhile (the next deploy converts them)`,
      );
      // Before: 4 plaintext secrets, 1 legacy method code, 2 backup codes.
      expect(logs[0]).toBe('legacy (plaintext secrets, bare code hashes): 7 value(s)');
      expect(logs).toContain('emergency tokens (accepted nowhere) removed from 1 account(s)');
      // What is left, per key id: 4 secrets + 2 codes under the current key, nothing legacy.
      expect(logs.slice(logs.indexOf('remaining:'))).toEqual([
        'remaining:',
        `key ${vault.currentKeyId} (current): 6 value(s)`,
        'legacy (plaintext secrets, bare code hashes): 0 value(s)',
      ]);
    });

    it('a ciphertext it writes opens only for the account it was written for', async () => {
      const id = await insert({ isEnabled: true, totpSecret: base32Secret() });

      await run();

      const sealed = String((await mfaOf(id))['totpSecret']);
      expect(vault.openTotpSecret(sealed, new Types.ObjectId().toHexString())).toEqual({
        ok: false,
        reason: 'unreadable',
      });
    });

    it('re-seals secrets written under the previous key; codes under it stay, counted, until replaced', async () => {
      process.env['MFA_ENCRYPTION_KEY_PREVIOUS'] = previousKey;
      const totp = base32Secret();
      const pending = base32Secret();
      const id = await insert({
        isEnabled: true,
        totpSecret: previousVault.sealTotpSecret(totp, ''),
        pendingTotpSecret: '',
        backupCodes: [previousVault.pepperCode('BACKUP01'), sha256('BACKUP02')],
      });
      // Sealed for this account (the AAD), under the previous key.
      await users().updateOne(
        { _id: id },
        {
          $set: {
            'mfaSettings.totpSecret': previousVault.sealTotpSecret(totp, id.toHexString()),
            'mfaSettings.pendingTotpSecret': previousVault.sealTotpSecret(
              pending,
              id.toHexString(),
            ),
          },
        },
      );

      await run();

      const mfa = await mfaOf(id);
      expectSealedFor(mfa['totpSecret'], id, totp);
      expectSealedFor(mfa['pendingTotpSecret'], id, pending);
      expect(mfa['backupCodes']).toEqual([
        previousVault.pepperCode('BACKUP01'),
        vault.pepperCode('BACKUP02'),
      ]);
      expect(logs.slice(logs.indexOf('remaining:'))).toEqual([
        'remaining:',
        `key ${vault.currentKeyId} (current): 3 value(s)`,
        `key ${previousVault.currentKeyId} (previous): 1 value(s)`,
        'legacy (plaintext secrets, bare code hashes): 0 value(s)',
      ]);
      // With the previous key gone, the secret still opens: it is under the current one now.
      expect(
        new MfaSecretVault(key).openTotpSecret(String(mfa['totpSecret']), id.toHexString()),
      ).toEqual({ ok: true, secret: totp });
    });

    it('converges: a second run changes nothing, and converts a plaintext value written between the two', async () => {
      const ids = await Promise.all([
        insert({ isEnabled: true, totpSecret: base32Secret(), backupCodes: [sha256('BACKUP01')] }),
        insert({
          isEnabled: true,
          methods: [{ type: 'totp', isActive: true, secret: base32Secret() }],
        }),
      ]);
      await run();
      const after = await Promise.all(ids.map(stored));
      // The serving version (setting off) writes a new legacy setup and new codes meanwhile.
      const late = base32Secret();
      const lateId = ids[0] as Types.ObjectId;
      await users().updateOne(
        { _id: lateId },
        {
          $set: {
            'mfaSettings.pendingTotpSecret': late,
            'mfaSettings.backupCodes': [sha256('LATE0001')],
          },
        },
      );
      logs.length = 0;

      await run();

      expect(await stored(ids[1])).toEqual(after[1]);
      const mfa = await mfaOf(lateId);
      expectSealedFor(mfa['pendingTotpSecret'], lateId, late);
      expect(mfa['backupCodes']).toEqual([vault.pepperCode('LATE0001')]);
      expect(mfa['totpSecret']).toBe((after[0]?.['mfaSettings'] as Json)['totpSecret']);
      expect(logs).toContain(
        `1 account(s) converted under key ${vault.currentKeyId}, 0 changed meanwhile (the next deploy converts them)`,
      );
      logs.length = 0;
      const settled = await Promise.all(ids.map(stored));

      await run();

      expect(await Promise.all(ids.map(stored))).toEqual(settled);
      expect(logs).toContain(
        `0 account(s) converted under key ${vault.currentKeyId}, 0 changed meanwhile (the next deploy converts them)`,
      );
    });

    it('leaves alone users without two-step data, empty secrets and values in an unknown format', async () => {
      const none = await insert(undefined);
      const off = await insert({
        isEnabled: false,
        methods: [],
        backupCodes: [],
      });
      const odd = await insert({
        isEnabled: true,
        totpSecret: 'enc:v9:whatever',
        pendingTotpSecret: '',
        methods: [{ type: 'totp', isActive: true, secret: '' }],
        backupCodes: ['not-a-hash'],
      });
      const before = await Promise.all([none, off, odd].map(stored));

      await run();

      expect(await Promise.all([none, off, odd].map(stored))).toEqual(before);
      expect(logs).toContain(UNREADABLE(2));
    });

    it('a user with an _id that is not an ObjectId is counted, never converted, and the rest is', async () => {
      const secret = base32Secret();
      await users().insertOne({
        _id: 'legacy-string-id' as unknown as Types.ObjectId,
        mfaSettings: { isEnabled: true, totpSecret: secret },
      });
      const normal = await insert({ isEnabled: true, totpSecret: base32Secret() });

      await run();

      expect((await mfaOf('legacy-string-id'))['totpSecret']).toBe(secret);
      expect(String((await mfaOf(normal))['totpSecret'])).toMatch(/^enc:v1:/);
      expect(logs).toContain(
        '1 user(s) with an _id that is not an ObjectId: 1 value(s), counted apart and left as they are',
      );
    });

    it('leaves a user changed since it was read for the next deploy, and converts the rest', async () => {
      const changing = await insert({ isEnabled: true, totpSecret: base32Secret() });
      const steadySecret = base32Secret();
      const steady = await insert({ isEnabled: true, totpSecret: steadySecret });
      const renewed = base32Secret();
      const collection = users();
      const bulkWrite = collection.bulkWrite.bind(collection);
      const spy = jest
        .spyOn(Object.getPrototypeOf(collection) as typeof collection, 'bulkWrite')
        .mockImplementationOnce(async (...args: Parameters<typeof collection.bulkWrite>) => {
          await collection.updateOne(
            { _id: changing },
            { $set: { 'mfaSettings.totpSecret': renewed } },
          );
          const result = await bulkWrite(...args);
          return result;
        });
      try {
        await run();
      } finally {
        spy.mockRestore();
      }

      expect((await mfaOf(changing))['totpSecret']).toBe(renewed);
      expectSealedFor((await mfaOf(steady))['totpSecret'], steady, steadySecret);
      expect(logs).toContain(
        `1 account(s) converted under key ${vault.currentKeyId}, 1 changed meanwhile (the next deploy converts them)`,
      );

      await run();
      expectSealedFor((await mfaOf(changing))['totpSecret'], changing, renewed);
    });

    it.each([['backupCodes', 'a backup code spent']])(
      '%s: %s by the serving version between the read and the write is never brought back',
      async field => {
        const id = await insert({
          isEnabled: true,
          [field]: [sha256('BACKUP01'), sha256('BACKUP02')],
        });
        const collection = users();
        const bulkWrite = collection.bulkWrite.bind(collection);
        const spy = jest
          .spyOn(Object.getPrototypeOf(collection) as typeof collection, 'bulkWrite')
          .mockImplementationOnce(async (...args: Parameters<typeof collection.bulkWrite>) => {
            // The cast only widens a computed key the driver types cannot see is a string array path.
            await collection.updateOne({ _id: id }, {
              $pull: { [`mfaSettings.${field}`]: sha256('BACKUP01') },
            } as mongo.UpdateFilter<mongo.Document>);
            const result = await bulkWrite(...args);
            return result;
          });
        try {
          await run();
        } finally {
          spy.mockRestore();
        }
        expect((await mfaOf(id))[field]).toEqual([sha256('BACKUP02')]);

        await run();

        expect((await mfaOf(id))[field]).toEqual([vault.pepperCode('BACKUP02')]);
      },
    );

    it('a pending secret replaced by a new setup between the read and the write is kept as written', async () => {
      const id = await insert({ isEnabled: false, pendingTotpSecret: base32Secret() });
      const fresh = base32Secret();
      const collection = users();
      const bulkWrite = collection.bulkWrite.bind(collection);
      const spy = jest
        .spyOn(Object.getPrototypeOf(collection) as typeof collection, 'bulkWrite')
        .mockImplementationOnce(async (...args: Parameters<typeof collection.bulkWrite>) => {
          await collection.updateOne(
            { _id: id },
            { $set: { 'mfaSettings.pendingTotpSecret': fresh } },
          );
          const result = await bulkWrite(...args);
          return result;
        });
      try {
        await run();
      } finally {
        spy.mockRestore();
      }

      expect((await mfaOf(id))['pendingTotpSecret']).toBe(fresh);
    });

    it('a legacy method changed between the read and the write is kept as written', async () => {
      const renewed = base32Secret();
      const id = await insert({
        isEnabled: true,
        methods: [{ type: 'totp', isActive: true, secret: base32Secret() }],
      });
      const collection = users();
      const bulkWrite = collection.bulkWrite.bind(collection);
      const spy = jest
        .spyOn(Object.getPrototypeOf(collection) as typeof collection, 'bulkWrite')
        .mockImplementationOnce(async (...args: Parameters<typeof collection.bulkWrite>) => {
          await collection.updateOne(
            { _id: id },
            {
              $set: { 'mfaSettings.methods': [{ type: 'totp', isActive: true, secret: renewed }] },
            },
          );
          const result = await bulkWrite(...args);
          return result;
        });
      try {
        await run();
      } finally {
        spy.mockRestore();
      }

      expect((await mfaOf(id))['methods']).toEqual([
        { type: 'totp', isActive: true, secret: renewed },
      ]);
    });

    it('works past one batch', async () => {
      const secrets = Array.from({ length: PAST_ONE_BATCH }, () => base32Secret());
      const docs = secrets.map(secret => ({
        _id: new Types.ObjectId(),
        email: `${randomBytes(6).toString('hex')}@example.com`,
        mfaSettings: { isEnabled: true, totpSecret: secret, backupCodes: [sha256('BACKUP01')] },
      }));
      await users().insertMany(docs);

      await run();

      const left = await users().countDocuments({
        $or: [
          { 'mfaSettings.totpSecret': /^(?!enc:)./ },
          { 'mfaSettings.backupCodes': /^[0-9a-f]{64}$/ },
        ],
      });
      expect(left).toBe(0);
      const lastDoc = docs[PAST_ONE_BATCH - 1] as (typeof docs)[number];
      expectSealedFor(
        (await mfaOf(lastDoc._id))['totpSecret'],
        lastDoc._id,
        String(secrets[PAST_ONE_BATCH - 1]),
      );
      expect(logs).toContain(
        `${PAST_ONE_BATCH} account(s) converted under key ${vault.currentKeyId}, 0 changed meanwhile (the next deploy converts them)`,
      );
    });

    it('a dry run reports and writes nothing', async () => {
      const id = await insert({ isEnabled: true, totpSecret: base32Secret() });
      const before = await stored(id);

      await run(true);

      expect(await stored(id)).toEqual(before);
      expect(logs).toContain(`would convert 1 account(s) under key ${vault.currentKeyId}`);
    });
  });

  describe('key guard', () => {
    beforeEach(async () => {
      await markReader('armed');
    });

    it('a value under a key neither configured key provides fails the step, naming the key id, before writing anything', async () => {
      const retiredKey = newKey();
      const retired = new MfaSecretVault(retiredKey);
      const lost = await insert({
        isEnabled: true,
        totpSecret: retired.sealTotpSecret(base32Secret(), 'x'),
        backupCodes: [retired.pepperCode('BACKUP01')],
      });
      const plain = await insert({ isEnabled: true, totpSecret: base32Secret() });
      const before = await Promise.all([lost, plain].map(stored));

      const failure = run();

      await expect(failure).rejects.toThrow(
        new RegExp(
          `neither MFA_ENCRYPTION_KEY nor MFA_ENCRYPTION_KEY_PREVIOUS provides \\(2 under key ${retired.currentKeyId}\\).*Nothing was converted`,
        ),
      );
      const message = await failure.catch((err: Error) => err.message);
      for (const secretValue of [retiredKey, key]) {
        expect(message).not.toContain(secretValue);
        expect(logs.join('\n')).not.toContain(secretValue);
      }
      expect(logs).toContain(`key ${retired.currentKeyId} (NOT CONFIGURED): 2 value(s)`);
      expect(await Promise.all([lost, plain].map(stored))).toEqual(before);
    });

    it('passes once the key that wrote them is set as the previous key', async () => {
      const retiredKey = newKey();
      const retired = new MfaSecretVault(retiredKey);
      const id = await insert({ isEnabled: true, backupCodes: [retired.pepperCode('BACKUP01')] });
      process.env['MFA_ENCRYPTION_KEY_PREVIOUS'] = retiredKey;

      await expect(run()).resolves.toBeUndefined();
      expect((await mfaOf(id))['backupCodes']).toEqual([retired.pepperCode('BACKUP01')]);
    });

    it('fails the release (runMigrations not ok, so migrate.js exits 1 and the old version keeps serving)', async () => {
      await insert({
        isEnabled: true,
        totpSecret: new MfaSecretVault(newKey()).sealTotpSecret(base32Secret(), 'x'),
      });

      const result = await runMigrations({
        connection,
        models: [],
        migrations: [],
        releaseSteps: [mfaSecretsAtRest],
        maxDocsToBuild: 100_000,
        allowLargeIndexBuilds: false,
        dryRun: false,
        log: () => undefined,
        lockPollMs: 20,
      });

      expect(result.ok).toBe(false);
      expect(result.errors).toEqual([
        expect.stringMatching(
          /^Release step mfa-secrets-at-rest failed: two-step values stored under a key/,
        ),
      ]);
    });

    it.each([
      ['unset', undefined],
      ['empty', ''],
    ])(
      'on without the key (%s): fails naming it, before writing anything',
      async (_label, value) => {
        const id = await insert({ isEnabled: true, totpSecret: base32Secret() });
        const before = await stored(id);
        if (value === undefined) {
          delete process.env['MFA_ENCRYPTION_KEY'];
        } else {
          process.env['MFA_ENCRYPTION_KEY'] = value;
        }

        await expect(run()).rejects.toThrow(/^MFA_ENCRYPTION_KEY is not set/);
        expect(await stored(id)).toEqual(before);
      },
    );

    it('never falls back to the development key, even in development', async () => {
      const id = await insert({ isEnabled: true, totpSecret: base32Secret() });
      delete process.env['MFA_ENCRYPTION_KEY'];
      const nodeEnv = process.env['NODE_ENV'];
      process.env['NODE_ENV'] = 'development';
      try {
        await expect(run()).rejects.toThrow(/^MFA_ENCRYPTION_KEY is not set/);
      } finally {
        process.env['NODE_ENV'] = nodeEnv;
      }
      expect(String((await mfaOf(id))['totpSecret'])).not.toMatch(/^enc:/);
    });
  });

  describe('reader first: nothing is sealed before a version that reads it has served (E2)', () => {
    const NOT_LIVE =
      'MFA_SECRETS_AT_REST is on, but no version that reads sealed values has served yet (the first deploy of this code): nothing converted, the next deploy converts';

    it('on, no marker (the first deploy of this code): converts nothing, records nothing, still needs the key', async () => {
      const id = await insert({
        isEnabled: true,
        totpSecret: base32Secret(),
        backupCodes: [sha256('BACKUP01')],
      });
      const before = await stored(id);

      await run();

      expect(await stored(id)).toEqual(before);
      expect(logs).toEqual([NOT_LIVE, EMERGENCY_NONE]);
      expect(await markers().countDocuments()).toBe(0);
      delete process.env['MFA_ENCRYPTION_KEY'];
      await expect(run()).rejects.toThrow(/^MFA_ENCRYPTION_KEY is not set/);
    });

    it('on, a reader booted since the last deploy: arms the marker and converts in the same run', async () => {
      await markReader('booted');
      const secret = base32Secret();
      const id = await insert({ isEnabled: true, totpSecret: secret });

      await run();

      expectSealedFor((await mfaOf(id))['totpSecret'], id, secret);
      expect(logs[0]).toBe(
        'a version that reads sealed values has served: sealed writes start with this deploy',
      );
      expect((await markers().findOne({ _id: MFA_READER_MARKER }))?.armedAt).toBeInstanceOf(Date);
    });

    it('off, a reader booted: arms the marker, converts nothing (turning it on later converts at once)', async () => {
      process.env['MFA_SECRETS_AT_REST'] = 'false';
      await markReader('booted');
      const id = await insert({ isEnabled: true, totpSecret: base32Secret() });
      const before = await stored(id);

      await run();

      expect(await stored(id)).toEqual(before);
      expect((await markers().findOne({ _id: MFA_READER_MARKER }))?.armedAt).toBeInstanceOf(Date);
    });

    it('a dry run with a reader booted arms nothing, and says it would convert', async () => {
      await markReader('booted');
      const id = await insert({ isEnabled: true, totpSecret: base32Secret() });
      const before = await stored(id);

      await run(true);

      expect(await stored(id)).toEqual(before);
      expect(await markers().findOne({ _id: MFA_READER_MARKER })).not.toHaveProperty('armedAt');
      expect(logs).toContain(`would convert 1 account(s) under key ${vault.currentKeyId}`);
    });
  });

  describe('key guard whatever the setting (E1)', () => {
    beforeEach(() => {
      process.env['MFA_SECRETS_AT_REST'] = 'false';
    });

    it('off: a sealed value under a key nobody configures fails the release, before writing anything', async () => {
      const retired = new MfaSecretVault(newKey());
      const lost = await insert({
        isEnabled: true,
        totpSecret: retired.sealTotpSecret(base32Secret(), 'x'),
        emergencyTokens: [sha256('EMERG001')],
      });
      const before = await stored(lost);

      await expect(run()).rejects.toThrow(
        new RegExp(`provides \\(1 under key ${retired.currentKeyId}\\)`),
      );
      expect(await stored(lost)).toEqual(before);
    });

    it('off: sealed values and no key at all fail the release, naming the variable', async () => {
      delete process.env['MFA_ENCRYPTION_KEY'];
      await insert({ isEnabled: true, backupCodes: [vault.pepperCode('BACKUP01')] });

      await expect(run()).rejects.toThrow(/^MFA_ENCRYPTION_KEY is not set/);
    });

    it('off: sealed values under the configured key pass, and nothing is converted', async () => {
      const plain = base32Secret();
      const id = await insert({
        isEnabled: true,
        totpSecret: plain,
        backupCodes: [vault.pepperCode('BACKUP01')],
      });

      await run();

      expect((await mfaOf(id))['totpSecret']).toBe(plain);
      expect(logs).toContain(`key ${vault.currentKeyId} (current): 1 value(s)`);
    });
  });

  describe('the public development key is refused (E3)', () => {
    it.each([
      ['on', 'true'],
      ['off, with sealed values', 'false'],
    ])(
      '%s: MFA_ENCRYPTION_KEY set to it fails the release, before writing anything',
      async (_label, setting) => {
        process.env['MFA_SECRETS_AT_REST'] = setting;
        process.env['MFA_ENCRYPTION_KEY'] = MFA_DEVELOPMENT_KEY;
        await markReader('armed');
        const id = await insert({
          isEnabled: true,
          totpSecret: base32Secret(),
          backupCodes: [new MfaSecretVault(MFA_DEVELOPMENT_KEY).pepperCode('BACKUP01')],
        });
        const before = await stored(id);

        await expect(run()).rejects.toThrow(/^MFA_ENCRYPTION_KEY is the public development key/);
        expect(await stored(id)).toEqual(before);
      },
    );
  });

  it('reads the setting as the app does: spaces and case around "true" turn it on (E4)', async () => {
    process.env['MFA_SECRETS_AT_REST'] = ' TRUE ';
    await markReader('armed');
    const secret = base32Secret();
    const id = await insert({ isEnabled: true, totpSecret: secret });

    await run();

    expectSealedFor((await mfaOf(id))['totpSecret'], id, secret);
  });

  describe('the census counts apart what it can never convert (E5)', () => {
    beforeEach(async () => {
      await markReader('armed');
      process.env['MFA_ENCRYPTION_KEY_PREVIOUS'] = previousKey;
    });

    it('a previous-key secret sealed for another account is unreadable, and one on a non-ObjectId user is apart: the previous key reaches zero', async () => {
      const other = await insert({
        isEnabled: true,
        totpSecret: previousVault.sealTotpSecret(base32Secret(), 'another-account'),
      });
      await users().insertOne({
        _id: 'legacy-string-id' as unknown as Types.ObjectId,
        mfaSettings: {
          isEnabled: true,
          totpSecret: previousVault.sealTotpSecret(base32Secret(), 'legacy-string-id'),
        },
      });
      const secret = base32Secret();
      const normal = await insert({ isEnabled: true, totpSecret: base32Secret() });
      await users().updateOne(
        { _id: normal },
        {
          $set: {
            'mfaSettings.totpSecret': previousVault.sealTotpSecret(secret, normal.toHexString()),
          },
        },
      );
      const otherBefore = await stored(other);

      await run();

      expectSealedFor((await mfaOf(normal))['totpSecret'], normal, secret);
      expect(await stored(other)).toEqual(otherBefore);
      const remaining = logs.slice(logs.indexOf('remaining:'));
      expect(remaining).toEqual([
        'remaining:',
        `key ${vault.currentKeyId} (current): 1 value(s)`,
        'legacy (plaintext secrets, bare code hashes): 0 value(s)',
        UNREADABLE(1),
        '1 user(s) with an _id that is not an ObjectId: 1 value(s), counted apart and left as they are',
      ]);
    });

    it('a value under a key nobody configures on a non-ObjectId user does not fail the release', async () => {
      await users().insertOne({
        _id: 'legacy-string-id' as unknown as Types.ObjectId,
        mfaSettings: {
          isEnabled: true,
          backupCodes: [new MfaSecretVault(newKey()).pepperCode('BACKUP01')],
        },
      });

      await expect(run()).resolves.toBeUndefined();
    });
  });

  describe('emergency tokens are removed whatever the setting (E10)', () => {
    it.each([
      ['off', 'false'],
      ['on', 'true'],
    ])(
      '%s: unset on every account that has them, counted; nothing else moves',
      async (_label, setting) => {
        process.env['MFA_SECRETS_AT_REST'] = setting;
        await markReader('armed');
        const withTokens = await insert({
          isEnabled: true,
          backupCodes: [vault.pepperCode('BACKUP01')],
          emergencyTokens: [sha256('EMERG001')],
        });
        const empty = await insert({ isEnabled: false, emergencyTokens: [] });
        const none = await insert({ isEnabled: false });

        await run();

        expect(await mfaOf(withTokens)).toEqual({
          isEnabled: true,
          backupCodes: [vault.pepperCode('BACKUP01')],
        });
        expect(await mfaOf(empty)).toEqual({ isEnabled: false });
        expect(await mfaOf(none)).toEqual({ isEnabled: false });
        expect((await stored(withTokens))['updatedAt']).toEqual(LONG_AGO);
        expect(logs).toContain('emergency tokens (accepted nowhere) removed from 2 account(s)');
      },
    );

    it('a dry run says how many and removes none', async () => {
      const id = await insert({ isEnabled: true, emergencyTokens: [sha256('EMERG001')] });

      await run(true);

      expect((await mfaOf(id))['emergencyTokens']).toEqual([sha256('EMERG001')]);
      expect(logs).toContain('would remove emergency tokens from 1 account(s)');
    });
  });
});
