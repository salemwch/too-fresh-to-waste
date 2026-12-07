/**
 * The real controllers' page, limit and days parameters over HTTP: one route
 * per module, through the production filter and global ValidationPipe.
 *
 * Before: `ParseIntPipe` took 0 and negatives, `Number(...)` / `+value` let
 * NaN through (`$limit: NaN`, an Invalid Date, a 500), `limit=0` meant "no
 * limit" to MongoDB, and the hand-parsed ones answered nonsense with a default.
 * Now `@PageQuery()` / `@LimitQuery()` / `@DaysQuery()`: 400 for anything that
 * is not a whole number from 1, the route's default when absent, and a page
 * size above the route's cap answered with the cap.
 *
 * What is real: the controller class, its route, its parameter decorators and
 * pipes, the global pipe and filter. What is not: guards (each is replaced by
 * one that lets an admin through) and every collaborator, which is a recorder
 * that returns an inert value. What reaches the service is read from the
 * recorder; the query semantics of each value are the services' own specs.
 */

import { type INestApplication, type Type } from '@nestjs/common';
import { GUARDS_METADATA, INTERCEPTORS_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { UserRole } from '@foodwaste/shared';

import { PaymentManagementController } from '../../src/admin/controllers/payment-management.controller';
import { UserManagementController } from '../../src/admin/controllers/user-management.controller';
import { AdminAuthController } from '../../src/auth/admin-auth.controller';
import { MonthlyBagGoalAdminController } from '../../src/community-goal/community-goal-admin.controller';
import { EstablishmentsController } from '../../src/establishments/establishments.controller';
import { InventoryController } from '../../src/inventory/inventory.controller';
import { LeaderboardController } from '../../src/leaderboard/leaderboard.controller';
import { LoyaltyController } from '../../src/loyalty/loyalty.controller';
import { ModerationLogController } from '../../src/moderation/controllers/moderation-log.controller';
import { OffersController } from '../../src/offers/offers.controller';
import { OrdersController } from '../../src/orders/order.controller';
import { OrganizationsController } from '../../src/organizations/organizations.controller';
import { ReviewsController } from '../../src/reviews/reviews.controller';
import { UsersController } from '../../src/users/user.controller';
import { VotingAdminController } from '../../src/voting/voting-admin.controller';
import { EN } from '../../src/common/errors/catalog/en';
import { createAppValidationPipe } from '../../src/common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../src/common/filters/all-exceptions.filter';

const USER_ID = '6a7cc8351442e84477d1aea1';
const TARGET_ID = '6a7cc8351442e84477d1aea2';

interface Call {
  method: string;
  args: unknown[];
}

/**
 * Every collaborator: any property is a function, any call is recorded and
 * returns another recorder, so chains (`model.find().skip().limit().exec()`)
 * and awaits work and the route answers. Never a thenable, never a lifecycle
 * hook, and it reads as 0 where a number is needed.
 */
function recorder(calls: Call[]): unknown {
  const make = (): unknown =>
    new Proxy(() => undefined, {
      get: (_target, prop) => {
        // Not a thenable, not an Observable (Nest would wait on `subscribe`), no lifecycle hook.
        if (
          prop === 'then' ||
          prop === 'subscribe' ||
          prop === 'onModuleInit' ||
          prop === 'onModuleDestroy'
        ) {
          return undefined;
        }
        if (prop === Symbol.toPrimitive) {
          return () => 0;
        }
        if (prop === Symbol.iterator) {
          return function* empty() {
            /* nothing */
          };
        }
        if (prop === 'toJSON') {
          return () => null;
        }
        return new Proxy(() => undefined, {
          apply: (_fn, _this, args: unknown[]) => {
            calls.push({ method: String(prop), args });
            return make();
          },
          get: (_fn, inner) =>
            inner === 'then' ? undefined : (make() as Record<PropertyKey, unknown>)[inner],
        });
      },
    });
  return make();
}

/** Lets an admin through and sets the user every route reads. */
const allowAdmin = {
  canActivate: (context: {
    switchToHttp: () => { getRequest: () => Record<string, unknown> };
  }): boolean => {
    context.switchToHttp().getRequest()['user'] = {
      userId: USER_ID,
      id: USER_ID,
      email: 'admin@example.test',
      role: UserRole.ADMIN,
    };
    return true;
  },
};

const passThrough = {
  intercept: (_context: unknown, next: { handle: () => unknown }): unknown => next.handle(),
};

/** Every guard and interceptor class named on the controller and its methods. */
function enhancersOf(controller: Type, key: string): Type[] {
  const found = new Set<Type>();
  const prototype = controller.prototype as Record<string, unknown>;
  const targets: object[] = [
    controller,
    ...Object.getOwnPropertyNames(prototype)
      .map(name => prototype[name])
      .filter((member): member is object => typeof member === 'function'),
  ];
  for (const target of targets) {
    const list = (Reflect.getMetadata(key, target) ?? []) as unknown[];
    for (const item of list) {
      if (typeof item === 'function') {
        found.add(item as Type);
      }
    }
  }
  return [...found];
}

async function mount(
  controller: Type,
  calls: Call[],
  override: (token: unknown) => unknown = () => undefined,
): Promise<{ app: INestApplication; base: string }> {
  let builder = Test.createTestingModule({ controllers: [controller] }).useMocker(
    token => override(token) ?? recorder(calls),
  );
  for (const guard of enhancersOf(controller, GUARDS_METADATA)) {
    builder = builder.overrideGuard(guard).useValue(allowAdmin);
  }
  for (const interceptor of enhancersOf(controller, INTERCEPTORS_METADATA)) {
    builder = builder.overrideInterceptor(interceptor).useValue(passThrough);
  }
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication({ logger: false });
  app.useGlobalFilters(new AllExceptionsFilter());
  app.useGlobalPipes(createAppValidationPipe());
  await app.listen(0);
  const base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  return { app, base };
}

interface RouteCase {
  module: string;
  controller: Type;
  path: string;
  /** The recorded call that receives the values, and how to read them from its arguments. */
  method: string;
  read: (args: unknown[]) => { page?: unknown; limit?: unknown };
  defaults: { page?: number; limit: number };
  max: number;
}

const ROUTES: RouteCase[] = [
  {
    module: 'admin',
    controller: PaymentManagementController,
    path: '/admin/payments/payouts',
    method: 'getPayoutSummaries',
    read: ([page, limit]) => ({ page, limit }),
    defaults: { page: 1, limit: 20 },
    max: 100,
  },
  {
    module: 'auth',
    controller: AdminAuthController,
    path: '/auth/admin/locked-accounts',
    method: 'limit',
    read: ([limit]) => ({ limit }),
    defaults: { limit: 20 },
    max: 100,
  },
  {
    module: 'community-goal',
    controller: MonthlyBagGoalAdminController,
    path: '/admin/community-goal/history',
    method: 'getHistory',
    read: ([page, limit]) => ({ page, limit }),
    defaults: { page: 1, limit: 20 },
    max: 100,
  },
  {
    module: 'establishments',
    controller: EstablishmentsController,
    path: '/establishments',
    method: 'findAll',
    read: ([page, limit]) => ({ page, limit }),
    defaults: { page: 1, limit: 10 },
    max: 100,
  },
  {
    module: 'leaderboard',
    controller: LeaderboardController,
    path: '/leaderboard',
    method: 'getLeaderboard',
    read: ([limit]) => ({ limit }),
    defaults: { limit: 50 },
    max: 100,
  },
  {
    module: 'loyalty',
    controller: LoyaltyController,
    path: '/loyalty/leaderboard',
    method: 'getLeaderboard',
    read: ([, limit]) => ({ limit }),
    defaults: { limit: 50 },
    max: 100,
  },
  {
    module: 'moderation',
    controller: ModerationLogController,
    path: `/moderation/logs/user/${TARGET_ID}/history`,
    method: 'getUserModerationHistory',
    read: ([, limit]) => ({ limit }),
    defaults: { limit: 10 },
    max: 50,
  },
  {
    module: 'offers',
    controller: OffersController,
    path: '/offers',
    method: 'findAll',
    read: ([page, limit]) => ({ page, limit }),
    defaults: { page: 1, limit: 12 },
    max: 100,
  },
  {
    module: 'orders',
    controller: OrdersController,
    path: '/orders/my-orders',
    method: 'findByCustomer',
    read: ([, page, limit]) => ({ page, limit }),
    defaults: { page: 1, limit: 10 },
    max: 50,
  },
  {
    module: 'organizations',
    controller: OrganizationsController,
    path: '/organizations',
    method: 'findAll',
    read: ([page, limit]) => ({ page, limit }),
    defaults: { page: 1, limit: 10 },
    max: 100,
  },
  {
    module: 'reviews',
    controller: ReviewsController,
    path: '/reviews/my-reviews',
    method: 'findAll',
    read: ([query]) => query as { page: unknown; limit: unknown },
    defaults: { page: 1, limit: 10 },
    max: 100,
  },
  {
    module: 'users',
    controller: UsersController,
    path: '/users',
    method: 'findAll',
    read: ([page, limit]) => ({ page, limit }),
    defaults: { page: 1, limit: 10 },
    max: 100,
  },
  {
    module: 'voting',
    controller: VotingAdminController,
    path: '/voting/admin/cycles',
    method: 'listCycles',
    read: ([page, limit]) => ({ page, limit }),
    defaults: { page: 1, limit: 10 },
    max: 100,
  },
];

/** Values no route may take as a page or a page size. */
const REFUSED = ['', '0', '-1', 'abc', '1.5', '1e1', '0x10', ' 2', 'NaN'];

describe.each(ROUTES)('$module: GET $path', route => {
  const calls: Call[] = [];
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    ({ app, base } = await mount(route.controller, calls));
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    calls.length = 0;
  });

  const get = async (query: string) => {
    const res = await fetch(`${base}${route.path}${query}`);
    const text = await res.text();
    return { status: res.status, json: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
  };

  const received = () => {
    const call = calls.find(c => c.method === route.method);
    if (!call) {
      throw new Error(`${route.method} was never called: ${calls.map(c => c.method).join(', ')}`);
    }
    return route.read(call.args);
  };

  it('uses the route default when nothing is given', async () => {
    const { status } = await get('');

    expect(status).toBe(200);
    expect(received()).toMatchObject(route.defaults);
  });

  it.each(REFUSED)(
    'refuses limit=%j with 400 INVALID_PAGINATION, before the service',
    async value => {
      const { status, json } = await get(`?limit=${encodeURIComponent(value)}`);

      expect(status).toBe(400);
      expect(json).toMatchObject({ code: 'INVALID_PAGINATION', message: EN.INVALID_PAGINATION });
      expect(calls.find(c => c.method === route.method)).toBeUndefined();
    },
  );

  it('refuses a repeated limit', async () => {
    const { status, json } = await get('?limit=5&limit=6');

    expect(status).toBe(400);
    expect(json).toMatchObject({ code: 'INVALID_PAGINATION' });
  });

  it('answers a page size above the cap with the cap', async () => {
    const { status } = await get(`?limit=${route.max + 1}`);

    expect(status).toBe(200);
    expect(received().limit).toBe(route.max);
  });

  it('passes a page size at the cap unchanged', async () => {
    const { status } = await get(`?limit=${route.max}`);

    expect(status).toBe(200);
    expect(received().limit).toBe(route.max);
  });

  if (route.defaults.page !== undefined) {
    it.each(['0', '-3', '2.5', 'x'])('refuses page=%j with 400 INVALID_PAGINATION', async value => {
      const { status, json } = await get(`?page=${value}`);

      expect(status).toBe(400);
      expect(json).toMatchObject({ code: 'INVALID_PAGINATION' });
    });

    it('passes a valid page and limit through as numbers', async () => {
      const { status } = await get('?page=3&limit=7');

      expect(status).toBe(200);
      expect(received()).toMatchObject({ page: 3, limit: 7 });
    });
  }
});

describe.each([
  {
    module: 'admin',
    controller: UserManagementController,
    path: `/admin/users/${TARGET_ID}/activity`,
    method: 'getUserActivity',
    read: ([, days]: unknown[]) => days,
    fallback: 30,
  },
  {
    module: 'inventory',
    controller: InventoryController,
    path: '/inventory/reports/expiring',
    method: 'getInventoryItems',
    read: ([filters]: unknown[]) => (filters as { expiringInDays: unknown }).expiringInDays,
    fallback: 3,
  },
])('$module: GET $path days', route => {
  const calls: Call[] = [];
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    ({ app, base } = await mount(route.controller, calls));
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    calls.length = 0;
  });

  const get = async (query: string) => {
    const res = await fetch(`${base}${route.path}${query}`);
    const text = await res.text();
    return { status: res.status, json: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
  };

  const received = () => route.read(calls.find(c => c.method === route.method)?.args ?? []);

  it('uses the route default when nothing is given', async () => {
    const { status } = await get('');

    expect(status).toBe(200);
    expect(received()).toBe(route.fallback);
  });

  it.each(['1', '365'])('accepts days=%s', async value => {
    const { status } = await get(`?days=${value}`);

    expect(status).toBe(200);
    expect(received()).toBe(Number(value));
  });

  it.each(['abc', '0', '-1', '366', '1.5', '1e2'])(
    'refuses days=%j with 400 DAYS_OUT_OF_RANGE, before the service',
    async value => {
      const { status, json } = await get(`?days=${value}`);

      expect(status).toBe(400);
      expect(json).toMatchObject({ code: 'DAYS_OUT_OF_RANGE', message: EN.DAYS_OUT_OF_RANGE });
      expect(calls.find(c => c.method === route.method)).toBeUndefined();
    },
  );
});

describe('GET /users when the service fails', () => {
  const calls: Call[] = [];
  let app: INestApplication;
  let base: string;
  const RAW = 'E11000 duplicate key error collection: foodwaste.users index: email_1';

  const nodeEnv = process.env['NODE_ENV'];

  beforeAll(async () => {
    // As deployed: the filter hides a 5xx's own text only in production.
    process.env['NODE_ENV'] = 'production';
    ({ app, base } = await mount(UsersController, calls, token =>
      typeof token === 'function' && token.name === 'UsersService'
        ? { findAll: jest.fn().mockRejectedValue(new Error(RAW)) }
        : undefined,
    ));
  });

  afterAll(async () => {
    process.env['NODE_ENV'] = nodeEnv;
    await app.close();
  });

  it('answers 500 with the translated message, never the database text', async () => {
    const res = await fetch(`${base}/users`, { headers: { 'Accept-Language': 'fr' } });
    const text = await res.text();

    expect(res.status).toBe(500);
    expect(text).not.toContain('E11000');
    expect(JSON.parse(text)).toMatchObject({ code: expect.stringMatching(/^INTERNAL_ERROR/) });
  });
});
