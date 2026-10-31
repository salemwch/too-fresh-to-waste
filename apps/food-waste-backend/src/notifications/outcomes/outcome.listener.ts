import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import { ORDER_PURCHASED_EVENT, type OrderPurchasedEvent } from '../../common/events/order.events';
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
  ) {}

  @OnEvent(ORDER_PURCHASED_EVENT)
  async onOrderPurchased(event: OrderPurchasedEvent): Promise<void> {
    await this.safely(ORDER_PURCHASED_EVENT, async () => {
      await this.recorder.purchase(event);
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
