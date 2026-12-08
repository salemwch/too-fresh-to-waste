import { randomBytes } from 'crypto';

import { ConfigService } from '@nestjs/config';
import type { Connection } from 'mongoose';

import type { EmailService } from '../../../email/email.service';
import type { RedisService } from '../../../redis/redis.service';
import type { UsersService } from '../../../users/user.service';
import { MFA_DEVELOPMENT_KEY } from '../../utils/mfa-secret-vault';
import type { TokenService } from '../token.service';
import { MfaService } from '../mfa.service';
import { ReauthenticationService } from '../reauthentication.service';

/**
 * How MfaService reads its settings (`.claude/work/merchant-signup-followups.md`,
 * "R1 deploy, reversed"): the key and MFA_SECRETS_AT_REST. The public
 * development key is used only in development and test; anywhere else a
 * missing key fails the boot, whatever env validation did or did not catch.
 */
const build = (config: Record<string, unknown>): MfaService =>
  new MfaService(
    {} as UsersService,
    {} as ReauthenticationService,
    new ConfigService(config),
    {} as Connection,
  );

/** ConfigService falls back to process.env for a name the config lacks: clear what these cases decide. */
const ENV_NAMES = [
  'NODE_ENV',
  'MFA_ENCRYPTION_KEY',
  'MFA_ENCRYPTION_KEY_PREVIOUS',
  'MFA_SECRETS_AT_REST',
];

describe('MfaService configuration', () => {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const name of ENV_NAMES) {
      saved[name] = process.env[name];
      delete process.env[name];
    }
  });
  afterEach(() => {
    for (const name of ENV_NAMES) {
      if (saved[name] === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = saved[name];
      }
    }
  });

  it.each(['production', 'staging', undefined])(
    'NODE_ENV %p without MFA_ENCRYPTION_KEY: refuses to start, naming the variable',
    nodeEnv => {
      expect(() => build(nodeEnv === undefined ? {} : { NODE_ENV: nodeEnv })).toThrow(
        /^MFA_ENCRYPTION_KEY is not set/,
      );
    },
  );

  it.each(['development', 'test'])(
    'NODE_ENV %s without a key: starts on the development key',
    nodeEnv => {
      expect(() => build({ NODE_ENV: nodeEnv })).not.toThrow();
    },
  );

  it('production with a key: starts', () => {
    expect(() =>
      build({ NODE_ENV: 'production', MFA_ENCRYPTION_KEY: randomBytes(32).toString('base64') }),
    ).not.toThrow();
  });

  it.each(['production', 'staging'])(
    'NODE_ENV %s with MFA_ENCRYPTION_KEY set to the public development key: refuses to start',
    nodeEnv => {
      expect(() => build({ NODE_ENV: nodeEnv, MFA_ENCRYPTION_KEY: MFA_DEVELOPMENT_KEY })).toThrow(
        /^MFA_ENCRYPTION_KEY is the public development key/,
      );
    },
  );

  it('test with the development key set explicitly: starts', () => {
    expect(() =>
      build({ NODE_ENV: 'test', MFA_ENCRYPTION_KEY: MFA_DEVELOPMENT_KEY }),
    ).not.toThrow();
  });

  it('setting on, but the reader marker cannot be recorded at boot: boots, and writes the legacy form', async () => {
    let stored: string | null = null;
    const users = {
      findMfaAccount: async () => {
        const account = await Promise.resolve({ email: 'a@example.com', mfaSettings: {} });
        return account;
      },
      startTotpSetup: async (_id: string, _expected: unknown, secret: string) => {
        stored = secret;
        const started = await Promise.resolve(true);
        return started;
      },
    } as unknown as UsersService;
    const tokens = {
      sessionAuthTime: async () => {
        const at = await Promise.resolve(new Date());
        return at;
      },
    } as unknown as TokenService;
    // An account without a password: re-authentication reads its sign-in time, never Redis.
    const reauthentication = new ReauthenticationService(
      users,
      tokens,
      {} as RedisService,
      {} as EmailService,
    );
    const service = new MfaService(
      users,
      reauthentication,
      new ConfigService({ NODE_ENV: 'test', MFA_SECRETS_AT_REST: true }),
      { db: undefined } as unknown as Connection,
    );

    await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();
    const setup = await service.startSetup('65a000000000000000000001', 'session', undefined);

    expect(stored).toBe(setup.manualEntryKey);
  });

  it('a MFA_SECRETS_AT_REST that is neither true nor false refuses to start', () => {
    expect(() => build({ NODE_ENV: 'test', MFA_SECRETS_AT_REST: 'yes' })).toThrow(
      /^MFA_SECRETS_AT_REST must be "true" or "false"/,
    );
  });
});
