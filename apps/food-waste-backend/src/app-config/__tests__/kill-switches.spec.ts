import { Controller, INestApplication, Logger, Post, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';

import { assertFetchContract } from '../../../test/helpers/api-contract';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { SignupOpenGuard } from '../../common/guards/signup-open.guard';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { AppConfigController } from '../app-config.controller';
import { isKillSwitchOn, KillSwitch, type KillSwitchKey } from '../feature-flags';
import { signupRefusal } from '../signup-policy';

/**
 * The kill switches: on unless turned off, read on every call, and reported to
 * the apps by `GET /config/features` exactly as the server enforces them.
 * Where each one is enforced is `kill-switch-sites.spec.ts`; the real sign-up
 * paths are `kill-switches.integration.spec.ts`.
 */

const SWITCHES = Object.values(KillSwitch);

/** The variables as Render sets them: a string per key, or absent. */
let env: Record<string, string | undefined> = {};
const config = {
  get: (key: string, fallback?: unknown) => (key in env ? env[key] : fallback),
} as unknown as ConfigService;

describe('isKillSwitchOn', () => {
  beforeEach(() => {
    env = {};
  });

  describe.each(SWITCHES)('%s', (key: KillSwitchKey) => {
    it.each([
      ['absent', undefined],
      ['empty', ''],
      ['blank', '   '],
      ['"true"', 'true'],
      ['"TRUE"', 'TRUE'],
      ['" true "', ' true '],
    ])('is on when %s', (_label, value) => {
      if (value !== undefined) {
        env[key] = value;
      }
      expect(isKillSwitchOn(config, key)).toBe(true);
    });

    it.each([
      ['"false"', 'false'],
      ['"False"', 'False'],
      ['" false "', ' false '],
      ['a typo', 'flase'],
      ['"0"', '0'],
      ['"off"', 'off'],
    ])('is off when %s', (_label, value) => {
      env[key] = value;
      expect(isKillSwitchOn(config, key)).toBe(false);
    });

    it('turns one switch off without touching the others', () => {
      env[key] = 'false';
      for (const other of SWITCHES.filter(s => s !== key)) {
        expect(isKillSwitchOn(config, other)).toBe(true);
      }
    });
  });

  it('reads the value on every call (flipped during an incident)', () => {
    expect(isKillSwitchOn(config, KillSwitch.DELIVERY_ORDERS)).toBe(true);
    env[KillSwitch.DELIVERY_ORDERS] = 'false';
    expect(isKillSwitchOn(config, KillSwitch.DELIVERY_ORDERS)).toBe(false);
    env[KillSwitch.DELIVERY_ORDERS] = 'true';
    expect(isKillSwitchOn(config, KillSwitch.DELIVERY_ORDERS)).toBe(true);
  });

  it('warns once per unreadable value, and never for "true" or "false"', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      env[KillSwitch.NEW_SIGNUPS] = 'nope-once';
      isKillSwitchOn(config, KillSwitch.NEW_SIGNUPS);
      isKillSwitchOn(config, KillSwitch.NEW_SIGNUPS);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain('FEATURE_NEW_SIGNUPS');

      env[KillSwitch.NEW_SIGNUPS] = 'false';
      isKillSwitchOn(config, KillSwitch.NEW_SIGNUPS);
      env[KillSwitch.NEW_SIGNUPS] = 'true';
      isKillSwitchOn(config, KillSwitch.NEW_SIGNUPS);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('signupRefusal', () => {
  beforeEach(() => {
    env = {};
  });

  it.each([
    // [FEATURE_NEW_SIGNUPS, FEATURE_GOOGLE_SIGNUP, email, google]
    [undefined, undefined, null, null],
    ['true', 'true', null, null],
    ['false', undefined, 'SIGNUPS_PAUSED', 'SIGNUPS_PAUSED'],
    ['false', 'false', 'SIGNUPS_PAUSED', 'SIGNUPS_PAUSED'],
    [undefined, 'false', null, 'GOOGLE_SIGNUP_UNAVAILABLE'],
    ['true', 'false', null, 'GOOGLE_SIGNUP_UNAVAILABLE'],
  ])('new sign-ups %j, Google sign-up %j: email %j, Google %j', (all, google, email, viaGoogle) => {
    if (all !== undefined) {
      env[KillSwitch.NEW_SIGNUPS] = all;
    }
    if (google !== undefined) {
      env[KillSwitch.GOOGLE_SIGNUP] = google;
    }

    expect(signupRefusal(config, 'email')).toBe(email);
    expect(signupRefusal(config, 'google')).toBe(viaGoogle);
  });

  it('never depends on FEATURE_GOOGLE_SIGN_IN (sign-in and sign-up are separate switches)', () => {
    env[KillSwitch.GOOGLE_SIGN_IN] = 'false';
    expect(signupRefusal(config, 'email')).toBeNull();
    expect(signupRefusal(config, 'google')).toBeNull();
  });
});

@Controller('probe')
class SignupProbeController {
  @Post()
  @UseGuards(SignupOpenGuard)
  probe(): { message: string; data: { ok: true } } {
    return { message: 'ok', data: { ok: true } };
  }
}

describe('over HTTP', () => {
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AppConfigController, SignupProbeController],
      providers: [SignupOpenGuard, { provide: ConfigService, useValue: config }],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    env = {};
  });

  async function features(): Promise<Record<string, unknown>> {
    const res = await fetch(`${base}/config/features`);
    await assertFetchContract('GET', '/config/features', res);
    return ((await res.json()) as { data: Record<string, unknown> }).data;
  }

  it('reports every kill switch on when none is set (a fresh deploy)', async () => {
    expect(await features()).toEqual({
      onlinePayment: false,
      deliveryOrders: true,
      googleSignIn: true,
      googleSignup: true,
      newSignups: true,
    });
  });

  it('reports each switch off as the server enforces it', async () => {
    env = {
      FEATURE_DELIVERY_ORDERS: 'false',
      FEATURE_GOOGLE_SIGN_IN: 'false',
      FEATURE_GOOGLE_SIGNUP: 'false',
    };
    expect(await features()).toMatchObject({
      deliveryOrders: false,
      googleSignIn: false,
      googleSignup: false,
      newSignups: true,
    });
  });

  it('reports Google sign-up off while all sign-ups are off', async () => {
    env = { FEATURE_NEW_SIGNUPS: 'false' };
    expect(await features()).toMatchObject({ googleSignup: false, newSignups: false });
  });

  it('SignupOpenGuard answers 403 SIGNUPS_PAUSED while sign-ups are off, and opens again after', async () => {
    env = { FEATURE_NEW_SIGNUPS: 'false' };
    const refused = await fetch(`${base}/probe`, { method: 'POST' });
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { code: unknown }).code).toBe('SIGNUPS_PAUSED');

    env = {};
    const open = await fetch(`${base}/probe`, { method: 'POST' });
    expect(open.status).toBe(201);
  });

  it('SignupOpenGuard ignores Google sign-up (an email route)', async () => {
    env = { FEATURE_GOOGLE_SIGNUP: 'false' };
    const res = await fetch(`${base}/probe`, { method: 'POST' });
    expect(res.status).toBe(201);
  });
});
