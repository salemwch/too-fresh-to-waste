/**
 * User Security Events Listener
 * Handles security-related user events for logging and monitoring
 *
 * @module users/listeners
 */

import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import {
  UserPasswordChangedEvent,
  UserAccountLockedEvent,
  UserAccountUnlockedEvent,
  UserMfaEnabledEvent,
  UserMfaDisabledEvent,
} from '../events/user.events';

@Injectable()
export class UserSecurityEventsListener {
  private readonly logger = new Logger(UserSecurityEventsListener.name);

  // ============================================
  // PASSWORD CHANGED HANDLERS
  // ============================================

  /**
   * EventEmitter2 handler for password changes
   */
  @OnEvent('user.password.changed')
  handlePasswordChangedLegacy(event: UserPasswordChangedEvent): void {
    this.processPasswordChanged(event);
  }

  /**
   * Shared logic: Handle password change events
   * Log security event for monitoring suspicious activity
   */
  private processPasswordChanged(event: UserPasswordChangedEvent): void {
    try {
      this.logger.log(`Password changed for user ${event.email} from IP ${event.ipAddress}`);

      // TODO: Add integration with security monitoring service
      // TODO: Send security alert email to user
      // TODO: Invalidate all existing sessions except current

      this.logger.debug(`Password change event processed for user: ${event.userId}`);
    } catch (error) {
      this.logger.error(
        `Failed to process user.password.changed event for user ${event.userId}: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
      // Don't throw - event listeners should not break the flow
    }
  }

  // ============================================
  // ACCOUNT LOCKED HANDLERS
  // ============================================

  /**
   * EventEmitter2 handler for account locked
   */
  @OnEvent('user.account.locked')
  handleAccountLockedLegacy(event: UserAccountLockedEvent): void {
    this.processAccountLocked(event);
  }

  /**
   * Shared logic: Handle account locked events
   * Alert admins for potential brute-force attacks
   */
  private processAccountLocked(event: UserAccountLockedEvent): void {
    try {
      this.logger.warn(
        `Account locked for user ${event.email} after ${event.failedAttempts} failed attempts from IP ${event.ipAddress}`,
      );

      // TODO: Send security alert email to user
      // TODO: Notify admins if multiple accounts locked from same IP
      // TODO: Consider IP blocking if threshold exceeded

      this.logger.debug(`Account locked event processed for user: ${event.userId}`);
    } catch (error) {
      this.logger.error(
        `Failed to process user.account.locked event for user ${event.userId}: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  // ============================================
  // ACCOUNT UNLOCKED HANDLERS
  // ============================================

  /**
   * EventEmitter2 handler for account unlocked
   */
  @OnEvent('user.account.unlocked')
  handleAccountUnlockedLegacy(event: UserAccountUnlockedEvent): void {
    this.processAccountUnlocked(event);
  }

  /**
   * Shared logic: Handle account unlocked events
   * Log admin action for audit trail
   */
  private processAccountUnlocked(event: UserAccountUnlockedEvent): void {
    try {
      this.logger.log(`Account unlocked for user ${event.email} by admin ${event.unlockedBy}`);

      // TODO: Send notification email to user
      // TODO: Log admin action in audit trail

      this.logger.debug(`Account unlocked event processed for user: ${event.userId}`);
    } catch (error) {
      this.logger.error(
        `Failed to process user.account.unlocked event for user ${event.userId}: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  // ============================================
  // MFA ENABLED HANDLERS
  // ============================================

  /**
   * EventEmitter2 handler for MFA enabled
   */
  @OnEvent('user.mfa.enabled')
  handleMfaEnabledLegacy(event: UserMfaEnabledEvent): void {
    this.processMfaEnabled(event);
  }

  /**
   * Shared logic: Handle MFA enabled events
   * Log security enhancement for compliance
   */
  private processMfaEnabled(event: UserMfaEnabledEvent): void {
    try {
      this.logger.log(`MFA enabled for user ${event.email} using method: ${event.mfaMethod}`);

      // TODO: Send security confirmation email
      // TODO: Update user security score
      // TODO: Award achievement/badge for security-conscious users

      this.logger.debug(`MFA enabled event processed for user: ${event.userId}`);
    } catch (error) {
      this.logger.error(
        `Failed to process user.mfa.enabled event for user ${event.userId}: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  // ============================================
  // MFA DISABLED HANDLERS
  // ============================================

  /**
   * EventEmitter2 handler for MFA disabled
   */
  @OnEvent('user.mfa.disabled')
  handleMfaDisabledLegacy(event: UserMfaDisabledEvent): void {
    this.processMfaDisabled(event);
  }

  /**
   * Shared logic: Handle MFA disabled events
   * Alert for security downgrade
   */
  private processMfaDisabled(event: UserMfaDisabledEvent): void {
    try {
      this.logger.warn(`MFA disabled for user ${event.email}`);

      // TODO: Send security warning email
      // TODO: Alert admins for high-value merchant accounts
      // TODO: Update user security score

      this.logger.debug(`MFA disabled event processed for user: ${event.userId}`);
    } catch (error) {
      this.logger.error(
        `Failed to process user.mfa.disabled event for user ${event.userId}: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }
}
