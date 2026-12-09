/**
 * GHSA-qmhq-mh7j-xr7c: before MongoDB driver 7.8.0, a `mongodb+srv://` string
 * can be redirected to a host outside the cluster. While Mongoose 8 holds the
 * driver at 6.x, every connection the app and the release step make refuses
 * such a string (`srv-connection-guard.ts`); the refusal lifts by itself once
 * the driver Mongoose loads reaches 7.8.0.
 */

import { randomBytes } from 'node:crypto';

import { envValidationSchema } from '../../config/env.validation';
import { resolveDatabaseUrl } from '../schema-registry';
import {
  SRV_SAFE_DRIVER_VERSION,
  assertSafeDatabaseUrl,
  isAtLeast,
  mongooseDriverVersion,
  srvConnectionRefusal,
} from '../srv-connection-guard';

const PASSWORD = 'pa55-word-never-printed';
const SRV = `mongodb+srv://app:${PASSWORD}@cluster0.abc12.mongodb.net/toofreshtowaste`;
const SEED_LIST =
  `mongodb://app:${PASSWORD}@cluster0-shard-00-00.abc12.mongodb.net:27017,` +
  'cluster0-shard-00-01.abc12.mongodb.net:27017/toofreshtowaste?tls=true&replicaSet=atlas-x-shard-0&authSource=admin';

/** Whether the driver installed right now is still the unpatched one. */
const installedIsUnpatched = !isAtLeast(mongooseDriverVersion(), SRV_SAFE_DRIVER_VERSION);

describe('the mongodb+srv:// refusal (GHSA-qmhq-mh7j-xr7c)', () => {
  describe('srvConnectionRefusal', () => {
    it.each(['6.20.0', '6.22.0', '7.7.9', '7.8.0-rc.1'])(
      'refuses a mongodb+srv:// string on driver %s',
      version => {
        expect(srvConnectionRefusal(SRV, version)).toMatch(/GHSA-qmhq-mh7j-xr7c/);
      },
    );

    it.each(['7.8.0', '7.8.1', '7.9.0', '8.0.0'])('allows it on the fixed driver %s', version => {
      expect(srvConnectionRefusal(SRV, version)).toBeNull();
    });

    it.each([
      ['upper case', SRV.replace('mongodb+srv', 'MONGODB+SRV')],
      ['leading spaces', `  ${SRV}`],
    ])('refuses it written with %s', (_label, url) => {
      expect(srvConnectionRefusal(url, '6.22.0')).not.toBeNull();
    });

    it.each([
      ['an Atlas seed list', SEED_LIST],
      ['the local database', 'mongodb://localhost:27017/toofreshtowaste'],
    ])('allows %s on any driver', (_label, url) => {
      expect(srvConnectionRefusal(url, '6.22.0')).toBeNull();
    });

    it('never repeats the connection string, which carries the password', () => {
      const refusal = srvConnectionRefusal(SRV, '6.22.0') ?? '';

      expect(refusal).not.toContain(PASSWORD);
      expect(refusal).not.toContain('cluster0');
    });
  });

  describe('isAtLeast', () => {
    it.each([
      ['7.8.0', true],
      ['7.10.0', true],
      ['10.0.0', true],
      ['7.7.99', false],
      ['6.99.0', false],
      ['7.8.0-beta.2', false],
      ['7.9.0-rc.1', true],
    ])('%s against 7.8.0: %p', (version, expected) => {
      expect(isAtLeast(version, '7.8.0')).toBe(expected);
    });
  });

  it('reads the driver Mongoose loads', () => {
    expect(mongooseDriverVersion()).toMatch(/^\d+\.\d+\.\d+/u);
  });

  describe('where the app and the release step read DATABASE_URL', () => {
    const BASE = {
      // Random per run: the schema rejects low-entropy secrets.
      JWT_SECRET: randomBytes(48).toString('hex'),
      JWT_REFRESH_SECRET: randomBytes(48).toString('hex'),
      RESEND_API_KEY: 're_test_key',
      EMAIL_FROM_ADDRESS: 'noreply@toofreshtowaste.com',
      BACKEND_URL: 'http://localhost:3000',
      FRONTEND_URL: 'http://localhost:3001',
    };
    const validate = (DATABASE_URL: string) =>
      envValidationSchema.validate(
        { ...BASE, DATABASE_URL },
        { allowUnknown: true, abortEarly: false },
      );
    const saved = process.env['DATABASE_URL'];

    afterEach(() => {
      if (saved === undefined) {
        delete process.env['DATABASE_URL'];
      } else {
        process.env['DATABASE_URL'] = saved;
      }
    });

    it('the app boot refuses a mongodb+srv:// string while the installed driver is unpatched, without printing it', () => {
      const { error } = validate(SRV);

      expect(error !== undefined).toBe(installedIsUnpatched);
      expect(error?.message ?? '').not.toContain(PASSWORD);
      if (installedIsUnpatched) {
        expect(error?.message).toMatch(/GHSA-qmhq-mh7j-xr7c/);
      }
    });

    it('the app boot accepts a seed list', () => {
      expect(validate(SEED_LIST).error).toBeUndefined();
    });

    it('the release step and the index scripts refuse it too', () => {
      process.env['DATABASE_URL'] = SRV;

      if (installedIsUnpatched) {
        expect(() => resolveDatabaseUrl()).toThrow(/GHSA-qmhq-mh7j-xr7c/);
      } else {
        expect(resolveDatabaseUrl()).toBe(SRV);
      }

      process.env['DATABASE_URL'] = SEED_LIST;
      expect(resolveDatabaseUrl()).toBe(SEED_LIST);
    });

    it('assertSafeDatabaseUrl returns a seed list as given', () => {
      expect(assertSafeDatabaseUrl(SEED_LIST)).toBe(SEED_LIST);
    });
  });

  it('the driver installed today is the unpatched 6.x line, so the refusal is on', () => {
    // When the backend moves to Mongoose 9 (driver >= 7.8.0) this flips: drop
    // the guard and its ignoreGhsas entry together (dependency-history.md).
    expect(installedIsUnpatched).toBe(true);
  });
});
