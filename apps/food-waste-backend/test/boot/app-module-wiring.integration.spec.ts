/**
 * AppModule's dependency graph, resolved by Nest itself.
 *
 * Every other spec builds its classes with `new` or a hand-listed
 * TestingModule, so none of them notices a module that stops exporting a
 * provider another module injects, or an import left out: that compiles,
 * passes every suite and fails only when the process starts. Here
 * `Test.createTestingModule({ imports: [AppModule] }).compile()` instantiates
 * every provider of the real graph, and Nest's resolver is the oracle: a
 * missing export or import fails `compile()` with Nest's own
 * "can't resolve dependencies" error. (CI also starts the built API in
 * scripts/ci/boot-smoke.sh; this one runs in `test:db`, locally, in seconds.)
 *
 * Only `compile()`: no lifecycle hook runs, so no cron is registered, no Bull
 * processor attaches, no gateway listens and no listener subscribes. Building
 * the graph does open the real MongoDB, Redis and Bull connections, which is
 * why it lives in the real-database suite; `close()` shuts them down.
 *
 * Isolation:
 * - ConfigModule reads `.env` from the working directory when AppModule is
 *   imported. The developer's `.env` holds live credentials (Resend, Konnect,
 *   Firebase, Sentry), so the suite moves to an empty temporary directory and
 *   imports AppModule only after that: no `.env` is read, on any machine.
 * - Every external credential is a placeholder, and the keys that would turn
 *   an external client on (Firebase, Sentry, Twilio) are removed.
 *   Building the graph calls none of those services; nothing is overridden.
 * - Mongoose builds every schema's indexes outside production, so the graph
 *   gets its own database, the builds are awaited before closing, and the
 *   database is dropped afterwards.
 * - Bull does not close the Redis connections `createBullClientFactory` hands
 *   it; the suite records every ioredis client and closes them (see beforeAll).
 *
 *   pnpm --filter @foodwaste/backend test:db:local test/boot
 */

import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getConnectionToken } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Redis } from 'ioredis';
import mongoose, { type Connection } from 'mongoose';

import { requireMongoTestUri } from '../helpers/mongo-test-uri';

const TEST_DB = `app_module_wiring_${process.pid}_${Date.now()}`;

/** Keys that would switch an external client on. None may reach the graph. */
const EXTERNAL_SWITCHES = [
  'SENTRY_DSN',
  'FIREBASE_SERVICE_ACCOUNT',
  'FIREBASE_SERVICE_ACCOUNT_PATH',
  'FIREBASE_PROJECT_ID',
  'SMS_ENABLED',
  'TWILIO_ACCOUNT_SID',
  'TWILIO_AUTH_TOKEN',
  'TWILIO_PHONE_NUMBER',
] as const;

/** MONGO_TEST_URI re-pointed at TEST_DB; credentials stay where they were. */
function graphDatabaseUri(): string {
  const uri = new URL(requireMongoTestUri());
  if (uri.username !== '' && !uri.searchParams.has('authSource')) {
    uri.searchParams.set('authSource', uri.pathname.slice(1) || 'admin');
  }
  uri.pathname = `/${TEST_DB}`;
  return uri.toString();
}

function placeholderSecret(): string {
  return randomBytes(32).toString('hex');
}

describe('AppModule dependency graph (real MongoDB and Redis)', () => {
  const savedEnv = { ...process.env };
  const savedCwd = process.cwd();
  let workDir: string | undefined;
  let moduleRef: TestingModule | undefined;
  const redisClients = new Set<Redis>();

  beforeAll(async () => {
    workDir = mkdtempSync(join(tmpdir(), 'wfa-app-module-'));
    process.chdir(workDir);

    for (const key of EXTERNAL_SWITCHES) {
      delete process.env[key];
    }
    Object.assign(process.env, {
      NODE_ENV: 'test',
      PROCESS_ROLE: 'api',
      DATABASE_URL: graphDatabaseUri(),
      JWT_SECRET: placeholderSecret(),
      JWT_REFRESH_SECRET: placeholderSecret(),
      BACKEND_URL: 'http://127.0.0.1:3999',
      FRONTEND_URL: 'http://127.0.0.1:3001',
      RESEND_API_KEY: 're_placeholder',
      EMAIL_FROM_ADDRESS: 'noreply@example.com',
      GOOGLE_PLACES_API_KEY: 'placeholder',
      GEOAPIFY_API_KEY: 'placeholder',
      RECAPTCHA_SECRET_KEY: 'placeholder',
      KONNECT_API_KEY: 'placeholder',
      KONNECT_WALLET_ID: 'placeholder',
      SUPABASE_URL: 'https://placeholder.example.com',
      SUPABASE_SERVICE_ROLE_KEY: 'placeholder',
      // REDIS_HOST / REDIS_PORT / REDIS_PASSWORD come from the runner
      // (test-db-local.sh locally, the integration job in CI).
    });

    // Record every ioredis client the graph opens (the throttler's storage and
    // Bull's). Bull never closes a connection handed to it through
    // `createClient`, and createBullClientFactory has no close of its own; and
    // a graph that fails to compile leaves no moduleRef to close. Either way
    // the process would never exit, so afterAll closes what is recorded here.
    const { default: IORedis } = await import('ioredis');
    const realConnect = IORedis.prototype.connect;
    jest.spyOn(IORedis.prototype, 'connect').mockImplementation(async function (
      this: Redis,
      ...args: Parameters<Redis['connect']>
    ) {
      redisClients.add(this);
      await realConnect.apply(this, args);
    });

    // After the env and the working directory are set: importing AppModule
    // runs ConfigModule.forRoot, which reads both.
    const { AppModule } = await import('../../src/app.module');

    const started = Date.now();
    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();

    // Index builds start as each model is created; let them finish before
    // anything closes the connection under them.
    const connection = moduleRef.get<Connection>(getConnectionToken());
    await Promise.all(
      connection.modelNames().map(async name => {
        await connection.model(name).init();
      }),
    );
    process.stdout.write(`AppModule graph compiled in ${Date.now() - started} ms\n`);
  }, 120_000);

  afterAll(async () => {
    try {
      // Closes Mongo, the throttler's Redis and every Bull queue.
      await moduleRef?.close();
    } finally {
      try {
        // Also after a failed compile, which has no moduleRef: every recorded
        // Redis client, the graph's Mongo connection and its database.
        for (const client of redisClients) {
          client.disconnect();
        }
        // Only the graph opens connections in this file.
        await Promise.all(
          mongoose.connections.map(async c => {
            await c.close();
          }),
        );
        const dropper = await mongoose.createConnection(graphDatabaseUri()).asPromise();
        await dropper.dropDatabase();
        await dropper.close();
      } finally {
        jest.restoreAllMocks();
        process.chdir(savedCwd);
        if (workDir !== undefined) {
          rmSync(workDir, { recursive: true, force: true });
        }
        for (const key of Object.keys(process.env)) {
          if (!(key in savedEnv)) {
            delete process.env[key];
          }
        }
        Object.assign(process.env, savedEnv);
      }
    }
  }, 60_000);

  it('resolves PrizeClaimService (LoyaltyModule) with VotingModule exporting SeasonStandingsService', async () => {
    const { PrizeClaimService } = await import('../../src/loyalty/services/prize-claim.service');

    expect(moduleRef?.get(PrizeClaimService)).toBeInstanceOf(PrizeClaimService);
  });

  it('serves the prize picture upload from VotingModule, its size cut built with the storage service', async () => {
    const { PrizeImageAdminController } =
      await import('../../src/voting/prize-image-admin.controller');
    const { PrizeImageUploadInterceptor } =
      await import('../../src/voting/prize-image-upload.interceptor');
    const { SupabaseStorageService } =
      await import('../../src/common/services/supabase-storage.service');
    const { VotingModule } = await import('../../src/voting/voting.module');

    const controller = moduleRef?.select(VotingModule).get(PrizeImageAdminController);
    expect(controller).toBeInstanceOf(PrizeImageAdminController);
    const interceptor = moduleRef
      ?.select(VotingModule)
      .get(PrizeImageUploadInterceptor, { strict: true });
    expect(interceptor).toBeInstanceOf(PrizeImageUploadInterceptor);
    expect(Reflect.get(interceptor as object, 'storage')).toBeInstanceOf(SupabaseStorageService);
  });

  it('resolves OfferManagementService (AdminModule) with the one OffersService OffersModule exports', async () => {
    const { OfferManagementService } =
      await import('../../src/admin/services/offer-management.service');
    const { OffersService } = await import('../../src/offers/offers.service');

    const offerManagement = moduleRef?.get(OfferManagementService);
    expect(offerManagement).toBeInstanceOf(OfferManagementService);
    // The singleton, not a second copy from a provider listed again in AdminModule.
    expect(Reflect.get(offerManagement as object, 'offersService')).toBe(
      moduleRef?.get(OffersService),
    );
  });

  it('resolves the global EventBusService', async () => {
    const { EventBusService } =
      await import('../../src/common/services/event-bus/event-bus.service');

    expect(moduleRef?.get(EventBusService)).toBeInstanceOf(EventBusService);
  });
});
