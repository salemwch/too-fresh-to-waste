import { Controller, Get, INestApplication, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';

import { assertFetchContract } from '../../../test/helpers/api-contract';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { AppVersionGuard } from '../../common/guards/app-version.guard';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { envValidationSchema } from '../../config/env.validation';
import { AppConfigController } from '../app-config.controller';

/**
 * The build policy over HTTP: what `GET /config/app-version` tells an app, and
 * what `AppVersionGuard` does with the request that app then sends, read from
 * one `MIN_ANDROID_VERSION_CODE`.
 *
 * Production, 2026-11-07: every build ever shipped sent `X-App-Version: 1.0.0`
 * from its `.env`, so the old text minimum could not tell one build from
 * another. The minimum is now the Play versionCode in `X-App-Build`, and a
 * build from before that sends none. The real guarded routes (confirm-pickup,
 * deliver) are covered against MongoDB in `order-handover-code.integration`.
 */

@Controller('probe')
class ProbeController {
  @Get()
  @UseGuards(AppVersionGuard)
  probe(): { message: string; data: { ok: true } } {
    return { message: 'ok', data: { ok: true } };
  }
}

type Headers = Record<string, string>;

const MOBILE = { 'x-platform': 'mobile' };
/** What every build before 2026-11-07 sends. */
const PRE_CHANGE_BUILD = { ...MOBILE, 'x-app-version': '1.0.0' };
const build = (code: string): Headers => ({
  ...PRE_CHANGE_BUILD,
  'x-app-build': code,
  'x-app-os': 'android',
});

describe('Android build policy', () => {
  let app: INestApplication;
  let base: string;
  let minimum: string | undefined;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AppConfigController, ProbeController],
      providers: [
        AppVersionGuard,
        // The variable as Render sets it: a string, or absent.
        {
          provide: ConfigService,
          useValue: {
            get: (key: string, fallback?: unknown) =>
              key === 'MIN_ANDROID_VERSION_CODE' ? minimum : fallback,
          },
        },
      ],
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

  async function probe(
    headers: Headers,
  ): Promise<{ status: number; code: unknown; body: Record<string, unknown> }> {
    const res = await fetch(`${base}/probe`, { headers });
    const body = (await res.json()) as Record<string, unknown>;
    return { status: res.status, code: body['code'], body };
  }

  async function versionConfig(): Promise<Record<string, unknown>> {
    const res = await fetch(`${base}/config/app-version`);
    await assertFetchContract('GET', '/config/app-version', res);
    return ((await res.json()) as { data: Record<string, unknown> }).data;
  }

  describe('no minimum set (variable absent)', () => {
    beforeAll(() => {
      minimum = undefined;
    });

    it('tells every app there is no minimum, in both the new and the legacy fields', async () => {
      expect(await versionConfig()).toMatchObject({
        minVersionCode: 0,
        minVersion: '0.0.0',
        latestVersion: '0.0.0',
      });
    });

    it('serves a build from before the change, so shipping this locks nobody out', async () => {
      expect((await probe(PRE_CHANGE_BUILD)).status).toBe(200);
    });

    it('still refuses a mobile request that carries no version at all, as before', async () => {
      expect(await probe(MOBILE)).toMatchObject({ status: 400, code: 'APP_UPDATE_REQUIRED' });
    });

    it('lets a request that is not from the mobile app through untouched', async () => {
      expect((await probe({})).status).toBe(200);
    });
  });

  describe('minimum build 40', () => {
    beforeAll(() => {
      minimum = '40';
    });

    it('tells new builds 40, and old builds a name above the 1.0.0 they all report', async () => {
      expect(await versionConfig()).toMatchObject({
        minVersionCode: 40,
        minVersion: '1.0.1',
        latestVersion: '1.0.1',
      });
    });

    it.each([
      ['one below', '39', 426],
      ['exactly at it', '40', 200],
      ['above it', '41', 200],
    ])('build %s the minimum (%s) answers %i', async (_, code, status) => {
      const res = await probe(build(code));
      expect(res.status).toBe(status);
      if (status === 426) {
        expect(res.code).toBe('APP_UPDATE_REQUIRED');
        expect(res.body['details']).toMatchObject({ minVersionCode: 40 });
      }
    });

    it('refuses a build from before the change: it has no build number, so it is 0', async () => {
      expect(await probe(PRE_CHANGE_BUILD)).toMatchObject({
        status: 426,
        code: 'APP_UPDATE_REQUIRED',
      });
    });

    it.each(['abc', '40abc', '040', '-41', '4.1', '', '99999999999'])(
      'reads a build header it cannot parse (%p) as no build, not as a number in it',
      async code => {
        expect((await probe(build(code))).status).toBe(426);
      },
    );

    it('does not hold an iOS build to the Android minimum', async () => {
      expect((await probe({ ...PRE_CHANGE_BUILD, 'x-app-os': 'ios' })).status).toBe(200);
    });

    it('ignores the version name: a high name with a low build is still refused', async () => {
      expect((await probe({ ...build('39'), 'x-app-version': '99.0.0' })).status).toBe(426);
    });
  });

  describe('a value the API cannot use', () => {
    beforeAll(() => {
      minimum = 'soon';
    });

    it('is read as no minimum by the policy (the schema refuses it at boot)', async () => {
      expect((await versionConfig())['minVersionCode']).toBe(0);
      expect((await probe(PRE_CHANGE_BUILD)).status).toBe(200);
    });
  });
});

describe('MIN_ANDROID_VERSION_CODE in the boot schema', () => {
  const schema = envValidationSchema.extract('MIN_ANDROID_VERSION_CODE');

  it.each([
    [undefined, 0],
    ['', 0],
    ['0', 0],
    ['40', 40],
    ['2100000000', 2100000000],
  ])('accepts %p as %p', (raw, expected) => {
    const { value, error } = schema.validate(raw);
    expect(error).toBeUndefined();
    expect(value).toBe(expected);
  });

  it.each(['soon', '-1', '4.5', '2100000001'])(
    'refuses %p, so the API does not start on it',
    raw => {
      expect(schema.validate(raw).error).toBeDefined();
    },
  );
});
