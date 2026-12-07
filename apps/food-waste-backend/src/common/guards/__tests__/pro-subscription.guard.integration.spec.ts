/**
 * `ProSubscriptionGuard` over real HTTP against a real MongoDB: who gets past
 * it, decided on the establishments the request reads and on the plan each
 * one holds now.
 *
 * It used to read `subscriptionTier` alone, of whichever establishment the
 * owner's first match returned: a plan whose paid period ended (the tier stays
 * `pro`) still opened every Pro page, and an owner of a Pro shop and a
 * Standard one got in or not depending on the order MongoDB returned them.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { UserRole } from '@foodwaste/shared';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  UseGuards,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Types } from 'mongoose';

import { LIVE_PRO_PLAN } from '../../../../test/helpers/pro-plan';
import { requireMongoTestUri } from '../../../../test/helpers/mongo-test-uri';
import { SkipProGuard } from '../../decorators/skip-pro-guard.decorator';
import { AllExceptionsFilter } from '../../filters/all-exceptions.filter';
import {
  Establishment,
  EstablishmentSchema,
} from '../../../establishments/schemas/establishment.schema';
import { ProSubscriptionGuard } from '../pro-subscription.guard';

const MONGO_URI = requireMongoTestUri();

interface Caller {
  userId: string;
  role: UserRole;
  assignedEstablishmentId?: string;
}

/** The three places the guarded routes take an establishment from, and one route that opts out. */
@Controller('probe')
@UseGuards(ProSubscriptionGuard)
class ProbeController {
  @Get()
  query(): { in: boolean } {
    return { in: true };
  }

  @Get('free')
  @SkipProGuard()
  free(): { in: boolean } {
    return { in: true };
  }

  @Get(':establishmentId')
  param(@Param('establishmentId') _id: string): { in: boolean } {
    return { in: true };
  }

  @Post()
  @HttpCode(200)
  body(@Body() _body: unknown): { in: boolean } {
    return { in: true };
  }
}

describe('ProSubscriptionGuard (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let app: INestApplication;
  let base: string;
  let caller: Caller | undefined;

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      if (caller) {
        req.user = caller;
      }
      return true;
    },
  };

  const DAY = 24 * 60 * 60 * 1000;
  const ended = new Date(Date.now() - 60_000);
  const later = new Date(Date.now() + 30 * DAY);

  // Plans, one establishment each.
  const plans = {
    live: { ...LIVE_PRO_PLAN },
    endedNotYetSwept: { ...LIVE_PRO_PLAN, subscriptionExpiresAt: ended },
    paidNoEnd: { subscriptionTier: 'pro', subscriptionStatus: 'paid' },
    suspended: { ...LIVE_PRO_PLAN, subscriptionStatus: 'suspended' },
    backOnTrial: { subscriptionTier: 'pro', subscriptionStatus: 'trial', trialEndsAt: later },
    standard: { ...LIVE_PRO_PLAN, subscriptionTier: 'standard' },
    trial: { subscriptionStatus: 'trial', trialEndsAt: later },
  };
  type Plan = keyof typeof plans;
  const owner = Object.fromEntries(
    Object.keys(plans).map(plan => [plan, new Types.ObjectId()]),
  ) as Record<Plan, Types.ObjectId>;
  const shop = Object.fromEntries(
    Object.keys(plans).map(plan => [plan, new Types.ObjectId()]),
  ) as Record<Plan, Types.ObjectId>;

  // One owner with a Pro shop and a Standard one, another with two Pro shops.
  const mixedOwner = new Types.ObjectId();
  const mixedPro = new Types.ObjectId();
  const mixedStandard = new Types.ObjectId();
  const twoProOwner = new Types.ObjectId();
  const twoPro1 = new Types.ObjectId();
  const twoPro2 = new Types.ObjectId();

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `pro_subscription_guard_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    const establishmentModel = connection.model(Establishment.name, EstablishmentSchema);

    const moduleRef = await Test.createTestingModule({
      controllers: [ProbeController],
      providers: [
        ProSubscriptionGuard,
        { provide: getModelToken(Establishment.name), useValue: establishmentModel },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalGuards(signedIn);
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();

    const rows = (Object.keys(plans) as Plan[]).map(plan => ({
      _id: shop[plan],
      ownerId: owner[plan],
      name: plan,
      ...plans[plan],
    }));
    await establishmentModel.collection.insertMany([
      ...rows,
      { _id: mixedPro, ownerId: mixedOwner, name: 'mixed pro', ...LIVE_PRO_PLAN },
      { _id: mixedStandard, ownerId: mixedOwner, name: 'mixed standard', ...plans.standard },
      { _id: twoPro1, ownerId: twoProOwner, name: 'pro 1', ...LIVE_PRO_PLAN },
      { _id: twoPro2, ownerId: twoProOwner, name: 'pro 2', ...LIVE_PRO_PLAN },
    ] as never[]);
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  async function call(
    as: Caller | undefined,
    path = '/probe',
    body?: unknown,
  ): Promise<{ status: number; code?: unknown }> {
    caller = as;
    const res = await fetch(`${base}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      ...(body === undefined
        ? {}
        : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const json = (await res.json()) as Record<string, unknown>;
    return res.status === 200 ? { status: 200 } : { status: res.status, code: json['code'] };
  }

  const IN = { status: 200 };
  const REFUSED = { status: 403, code: 'PRO_PLAN_REQUIRED' };

  const merchant = (id: Types.ObjectId): Caller => ({
    userId: id.toHexString(),
    role: UserRole.MERCHANT,
  });
  const managerOf = (id: Types.ObjectId): Caller => ({
    userId: new Types.ObjectId().toHexString(),
    role: UserRole.LOCATION_MANAGER,
    assignedEstablishmentId: id.toHexString(),
  });

  describe('the plan an establishment holds now', () => {
    it('lets in the owner and the manager of a Pro plan in force', async () => {
      expect(await call(merchant(owner.live))).toEqual(IN);
      expect(await call(managerOf(shop.live))).toEqual(IN);
    });

    it.each([
      ['a paid period that ended, before the scan suspends it', 'endedNotYetSwept'],
      ['a paid period with no end date (the scan treats it as ended)', 'paidNoEnd'],
      ['a suspended plan that kept the Pro tier', 'suspended'],
      ['a Pro tier on a store an admin moved back to a trial', 'backOnTrial'],
      ['a Standard plan, paid and in force', 'standard'],
      ['a trial', 'trial'],
    ] as const)('refuses %s, to its owner and its manager', async (_what, plan) => {
      expect(await call(merchant(owner[plan]))).toEqual(REFUSED);
      expect(await call(managerOf(shop[plan]))).toEqual(REFUSED);
    });

    it('refuses a Pro plan from the instant its period ends', async () => {
      const ownerId = new Types.ObjectId();
      const endsAt = new Date(Date.now() + 1000);
      await connection.model(Establishment.name).collection.insertOne({
        ownerId,
        name: 'ending',
        ...LIVE_PRO_PLAN,
        subscriptionExpiresAt: endsAt,
      });
      expect(await call(merchant(ownerId))).toEqual(IN);

      await new Promise(resolve => setTimeout(resolve, endsAt.getTime() - Date.now() + 50));

      expect(await call(merchant(ownerId))).toEqual(REFUSED);
    });
  });

  describe('the establishments the request reads', () => {
    it('an owner of a Pro shop and a Standard one who names neither reads both: refused', async () => {
      expect(await call(merchant(mixedOwner))).toEqual(REFUSED);
    });

    it('names the Pro one (query, route parameter or body): let in', async () => {
      const as = merchant(mixedOwner);
      expect(await call(as, `/probe?establishmentId=${id(mixedPro)}`)).toEqual(IN);
      expect(await call(as, `/probe/${id(mixedPro)}`)).toEqual(IN);
      expect(await call(as, '/probe', { filters: { establishmentIds: [id(mixedPro)] } })).toEqual(
        IN,
      );
    });

    it('names the Standard one, or both: refused', async () => {
      const as = merchant(mixedOwner);
      expect(await call(as, `/probe?establishmentId=${id(mixedStandard)}`)).toEqual(REFUSED);
      expect(await call(as, `/probe/${id(mixedStandard)}`)).toEqual(REFUSED);
      expect(
        await call(as, '/probe', {
          filters: { establishmentIds: [id(mixedPro), id(mixedStandard)] },
        }),
      ).toEqual(REFUSED);
    });

    it("naming another owner's Pro shop never stands in for the caller's own", async () => {
      // The routes read the caller's own set when nothing named is theirs.
      expect(await call(merchant(mixedOwner), `/probe?establishmentId=${id(twoPro1)}`)).toEqual(
        REFUSED,
      );
      expect(await call(merchant(owner.standard), `/probe/${id(shop.live)}`)).toEqual(REFUSED);
    });

    it('an owner whose every shop is Pro is let in, named or not', async () => {
      const as = merchant(twoProOwner);
      expect(await call(as)).toEqual(IN);
      expect(await call(as, `/probe?establishmentId=${id(twoPro2)}`)).toEqual(IN);
    });

    it('a manager is judged on their own point, whatever they name', async () => {
      expect(
        await call(managerOf(mixedStandard), `/probe?establishmentId=${id(mixedPro)}`),
      ).toEqual(REFUSED);
      expect(await call(managerOf(mixedPro), `/probe/${id(mixedStandard)}`)).toEqual(IN);
    });

    it('a body of another shape names nothing, so both shops are read: refused', async () => {
      const as = merchant(mixedOwner);
      for (const body of [
        [],
        { filters: 'x' },
        { filters: { establishmentIds: [42, { id: id(mixedPro) }] } },
        { establishmentIds: [id(mixedPro)] },
      ]) {
        expect({ body, ...(await call(as, '/probe', body)) }).toEqual({ body, ...REFUSED });
      }
      // A lone id instead of a list still names that shop.
      expect(await call(as, '/probe', { filters: { establishmentIds: id(mixedPro) } })).toEqual(IN);
    });
  });

  describe('who the guard does not judge on a plan', () => {
    it.each([UserRole.ADMIN, UserRole.MODERATOR, UserRole.CONSUMER])('%s passes', async role => {
      expect(await call({ userId: new Types.ObjectId().toHexString(), role })).toEqual(IN);
    });

    it('a merchant who owns nothing, a manager with no point and a driver are refused', async () => {
      expect(await call(merchant(new Types.ObjectId()))).toEqual(REFUSED);
      expect(
        await call({ userId: new Types.ObjectId().toHexString(), role: UserRole.LOCATION_MANAGER }),
      ).toEqual(REFUSED);
      expect(await call({ userId: id(owner.live), role: UserRole.DRIVER })).toEqual(REFUSED);
    });

    it('a manager whose point no longer exists is refused', async () => {
      expect(await call(managerOf(new Types.ObjectId()))).toEqual(REFUSED);
    });

    it('no signed-in user: AUTH_REQUIRED', async () => {
      expect(await call(undefined)).toEqual({ status: 403, code: 'AUTH_REQUIRED' });
    });

    it('a route with @SkipProGuard lets anyone in', async () => {
      expect(await call(merchant(owner.standard), '/probe/free')).toEqual(IN);
    });
  });

  function id(o: Types.ObjectId): string {
    return o.toHexString();
  }
});
