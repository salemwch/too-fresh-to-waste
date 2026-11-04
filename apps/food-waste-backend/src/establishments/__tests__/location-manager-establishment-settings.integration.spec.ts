/**
 * The location manager of a point runs its settings - `PATCH /establishments/:id`
 * and `GET /establishments/:id/stats` - for that point only (owner rule
 * 2026-11-05: every merchant feature on the assigned point). Closing the point
 * (`DELETE /:id`) and its legal identity (`legalDocuments`, as the documents
 * routes) stay the owner's. Over HTTP against a real MongoDB
 * (`test/helpers/location-manager-points.ts`: one owner with Sousse and
 * Monastir, another owner with Nabeul).
 *
 * What was wrong: `assertMayManage` admitted the owner and an administrator
 * only, so the manager of a point got 403 on its own opening hours.
 *
 * Real: EstablishmentsController with the app's validation pipe, filter and
 * envelope; EstablishmentsService.update / getStats / remove on the database.
 * Stand-ins: the JWT guard (`x-test-user`), storage, cache, events.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/establishments/__tests__/location-manager-establishment-settings
 */
import { UserRole } from '@foodwaste/shared';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Collection, Connection, Types } from 'mongoose';

import {
  asUser,
  createPointsFixture,
  accountAuthGuard,
  asAccount,
  createStaleAssignmentFixture,
  httpCall,
  scopeActors,
  seedPoints,
  seedStaleAssignments,
} from '../../../test/helpers/location-manager-points';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { RegexSecurityUtil } from '../../common/utils/regex-security.util';
import { EstablishmentsController } from '../establishments.controller';
import { EstablishmentsService } from '../establishments.service';
import { Establishment, EstablishmentSchema } from '../schemas/establishment.schema';

const MONGO_URI = requireMongoTestUri();

const DESCRIPTION = 'Pain et viennoiseries du jour.';
const SIRET = '1234567A';

describe("a location manager runs their own point's settings - HTTP, real MongoDB", () => {
  let connection: Connection;
  let app: INestApplication;
  let base: string;
  let establishments: Collection;

  const f = createPointsFixture();
  const actors = scopeActors(f);
  const lapsed = createStaleAssignmentFixture();

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `location_manager_establishment_settings_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    const establishmentModel = connection.model(Establishment.name, EstablishmentSchema);
    establishments = establishmentModel.collection;

    const service = Object.create(EstablishmentsService.prototype) as EstablishmentsService;
    Object.assign(service, {
      establishmentModel,
      regexUtil: new RegexSecurityUtil(),
      cacheService: {
        del: jest.fn().mockResolvedValue(undefined),
        delByPrefix: jest.fn().mockResolvedValue(undefined),
        getOrSet: async <T>(_key: string, load: () => Promise<T>): Promise<T> => {
          const value = await load();
          return value;
        },
      },
      eventEmitter: { emit: jest.fn() },
      logger: { log: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() },
    });

    const moduleRef = await Test.createTestingModule({
      controllers: [EstablishmentsController],
      providers: [
        { provide: EstablishmentsService, useValue: service },
        { provide: SupabaseStorageService, useValue: { uploadFiles: jest.fn() } },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(accountAuthGuard(connection))
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  }, 60_000);

  beforeEach(async () => {
    await connection.dropDatabase();
    const pointState = {
      status: 'active',
      isActive: true,
      isDeleted: false,
      description: DESCRIPTION,
      type: 'bakery',
      legalDocuments: { siret: SIRET },
      totalOffers: 3,
      completedOrders: 5,
      averageRating: 4.5,
      totalReviews: 12,
    };
    await seedPoints(connection, f, pointState);
    await seedStaleAssignments(connection, f, lapsed, pointState);
  });

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  const stored = async (id: Types.ObjectId): Promise<Record<string, unknown>> => {
    const doc = await establishments.findOne({ _id: id });
    return doc as unknown as Record<string, unknown>;
  };

  /** Per actor, on Sousse: may they change its settings and read its figures? */
  describe.each([
    ['the manager of Sousse', actors.ownPointManager, true],
    ['the manager of Monastir (same owner)', actors.otherPointManager, false],
    ['an unassigned manager', actors.unassignedManager, false],
    ['the owner', actors.owner, true],
    ['another merchant', actors.otherMerchant, false],
    ['an admin', actors.admin, true],
  ])('on Sousse, as %s', (_who, user, may) => {
    it(may ? 'PATCH /:id changes it' : 'PATCH /:id is refused and nothing is written', async () => {
      const res = await httpCall(base, 'PATCH', `/establishments/${f.sousse}`, user, {
        description: 'Ouvert le dimanche.',
      });

      expect(res.status).toBe(may ? 200 : 403);
      expect((await stored(f.sousse))['description']).toBe(
        may ? 'Ouvert le dimanche.' : DESCRIPTION,
      );
    });

    it(may ? 'GET /:id/stats answers its figures' : 'GET /:id/stats is refused', async () => {
      const res = await httpCall(base, 'GET', `/establishments/${f.sousse}/stats`, user);

      expect(res.status).toBe(may ? 200 : 403);
      if (may) {
        expect(res.body['data']).toEqual({
          totalOffers: 3,
          completedOrders: 5,
          averageRating: 4.5,
          totalReviews: 12,
        });
      } else {
        expect(res.text).not.toContain('completedOrders');
      }
    });
  });

  it("the manager of Sousse cannot close it: DELETE /:id stays the owner's", async () => {
    const res = await httpCall(
      base,
      'DELETE',
      `/establishments/${f.sousse}`,
      actors.ownPointManager,
    );

    expect(res.status).toBe(403);
    expect((await stored(f.sousse))['isDeleted']).toBe(false);
  });

  it("the manager of Sousse cannot rewrite its legal documents through PATCH (the owner's, as the documents routes)", async () => {
    const res = await httpCall(
      base,
      'PATCH',
      `/establishments/${f.sousse}`,
      actors.ownPointManager,
      {
        description: 'Ouvert le dimanche.',
        legalDocuments: { siret: '9999999Z' },
      },
    );

    expect(res.status).toBe(200);
    const doc = await stored(f.sousse);
    expect(doc['description']).toBe('Ouvert le dimanche.');
    expect((doc['legalDocuments'] as Record<string, unknown>)['siret']).toBe(SIRET);
  });

  it('the owner still changes the legal documents through PATCH', async () => {
    const res = await httpCall(base, 'PATCH', `/establishments/${f.sousse}`, actors.owner, {
      legalDocuments: { siret: '7654321B' },
    });

    expect(res.status).toBe(200);
    const doc = await stored(f.sousse);
    expect((doc['legalDocuments'] as Record<string, unknown>)['siret']).toBe('7654321B');
  });

  it("the manager of Sousse cannot change another company's point (Nabeul)", async () => {
    const res = await httpCall(
      base,
      'PATCH',
      `/establishments/${f.nabeul}`,
      actors.ownPointManager,
      {
        description: 'Ouvert le dimanche.',
      },
    );

    expect(res.status).toBe(403);
    expect((await stored(f.nabeul))['description']).toBe(DESCRIPTION);
  });

  // A user whose role changed from location manager keeps the stored
  // assignment, and the token carries it for any role: only the role grants.
  it.each([
    ['a merchant', UserRole.MERCHANT],
    ['a consumer', UserRole.CONSUMER],
  ])('%s whose account still names Sousse is not its manager: refused', async (_who, role) => {
    const res = await httpCall(
      base,
      'PATCH',
      `/establishments/${f.sousse}`,
      asUser(f.otherMerchant, role, f.sousse),
      { description: 'Ouvert le dimanche.' },
    );

    expect(res.status).toBe(403);
    expect((await stored(f.sousse))['description']).toBe(DESCRIPTION);
  });

  // ─── An assignment that no longer holds ───────────────────────────────────

  /**
   * Resolved from the user row on every request (`accountAuthGuard`, the
   * JwtStrategy path): a manager whose point moved to another company has no
   * point any more; a paused point is still theirs. A closed point is not
   * found for anyone (404), its manager included.
   */
  describe('a manager whose assignment no longer holds', () => {
    const patch = { description: 'Ouvert le dimanche.' };

    it('the manager of a point moved to another company (Nabeul) cannot change it', async () => {
      const res = await httpCall(
        base,
        'PATCH',
        `/establishments/${f.nabeul}`,
        asAccount(lapsed.movedPointManager),
        patch,
      );

      expect(res.status).toBe(403);
      expect((await stored(f.nabeul))['description']).toBe(DESCRIPTION);
    });

    it('the manager of a closed point cannot change it', async () => {
      const res = await httpCall(
        base,
        'PATCH',
        `/establishments/${lapsed.closedPoint}`,
        asAccount(lapsed.closedPointManager),
        patch,
      );

      expect(res.status).toBe(404);
      expect((await stored(lapsed.closedPoint))['description']).toBe(DESCRIPTION);
    });

    it('the manager of a paused point still changes its settings', async () => {
      const res = await httpCall(
        base,
        'PATCH',
        `/establishments/${lapsed.pausedPoint}`,
        asAccount(lapsed.pausedPointManager),
        patch,
      );

      expect(res.status).toBe(200);
      expect((await stored(lapsed.pausedPoint))['description']).toBe(patch.description);
    });
  });
});
