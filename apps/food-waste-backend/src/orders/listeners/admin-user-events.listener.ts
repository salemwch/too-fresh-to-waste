import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import {
  AdminUserSuspendedEvent,
  AdminUserBlockedEvent,
  AdminUserDeletedEvent,
} from '../../common/events/admin-user.events';
import { OrdersService } from '../order.service';

/**
 * Listener for admin user events in the Orders module
 * Handles order cancellation when users are suspended/blocked/deleted
 */
@Injectable()
export class AdminUserEventsListener {
  private readonly logger = new Logger(AdminUserEventsListener.name);

  constructor(private readonly orderService: OrdersService) {}

  // ============================================
  // USER SUSPENDED HANDLERS
  // ============================================

  /**
   * EventEmitter2 handler for user suspension
   */
  @OnEvent('admin.user.suspended')
  async handleUserSuspendedLegacy(event: AdminUserSuspendedEvent): Promise<void> {
    await this.cancelUserOrders(
      event.userId,
      event.adminEmail,
      event.suspensionReason,
      'suspended',
    );
  }

  /**
   * Shared logic: Cancel user orders when suspended
   */
  private async cancelUserOrders(
    userId: string,
    adminEmail: string,
    reason: string,
    action: 'suspended' | 'blocked' | 'deleted',
  ): Promise<void> {
    try {
      this.logger.log(
        `User ${userId} ${action} by admin ${adminEmail}. Cancelling pending orders.`,
      );

      // Cancel all pending orders for this user
      const cancelledCount = await this.orderService.cancelUserPendingOrders(
        userId,
        `Account ${action} by admin: ${reason}`,
      );

      if (cancelledCount > 0) {
        this.logger.log(
          `Successfully cancelled ${cancelledCount} pending orders for ${action} user ${userId}`,
        );
      } else {
        this.logger.debug(`No pending orders to cancel for ${action} user ${userId}`);
      }
    } catch (error) {
      this.logger.error(`Failed to cancel orders for ${action} user ${userId}:`, error);
      // Don't throw - order cancellation failure shouldn't block the admin action
    }
  }

  // ============================================
  // USER BLOCKED HANDLERS
  // ============================================

  /**
   * EventEmitter2 handler for user block
   */
  @OnEvent('admin.user.blocked')
  async handleUserBlockedLegacy(event: AdminUserBlockedEvent): Promise<void> {
    await this.cancelUserOrders(event.userId, event.adminEmail, event.blockReason, 'blocked');
    this.logger.warn(`SECURITY: All pending orders cancelled for blocked user ${event.userId}`);
  }

  // ============================================
  // USER DELETED HANDLERS
  // ============================================

  /**
   * EventEmitter2 handler for user deletion
   */
  @OnEvent('admin.user.deleted')
  async handleUserDeletedLegacy(event: AdminUserDeletedEvent): Promise<void> {
    await this.handleUserDeletion(event);
  }

  /**
   * Shared logic: Handle user deletion and order cleanup
   */
  private async handleUserDeletion(event: AdminUserDeletedEvent): Promise<void> {
    try {
      this.logger.log(
        `User ${event.userId} deleted (${event.hardDelete ? 'hard' : 'soft'}) by admin ${event.adminEmail}. Handling order history.`,
      );

      // Cancel any pending orders first
      const cancelledCount = await this.orderService.cancelUserPendingOrders(
        event.userId,
        `Account deleted by admin: ${event.deletionReason}`,
      );

      if (cancelledCount > 0) {
        this.logger.log(
          `Cancelled ${cancelledCount} pending orders for deleted user ${event.userId}`,
        );
      }

      // For hard delete, anonymize order history for GDPR compliance
      if (event.hardDelete) {
        await this.orderService.anonymizeUserOrders(event.userId);
        this.logger.log(`Anonymized order history for erased user ${event.userId}`);
      }

      this.logger.log(`Successfully handled orders for deleted user ${event.userId}`);
    } catch (error) {
      this.logger.error(`Failed to handle orders for deleted user ${event.userId}:`, error);
      // Don't throw - deletion should proceed even if order handling fails
    }
  }
}
