import { RabbitSubscribe, Nack } from '@golevelup/nestjs-rabbitmq';
import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectModel } from '@nestjs/mongoose';
import { plainToClass } from 'class-transformer';
import { Model, Types } from 'mongoose';

import {
  AdminUserDeletedEvent,
  AdminUserRestoredEvent,
} from '../../common/events/admin-user.events';
import { LoyaltyAccount, LoyaltyAccountDocument } from '../schemas/loyalty-account.schema';
import { HeroWallService } from '../services/hero-wall.service';

@Injectable()
export class AdminUserEventsListener {
  private readonly logger = new Logger('LoyaltyAdminUserEventsListener');

  constructor(
    @InjectModel(LoyaltyAccount.name)
    private readonly loyaltyModel: Model<LoyaltyAccountDocument>,
    private readonly heroWallService: HeroWallService,
  ) {}

  // ============================================
  // USER DELETED HANDLERS
  // ============================================

  @OnEvent('admin.user.deleted')
  async handleUserDeletedLegacy(event: AdminUserDeletedEvent): Promise<void> {
    await this.deactivateUserLoyalty(event.userId);
  }

  @RabbitSubscribe({
    exchange: 'foodwaste.events',
    routingKey: 'admin.user.deleted',
    queue: 'foodwaste.loyalty.user-deleted',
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
      await this.deactivateUserLoyalty(event.userId);
    } catch (error) {
      this.logger.error(`RabbitMQ: Failed to process admin.user.deleted for loyalty`, error);
      return new Nack(true);
    }
  }

  // ============================================
  // USER RESTORED HANDLERS
  // ============================================

  @OnEvent('admin.user.restored')
  async handleUserRestoredLegacy(event: AdminUserRestoredEvent): Promise<void> {
    await this.reactivateUserLoyalty(event.userId);
  }

  @RabbitSubscribe({
    exchange: 'foodwaste.events',
    routingKey: 'admin.user.restored',
    queue: 'foodwaste.loyalty.user-restored',
    queueOptions: {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': 'foodwaste.dlx',
        'x-message-ttl': 86400000,
      },
    },
  })
  async handleUserRestoredRabbitMQ(msg: object): Promise<void | Nack> {
    try {
      const event = plainToClass(AdminUserRestoredEvent, msg);
      await this.reactivateUserLoyalty(event.userId);
    } catch (error) {
      this.logger.error(`RabbitMQ: Failed to process admin.user.restored for loyalty`, error);
      return new Nack(true);
    }
  }

  // ============================================
  // PRIVATE METHODS
  // ============================================

  private async deactivateUserLoyalty(userId: string): Promise<void> {
    try {
      // The event carries the id as a string, and `userId` is a Mixed path
      // (@Prop({ type: Types.ObjectId }) is not cast by @nestjs/mongoose), so a
      // string filter never matches the stored ObjectId. Cast it here; an id
      // that is not an ObjectId throws into the catch below and touches nothing.
      const result = await this.loyaltyModel.updateOne(
        { userId: new Types.ObjectId(userId), isActive: true },
        { $set: { isActive: false, lastActivity: new Date() } },
      );

      if (result.modifiedCount > 0) {
        this.logger.log(`Deactivated loyalty account for user ${userId}`);
      }
    } catch (error) {
      this.logger.error(`Failed to deactivate loyalty for user ${userId}`, error);
    }

    // The user record is already deleted when this event fires, and the
    // Heroes Wall checks the user's own status, so the next recompute leaves
    // them out. Dropping the cached copy makes that the next request rather
    // than up to five minutes later. Deliberately not tied to the update
    // above: the wall must drop the entry whether or not this listener changed
    // a loyalty account. Consent is left as the person set it.
    await this.heroWallService.invalidate();
  }

  private async reactivateUserLoyalty(userId: string): Promise<void> {
    try {
      const result = await this.loyaltyModel.updateOne(
        { userId: new Types.ObjectId(userId), isActive: false },
        { $set: { isActive: true, lastActivity: new Date() } },
      );

      if (result.modifiedCount > 0) {
        this.logger.log(`Reactivated loyalty account for user ${userId}`);
      }
    } catch (error) {
      this.logger.error(`Failed to reactivate loyalty for user ${userId}`, error);
    }

    // A restored account that had opted in is back on the wall at once.
    await this.heroWallService.invalidate();
  }
}
