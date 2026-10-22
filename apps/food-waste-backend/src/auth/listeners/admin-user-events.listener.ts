import { RabbitSubscribe, Nack } from '@golevelup/nestjs-rabbitmq';
import { UserStatus } from '@foodwaste/shared';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { plainToClass } from 'class-transformer';

import {
  AdminUserSuspendedEvent,
  AdminUserBlockedEvent,
  AdminUserDeletedEvent,
  AdminUserActivatedEvent,
  AdminUserStatusChangedEvent,
} from '../../common/events/admin-user.events';
import { UsersService } from '../../users/user.service';
import { TokenService } from '../services/token.service';

/**
 * Statuses an administrator can set without a dedicated event. Suspended and
 * blocked have their own; these arrive only as `admin.user.status_changed`.
 */
const STATUSES_ENDING_SESSIONS: ReadonlySet<UserStatus> = new Set([
  UserStatus.PENDING,
  UserStatus.DELETED,
  UserStatus.ANONYMIZED,
]);

/**
 * Listener for admin user events in the Auth module
 * Handles session revocation when users are suspended/blocked/deleted
 *
 * Revoking means ending the refresh-token families and bumping the account's
 * revocation version, so nothing issued before the event works again, even
 * after the account is reactivated. This listener used to delete Redis device
 * records instead, which ended nothing: the status check refused a suspended
 * account, but reactivating it brought every old session back.
 *
 * A failure is not swallowed: the RabbitMQ handlers return a Nack, so the
 * broker redelivers until it succeeds or the message dead-letters after 24 h,
 * and Nest's event emitter logs it (`suppressErrors` defaults to true). An
 * account that could not be revoked must not look revoked.
 *
 * Dual-mode listener:
 * - @OnEvent: Legacy EventEmitter2 (fallback)
 * - @RabbitSubscribe: RabbitMQ message broker (production)
 */
@Injectable()
export class AdminUserEventsListener {
  private readonly logger = new Logger(AdminUserEventsListener.name);

  constructor(
    private readonly tokenService: TokenService,
    private readonly usersService: UsersService,
  ) {}

  /**
   * Ends every session of the account. The version bump is what ends them for
   * certain (no token issued before it is accepted), so its failure is thrown:
   * the caller must not report the account as revoked.
   */
  private async endAllSessions(userId: string, reason: string): Promise<void> {
    const revoked = await this.tokenService.revokeAllUserTokens(userId, reason);
    try {
      await this.usersService.incrementTokenRevocationVersion(userId);
    } catch (error) {
      if (!(error instanceof NotFoundException)) {
        throw error;
      }
      // A hard-deleted account has no document left to bump; its refresh
      // tokens are revoked above and nothing can authenticate as it.
      this.logger.warn(`No account left to bump for ${userId} (deleted outright)`);
    }
    this.logger.log(`Ended all sessions of ${userId} (${revoked} refresh tokens revoked)`);
  }

  // ============================================
  // USER SUSPENDED HANDLERS
  // ============================================

  /**
   * LEGACY: EventEmitter2 handler for user suspension
   */
  @OnEvent('admin.user.suspended')
  async handleUserSuspendedLegacy(event: AdminUserSuspendedEvent): Promise<void> {
    await this.revokeUserSessions(event.userId, event.adminEmail, 'suspended');
  }

  /**
   * RABBITMQ: Message broker handler for user suspension
   */
  @RabbitSubscribe({
    exchange: 'foodwaste.events',
    routingKey: 'admin.user.suspended',
    queue: 'foodwaste.auth.user-suspended',
    queueOptions: {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': 'foodwaste.dlx',
        'x-message-ttl': 86400000, // 24 hours
      },
    },
  })
  async handleUserSuspendedRabbitMQ(msg: object): Promise<void | Nack> {
    try {
      const event = plainToClass(AdminUserSuspendedEvent, msg);
      await this.revokeUserSessions(event.userId, event.adminEmail, 'suspended');
      // Auto-ACK on success
    } catch (error) {
      this.logger.error(`RabbitMQ: Failed to process user.suspended event`, error);
      return new Nack(true); // Requeue for retry
    }
  }

  /**
   * Shared logic: Revoke all sessions when user is suspended
   */
  private async revokeUserSessions(
    userId: string,
    adminEmail: string,
    reason: 'suspended' | 'blocked' | 'deleted',
  ): Promise<void> {
    try {
      this.logger.log(`User ${userId} ${reason} by admin ${adminEmail}. Revoking all sessions.`);

      await this.endAllSessions(userId, `Account ${reason} by an administrator`);

      this.logger.log(`Successfully revoked all sessions for ${reason} user ${userId}`);
    } catch (error) {
      this.logger.error(`Failed to revoke sessions for ${reason} user ${userId}:`, error);
      // Thrown on: the admin operation itself is already done (the event is
      // emitted after it), and the broker must redeliver.
      throw error;
    }
  }

  // ============================================
  // USER BLOCKED HANDLERS
  // ============================================

  /**
   * LEGACY: EventEmitter2 handler for user block
   */
  @OnEvent('admin.user.blocked')
  async handleUserBlockedLegacy(event: AdminUserBlockedEvent): Promise<void> {
    await this.revokeUserSessions(event.userId, event.adminEmail, 'blocked');
    this.logger.warn(
      `SECURITY: All sessions revoked for blocked user ${event.userId}. Reason: ${event.blockReason}`,
    );
  }

  /**
   * RABBITMQ: Message broker handler for user block
   */
  @RabbitSubscribe({
    exchange: 'foodwaste.events',
    routingKey: 'admin.user.blocked',
    queue: 'foodwaste.auth.user-blocked',
    queueOptions: {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': 'foodwaste.dlx',
        'x-message-ttl': 86400000,
      },
    },
  })
  async handleUserBlockedRabbitMQ(msg: object): Promise<void | Nack> {
    try {
      const event = plainToClass(AdminUserBlockedEvent, msg);
      await this.revokeUserSessions(event.userId, event.adminEmail, 'blocked');
      this.logger.warn(
        `SECURITY: All sessions revoked for blocked user ${event.userId}. Reason: ${event.blockReason}`,
      );
      // Auto-ACK on success
    } catch (error) {
      this.logger.error(`CRITICAL: RabbitMQ failed to process user.blocked event`, error);
      return new Nack(true); // Requeue for retry
    }
  }

  // ============================================
  // USER DELETED HANDLERS
  // ============================================

  /**
   * LEGACY: EventEmitter2 handler for user deletion
   */
  @OnEvent('admin.user.deleted')
  async handleUserDeletedLegacy(event: AdminUserDeletedEvent): Promise<void> {
    await this.cleanupUserAuthData(event.userId, event.adminEmail, event.hardDelete);
  }

  /**
   * RABBITMQ: Message broker handler for user deletion
   */
  @RabbitSubscribe({
    exchange: 'foodwaste.events',
    routingKey: 'admin.user.deleted',
    queue: 'foodwaste.auth.user-deleted',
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
      await this.cleanupUserAuthData(event.userId, event.adminEmail, event.hardDelete);
      // Auto-ACK on success
    } catch (error) {
      this.logger.error(`RabbitMQ: Failed to process user.deleted event`, error);
      return new Nack(true); // Requeue for retry
    }
  }

  /**
   * Shared logic: Clean up auth data when user is deleted
   */
  private async cleanupUserAuthData(
    userId: string,
    adminEmail: string,
    hardDelete: boolean,
  ): Promise<void> {
    try {
      this.logger.log(
        `User ${userId} deleted (${hardDelete ? 'hard' : 'soft'}) by admin ${adminEmail}. Cleaning up auth data.`,
      );

      // Revoke all sessions
      await this.endAllSessions(userId, 'Account deleted by an administrator');

      // Additional cleanup for hard delete
      if (hardDelete) {
        // Refresh tokens live in their own collection and were revoked above;
        // MFA settings are part of the user document
        this.logger.log(
          `Erasure: authentication data was removed by the account anonymisation for ${userId}`,
        );
      }

      this.logger.log(`Successfully cleaned up auth data for deleted user ${userId}`);
    } catch (error) {
      this.logger.error(`Failed to clean up auth data for deleted user ${userId}:`, error);
      // Thrown on, as in revokeUserSessions: the deletion is already done.
      throw error;
    }
  }

  // ============================================
  // USER ACTIVATED HANDLERS
  // ============================================

  /**
   * LEGACY: EventEmitter2 handler for user activation
   */
  @OnEvent('admin.user.activated')
  handleUserActivatedLegacy(event: AdminUserActivatedEvent): void {
    this.logger.log(
      `User ${event.userId} activated by admin ${event.adminEmail}. User can now log in again.`,
    );
  }

  /**
   * RABBITMQ: Message broker handler for user activation
   */
  @RabbitSubscribe({
    exchange: 'foodwaste.events',
    routingKey: 'admin.user.activated',
    queue: 'foodwaste.auth.user-activated',
    queueOptions: {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': 'foodwaste.dlx',
        'x-message-ttl': 86400000,
      },
    },
  })
  async handleUserActivatedRabbitMQ(msg: object): Promise<void | Nack> {
    try {
      const event = plainToClass(AdminUserActivatedEvent, msg);
      this.logger.log(
        `User ${event.userId} activated by admin ${event.adminEmail}. User can now log in again.`,
      );
      await Promise.resolve(); // satisfy require-await — no async I/O needed here
    } catch (error) {
      this.logger.error(`RabbitMQ: Failed to process user.activated event`, error);
      return new Nack(false); // Don't requeue - just log
    }
  }

  // ============================================
  // OTHER STATUS CHANGES
  // ============================================

  /**
   * LEGACY: EventEmitter2 handler for every status change. Acts only on the
   * statuses with no dedicated event: setting an account to PENDING, DELETED
   * or ANONYMIZED used to leave every session running, and moving it back to
   * ACTIVE resumed them.
   */
  @OnEvent('admin.user.status_changed')
  async handleUserStatusChangedLegacy(event: AdminUserStatusChangedEvent): Promise<void> {
    await this.endSessionsForStatus(event);
  }

  /**
   * RABBITMQ: Message broker handler for every status change
   */
  @RabbitSubscribe({
    exchange: 'foodwaste.events',
    routingKey: 'admin.user.status_changed',
    queue: 'foodwaste.auth.user-status-changed',
    queueOptions: {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': 'foodwaste.dlx',
        'x-message-ttl': 86400000, // 24 hours
      },
    },
  })
  async handleUserStatusChangedRabbitMQ(msg: object): Promise<void | Nack> {
    try {
      await this.endSessionsForStatus(plainToClass(AdminUserStatusChangedEvent, msg));
    } catch (error) {
      this.logger.error(`RabbitMQ: Failed to process user.status_changed event`, error);
      return new Nack(true); // Requeue for retry
    }
  }

  private async endSessionsForStatus(event: AdminUserStatusChangedEvent): Promise<void> {
    if (!STATUSES_ENDING_SESSIONS.has(event.newStatus)) {
      return;
    }
    this.logger.log(
      `User ${event.userId} set to ${event.newStatus} by admin ${event.adminEmail}. Revoking all sessions.`,
    );
    await this.endAllSessions(
      event.userId,
      `Account set to ${event.newStatus} by an administrator`,
    );
  }
}
