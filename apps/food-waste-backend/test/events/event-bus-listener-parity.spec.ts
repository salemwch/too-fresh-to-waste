/**
 * Every event a listener consumes reaches it through EventBusService.
 *
 * Production publishes every domain event through `EventBusService.emit`,
 * which hands it to EventEmitter2, and `@OnEvent` is the only subscription
 * that receives it. The table below is every (listener, event) pair that had a
 * RabbitMQ twin until 2026-10-26, when the broker transport was removed: the
 * twins never ran (the broker was enabled in no environment), so the `@OnEvent`
 * handler is the one that must not go missing with them.
 *
 * Each case builds the real listener class in a Nest testing module with the
 * real EventEmitterModule, so the subscription is wired by the same
 * EventSubscribersLoader discovery that wires it at boot; its dependencies are
 * stubs, and its methods are replaced on the instance after bootstrap (the
 * loader calls `instance[methodKey]` at dispatch time) so no business logic
 * runs. The case passes only when a method of that listener received the exact
 * payload emitted. Discovery only scans registered providers, so each
 * listener's place in its module is checked too.
 */
import { DynamicModule, Type } from '@nestjs/common';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { Test, TestingModule } from '@nestjs/testing';
import 'reflect-metadata';

import { AuthModule } from '../../src/auth/auth.module';
import { AdminUserEventsListener as AuthAdminUserEventsListener } from '../../src/auth/listeners/admin-user-events.listener';
import { DonationsModule } from '../../src/donations/donations.module';
import { AdminUserEventsListener as DonationsAdminUserEventsListener } from '../../src/donations/listeners/admin-user-events.listener';
import { OrderEventsListener as DonationsOrderEventsListener } from '../../src/donations/listeners/order-events.listener';
import { EstablishmentsModule } from '../../src/establishments/establishments.module';
import { UserRegistrationListener } from '../../src/establishments/listeners/user-registration.listener';
import { FavoritesModule } from '../../src/favorites/favorites.module';
import { AdminUserEventsListener as FavoritesAdminUserEventsListener } from '../../src/favorites/listeners/admin-user-events.listener';
import { ReviewEventListener } from '../../src/listeners/review-event.listener';
import { AdminUserEventsListener as LoyaltyAdminUserEventsListener } from '../../src/loyalty/listeners/admin-user-events.listener';
import { OrderEventsListener as LoyaltyOrderEventsListener } from '../../src/loyalty/listeners/order-events.listener';
import { UserEventsListener as LoyaltyUserEventsListener } from '../../src/loyalty/listeners/user-events.listener';
import { LoyaltyModule } from '../../src/loyalty/loyalty.module';
import { AdminUserEventsListener as NotificationsAdminUserEventsListener } from '../../src/notifications/listeners/admin-user-events.listener';
import { TrialExpiryListener } from '../../src/notifications/listeners/trial-expiry.listener';
import { NotificationsModule } from '../../src/notifications/notifications.module';
import { AdminEstablishmentEventsListener } from '../../src/offers/listeners/admin-establishment-events.listener';
import { OffersModule } from '../../src/offers/offers.module';
import { OrderIssuesAdminUserEventsListener } from '../../src/order-issues/listeners/admin-user-events.listener';
import { OrderIssuesModule } from '../../src/order-issues/order-issues.module';
import { AdminUserEventsListener as OrdersAdminUserEventsListener } from '../../src/orders/listeners/admin-user-events.listener';
import { OrdersModule } from '../../src/orders/order.module';
import { AdminUserEventsListener as ReviewsAdminUserEventsListener } from '../../src/reviews/listeners/admin-user-events.listener';
import { ReviewsModule } from '../../src/reviews/reviews.module';
import { UserLifecycleEventsListener } from '../../src/users/listeners/user-lifecycle-events.listener';
import { UserPrivacyEventsListener } from '../../src/users/listeners/user-privacy-events.listener';
import { UserSecurityEventsListener } from '../../src/users/listeners/user-security-events.listener';
import { EventBusService } from '../../src/common/services/event-bus/event-bus.service';

interface ParityCase {
  name: string;
  listener: Type<unknown>;
  /** The module that registers it; null when no module does (see below). */
  module: Type<unknown> | null;
  events: readonly string[];
}

const CASES: readonly ParityCase[] = [
  {
    name: 'auth AdminUserEventsListener',
    listener: AuthAdminUserEventsListener,
    module: AuthModule,
    events: [
      'admin.user.suspended',
      'admin.user.blocked',
      'admin.user.deleted',
      'admin.user.activated',
      'admin.user.status_changed',
    ],
  },
  {
    name: 'donations AdminUserEventsListener',
    listener: DonationsAdminUserEventsListener,
    module: DonationsModule,
    events: ['admin.user.deleted'],
  },
  {
    name: 'donations OrderEventsListener',
    listener: DonationsOrderEventsListener,
    module: DonationsModule,
    events: ['order.completed', 'order.refunded'],
  },
  {
    name: 'establishments UserRegistrationListener',
    listener: UserRegistrationListener,
    module: EstablishmentsModule,
    events: ['user.registered'],
  },
  {
    name: 'favorites AdminUserEventsListener',
    listener: FavoritesAdminUserEventsListener,
    module: FavoritesModule,
    events: ['admin.user.deleted', 'admin.user.restored'],
  },
  {
    // review.updated, review.deleted and review.analyzed had only a RabbitMQ
    // drain handler and never an @OnEvent one: nothing consumes them in-process.
    name: 'ReviewEventListener',
    listener: ReviewEventListener,
    module: ReviewsModule,
    events: ['review.created', 'review.moderated'],
  },
  {
    name: 'loyalty AdminUserEventsListener',
    listener: LoyaltyAdminUserEventsListener,
    module: LoyaltyModule,
    events: ['admin.user.deleted', 'admin.user.restored'],
  },
  {
    name: 'loyalty OrderEventsListener',
    listener: LoyaltyOrderEventsListener,
    module: LoyaltyModule,
    events: ['order.completed'],
  },
  {
    name: 'loyalty UserEventsListener',
    listener: LoyaltyUserEventsListener,
    module: LoyaltyModule,
    events: ['user.registered'],
  },
  {
    name: 'notifications AdminUserEventsListener',
    listener: NotificationsAdminUserEventsListener,
    module: NotificationsModule,
    events: ['admin.user.deleted', 'admin.user.restored'],
  },
  {
    name: 'notifications TrialExpiryListener',
    listener: TrialExpiryListener,
    module: NotificationsModule,
    events: ['establishment.trial.expiring_soon', 'establishment.trial.expired'],
  },
  {
    name: 'offers AdminEstablishmentEventsListener',
    listener: AdminEstablishmentEventsListener,
    module: OffersModule,
    events: [
      'admin.establishment.suspended',
      'admin.establishment.reactivated',
      'admin.establishment.approved',
    ],
  },
  {
    name: 'OrderIssuesAdminUserEventsListener',
    listener: OrderIssuesAdminUserEventsListener,
    module: OrderIssuesModule,
    events: ['admin.user.deleted'],
  },
  {
    name: 'orders AdminUserEventsListener',
    listener: OrdersAdminUserEventsListener,
    module: OrdersModule,
    events: ['admin.user.suspended', 'admin.user.blocked', 'admin.user.deleted'],
  },
  {
    name: 'reviews AdminUserEventsListener',
    listener: ReviewsAdminUserEventsListener,
    module: ReviewsModule,
    events: ['admin.user.deleted', 'admin.user.restored'],
  },
  /*
   * The three users listeners are registered by no module, so in the running
   * app their handlers are never discovered (true before the broker removal
   * too). Their subscriptions are still pinned here, so registering them later
   * cannot find a handler gone.
   */
  {
    name: 'UserLifecycleEventsListener',
    listener: UserLifecycleEventsListener,
    module: null,
    events: [
      'user.registered',
      'user.email.verified',
      'user.phone.verified',
      'user.status.changed',
      'user.data_deletion.requested',
      'user.data_deletion.completed',
      'user.account.restored',
      'user.profile.updated',
    ],
  },
  {
    name: 'UserPrivacyEventsListener',
    listener: UserPrivacyEventsListener,
    module: null,
    events: ['user.privacy_consent.updated'],
  },
  {
    name: 'UserSecurityEventsListener',
    listener: UserSecurityEventsListener,
    module: null,
    events: [
      'user.password.changed',
      'user.account.locked',
      'user.account.unlocked',
      'user.mfa.enabled',
      'user.mfa.disabled',
    ],
  },
];

/** A dependency stub: every property is a no-op function, and it is not a thenable. */
function stub(): unknown {
  return new Proxy(
    {},
    {
      get: (_target, prop) => (prop === 'then' ? undefined : jest.fn()),
    },
  );
}

async function buildWith(listener: Type<unknown>): Promise<TestingModule> {
  const moduleRef = await Test.createTestingModule({
    imports: [EventEmitterModule.forRoot() as DynamicModule],
    providers: [listener, EventBusService],
  })
    .useMocker(stub)
    .compile();
  await moduleRef.init();
  return moduleRef;
}

/** Replaces every method of the listener instance with a spy that does nothing. */
function spyOnEveryMethod(instance: object): jest.Mock[] {
  const proto = Object.getPrototypeOf(instance) as Record<string, unknown>;
  const target = instance as Record<string, unknown>;
  const spies: jest.Mock[] = [];
  for (const name of Object.getOwnPropertyNames(proto)) {
    if (name === 'constructor' || typeof proto[name] !== 'function') {
      continue;
    }
    const spy = jest.fn().mockResolvedValue(undefined);
    target[name] = spy;
    spies.push(spy);
  }
  return spies;
}

/** Dispatch is synchronous today; one macrotask also covers an `async: true` listener. */
async function flush(): Promise<void> {
  await new Promise<void>(resolve => setImmediate(resolve));
}

const PAIRS = CASES.flatMap(c => c.events.map(event => ({ ...c, event })));

describe('EventBusService delivers every listener event through @OnEvent', () => {
  it.each(PAIRS)('$event reaches $name', async ({ listener, event }) => {
    const moduleRef = await buildWith(listener);
    try {
      const spies = spyOnEveryMethod(moduleRef.get(listener));
      const payload = { probe: `${event}-payload` };

      await moduleRef.get(EventBusService).emit(event, payload);
      await flush();

      const received = spies.filter(spy => spy.mock.calls.some(args => args[0] === payload));
      expect(received.length).toBeGreaterThan(0);
    } finally {
      await moduleRef.close();
    }
  });

  it('a spy does not count an event the listener does not subscribe to', async () => {
    const moduleRef = await buildWith(FavoritesAdminUserEventsListener);
    try {
      const spies = spyOnEveryMethod(moduleRef.get(FavoritesAdminUserEventsListener));

      await moduleRef.get(EventBusService).emit('parity.unrelated', { probe: 'none' });
      await flush();

      expect(spies.every(spy => spy.mock.calls.length === 0)).toBe(true);
    } finally {
      await moduleRef.close();
    }
  });

  it.each(CASES.filter(c => c.module !== null))(
    '$name is a provider of its module, so boot discovery wires it',
    ({ listener, module }) => {
      const providers = (Reflect.getMetadata('providers', module as object) ?? []) as unknown[];

      expect(providers).toContain(listener);
    },
  );
});
