import { Nack, RabbitSubscribe } from '@golevelup/nestjs-rabbitmq';
import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { plainToClass } from 'class-transformer';

import { AdminUserDeletedEvent } from '../../common/events/admin-user.events';
import { OrderIssuesPrivacyService } from '../order-issues-privacy.service';

/**
 * Account deletion (self-service or admin, soft or hard: all of them go
 * through `admin.user.deleted`) erases the consumer's issue-report photos and
 * text (OrderIssuesPrivacyService). Not undone by `admin.user.restored`: the
 * person asked for their data to go, and the report row itself is kept.
 *
 * Both transports, like every other `admin.user.deleted` listener: EventBus
 * routes the event to RabbitMQ or EventEmitter2 by configuration.
 */
@Injectable()
export class OrderIssuesAdminUserEventsListener {
  private readonly logger = new Logger('OrderIssuesAdminUserEventsListener');

  constructor(private readonly privacy: OrderIssuesPrivacyService) {}

  @OnEvent('admin.user.deleted')
  async handleUserDeletedLegacy(event: AdminUserDeletedEvent): Promise<void> {
    try {
      await this.privacy.eraseForConsumer(event.userId);
    } catch (error) {
      // Logged with the id so it can be re-run; the deletion itself stands.
      this.logger.error(`Failed to erase issue reports of deleted user ${event.userId}`, error);
    }
  }

  @RabbitSubscribe({
    exchange: 'foodwaste.events',
    routingKey: 'admin.user.deleted',
    queue: 'foodwaste.order-issues.user-deleted',
    queueOptions: {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': 'foodwaste.dlx',
        'x-message-ttl': 86400000,
      },
    },
  })
  async handleUserDeletedRabbitMQ(msg: object): Promise<void | Nack> {
    try {
      const event = plainToClass(AdminUserDeletedEvent, msg);
      await this.privacy.eraseForConsumer(event.userId);
    } catch (error) {
      this.logger.error(`RabbitMQ: Failed to process admin.user.deleted for order issues`, error);
      return new Nack(true); // Requeue: erasure is a privacy obligation
    }
  }
}
