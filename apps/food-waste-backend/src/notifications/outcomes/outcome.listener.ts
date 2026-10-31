import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import {
  ORDER_COMPLETED_EVENT,
  ORDER_CREATED_EVENT,
  ORDER_REFUNDED_EVENT,
  type OrderCompletedEvent,
  type OrderCreatedEvent,
  type OrderRefundedEvent,
} from '../../common/events/order.events';
import {
  FAVORITE_REMOVED_EVENT,
  type FavoriteRemovedEvent,
} from '../../common/events/favorite.events';
import { SentryService } from '../../common/services/sentry.service';
import { FavoriteType } from '../../favorites/schemas/favorite.schema';

import {
  CONSENT_REVOKED_EVENT,
  OS_DENIED_EVENT,
  PUSH_DISABLED_EVENT,
  type UserTurnedOffEvent,
} from './outcome-events';
import { OutcomeRecorder } from './outcome-recorder';
import { PaidCompletionCheck } from './paid-completion.check';

/**
 * Hands each outcome event to `OutcomeRecorder` (plan 1C). In process and
 * never redelivered: a failure is logged and reported, never thrown into the
 * emitter, and costs one statistic. The recorder's once-writes make a
 * replayed event harmless.
 */
@Injectable()
export class OutcomeListener {
  private readonly logger = new Logger(OutcomeListener.name);

  constructor(
    private readonly recorder: OutcomeRecorder,
    private readonly sentry: SentryService,
    private readonly paidCompletion: PaidCompletionCheck,
  ) {}

  /** Every order placed: the attributed order (P1). */
  @OnEvent(ORDER_CREATED_EVENT)
  async onOrderCreated(event: OrderCreatedEvent): Promise<void> {
    await this.safely(ORDER_CREATED_EVENT, async () => {
      await this.recorder.attribute(event);
    });
  }

  /** The pickup-code confirmation or the delivery: a successful purchase when also paid (P2). */
  @OnEvent(ORDER_COMPLETED_EVENT)
  async onOrderCompleted(event: OrderCompletedEvent): Promise<void> {
    await this.safely(ORDER_COMPLETED_EVENT, async () => {
      // Most orders follow no push: only those that do read the order.
      if (
        (await this.recorder.awaitsPurchase(event.orderId)) &&
        (await this.paidCompletion.isCompletedAndPaid(event.orderId))
      ) {
        await this.recorder.purchaseCompleted(event.orderId, event.completedAt);
      }
    });
  }

  /** A completed sale refunded: the successful purchase taken back (P3). */
  @OnEvent(ORDER_REFUNDED_EVENT)
  async onOrderRefunded(event: OrderRefundedEvent): Promise<void> {
    await this.safely(ORDER_REFUNDED_EVENT, async () => {
      await this.recorder.purchaseReversed(event.orderId, event.refundedAt);
    });
  }

  /** Only an offer's favourite has pushes to record it on. */
  @OnEvent(FAVORITE_REMOVED_EVENT)
  async onFavoriteRemoved(event: FavoriteRemovedEvent): Promise<void> {
    if (event.type !== FavoriteType.OFFER) {
      return;
    }
    await this.safely(FAVORITE_REMOVED_EVENT, async () => {
      await this.recorder.favoriteRemoved(event.userId, event.itemId, event.removedAt);
    });
  }

  @OnEvent(CONSENT_REVOKED_EVENT)
  async onConsentRevoked(event: UserTurnedOffEvent): Promise<void> {
    await this.safely(CONSENT_REVOKED_EVENT, async () => {
      await this.recorder.optOut(event.userId, 'consent_revoked', event.at);
    });
  }

  @OnEvent(PUSH_DISABLED_EVENT)
  async onPushDisabled(event: UserTurnedOffEvent): Promise<void> {
    await this.safely(PUSH_DISABLED_EVENT, async () => {
      await this.recorder.optOut(event.userId, 'push_disabled', event.at);
    });
  }

  @OnEvent(OS_DENIED_EVENT)
  async onOsDenied(event: UserTurnedOffEvent): Promise<void> {
    await this.safely(OS_DENIED_EVENT, async () => {
      await this.recorder.osPermissionRevoked(event.userId, event.at);
    });
  }

  private async safely(name: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      this.logger.error(`${name}: outcome not recorded: ${failure.message}`);
      this.sentry.captureException(failure, { notificationOutcome: { event: name } });
    }
  }
}
