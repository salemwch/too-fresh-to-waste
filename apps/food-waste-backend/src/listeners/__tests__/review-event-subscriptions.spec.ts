/**
 * Every review event keeps a RabbitMQ subscription on its durable queue, so a
 * message published there is always consumed. Three of them (updated,
 * deleted, analyzed) do nothing but drain: nothing needs to happen for them,
 * but a durable queue with no consumer holds every message until its 24-hour
 * TTL dead-letters it. A drain handler looks like dead code, which is exactly
 * why one gets deleted.
 *
 * Read from the metadata `@RabbitSubscribe` writes (`RABBIT_HANDLER`), which
 * is what @golevelup's module discovers at boot (`providerMethodsWithMetaAtKey`)
 * to bind each queue. Discovery only scans registered providers, so the
 * listener's place in `ReviewsModule` is checked too.
 */
import { RABBIT_HANDLER } from '@golevelup/nestjs-rabbitmq';
import 'reflect-metadata';

import { ReviewsModule } from '../../reviews/reviews.module';
import { ReviewEventListener } from '../review-event.listener';

interface SubscribeMeta {
  type?: string;
  exchange?: string;
  routingKey?: string;
  queue?: string;
  queueOptions?: { durable?: boolean; deadLetterExchange?: string; messageTtl?: number };
}

/** Routing key -> the handler that drains its durable queue. */
const EXPECTED: ReadonlyArray<{ routingKey: string; queue: string; handler: string }> = [
  {
    routingKey: 'review.created',
    queue: 'foodwaste.reviews.created',
    handler: 'handleReviewCreatedEventRabbitMQ',
  },
  {
    routingKey: 'review.updated',
    queue: 'foodwaste.reviews.updated',
    handler: 'handleReviewUpdatedEventRabbitMQ',
  },
  {
    routingKey: 'review.moderated',
    queue: 'foodwaste.reviews.moderated',
    handler: 'handleReviewModeratedEventRabbitMQ',
  },
  {
    routingKey: 'review.deleted',
    queue: 'foodwaste.reviews.deleted',
    handler: 'handleReviewDeletedEventRabbitMQ',
  },
  {
    routingKey: 'review.analyzed',
    queue: 'foodwaste.reviews.analyzed',
    handler: 'handleReviewAnalyzedEventRabbitMQ',
  },
];

const proto = ReviewEventListener.prototype as unknown as Record<string, unknown>;

/** Every method of the listener that carries a Rabbit handler, by name. */
function subscriptions(): Map<string, SubscribeMeta> {
  const found = new Map<string, SubscribeMeta>();
  for (const name of Object.getOwnPropertyNames(ReviewEventListener.prototype)) {
    const method = proto[name];
    if (typeof method !== 'function') {
      continue;
    }
    const meta = Reflect.getMetadata(RABBIT_HANDLER, method) as SubscribeMeta | undefined;
    if (meta) {
      found.set(name, meta);
    }
  }
  return found;
}

describe('ReviewEventListener RabbitMQ subscriptions', () => {
  it.each(EXPECTED)(
    '$routingKey is consumed from the durable queue $queue',
    ({ routingKey, queue, handler }) => {
      const meta = subscriptions().get(handler);

      expect(meta).toEqual({
        type: 'subscribe',
        exchange: 'foodwaste.events',
        routingKey,
        queue,
        queueOptions: {
          durable: true,
          deadLetterExchange: 'foodwaste.events.dlx',
          messageTtl: 86_400_000,
        },
      });
    },
  );

  it('subscribes each review routing key exactly once, and nothing else', () => {
    const keys = [...subscriptions().values()].map(m => m.routingKey).sort();

    expect(keys).toEqual(EXPECTED.map(e => e.routingKey).sort());
  });

  it('is a provider of ReviewsModule, so discovery binds its queues', () => {
    const providers = (Reflect.getMetadata('providers', ReviewsModule) ?? []) as unknown[];

    expect(providers).toContain(ReviewEventListener);
  });
});
