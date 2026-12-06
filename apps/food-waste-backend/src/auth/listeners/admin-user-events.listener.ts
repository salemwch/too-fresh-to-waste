import { UserStatus } from '@foodwaste/shared';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import {
  AdminUserSuspendedEvent,
  AdminUserBlockedEvent,
  AdminUserDeletedEvent,
  AdminUserActivatedEvent,
  AdminUserStatusChangedEvent,
  type SessionsEndedInWrite,
} from '../../common/events/admin-user.events';
import { CLOSED_ACCOUNT_STATUSES } from '../../users/constants/closed-account-statuses.constant';
import { UsersService } from '../../users/user.service';
import { TokenService } from '../services/token.service';

/**
 * Statuses an administrator can set without a dedicated event. Suspended and
 * blocked have their own; these arrive only as `admin.user.status_changed`.
 */
const STATUSES_ENDING_SESSIONS: ReadonlySet<UserStatus> = new Set([
  UserStatus.PENDING,
  ...CLOSED_ACCOUNT_STATUSES,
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
 * A failure is not swallowed: it is thrown, and Nest's event emitter logs it
 * at error level (`suppressErrors` defaults to true). An account that could
 * not be revoked must not look revoked.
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
  private async endAllSessions(
    userId: string,
    reason: string,
    sessionsEnded?: SessionsEndedInWrite,
  ): Promise<void> {
    if (sessionsEnded !== undefined) {
      // The status write already bumped the version: every token issued
      // before it is refused. Bumping again here, or revoking every refresh
      // token, would also end a session signed in since (the account set back
      // to ACTIVE before this listener ran). Only the older families end.
      const ended = await this.tokenService.revokeTokensBefore(userId, sessionsEnded, reason);
      this.logger.log(`Ended the sessions of ${userId} older than its status change (${ended})`);
      return;
    }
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
   * EventEmitter2 handler for user suspension
   */
  @OnEvent('admin.user.suspended')
  async handleUserSuspendedLegacy(event: AdminUserSuspendedEvent): Promise<void> {
    await this.revokeUserSessions(event.userId, event.adminEmail, 'suspended', event.sessionsEnded);
  }

  /**
   * Shared logic: Revoke all sessions when user is suspended
   */
  private async revokeUserSessions(
    userId: string,
    adminEmail: string,
    reason: 'suspended' | 'blocked' | 'deleted',
    sessionsEnded?: SessionsEndedInWrite,
  ): Promise<void> {
    try {
      this.logger.log(`User ${userId} ${reason} by admin ${adminEmail}. Revoking all sessions.`);

      await this.endAllSessions(userId, `Account ${reason} by an administrator`, sessionsEnded);

      this.logger.log(`Successfully revoked all sessions for ${reason} user ${userId}`);
    } catch (error) {
      this.logger.error(`Failed to revoke sessions for ${reason} user ${userId}:`, error);
      // Thrown on: the admin operation itself is already done (the event is
      // emitted after it), so the failure must reach the error log.
      throw error;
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
    await this.revokeUserSessions(event.userId, event.adminEmail, 'blocked', event.sessionsEnded);
    this.logger.warn(
      `SECURITY: All sessions revoked for blocked user ${event.userId}. Reason: ${event.blockReason}`,
    );
  }

  // ============================================
  // USER DELETED HANDLERS
  // ============================================

  /**
   * EventEmitter2 handler for user deletion
   */
  @OnEvent('admin.user.deleted')
  async handleUserDeletedLegacy(event: AdminUserDeletedEvent): Promise<void> {
    await this.cleanupUserAuthData(event.userId, event.adminEmail, event.hardDelete);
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
   * EventEmitter2 handler for user activation
   */
  @OnEvent('admin.user.activated')
  handleUserActivatedLegacy(event: AdminUserActivatedEvent): void {
    this.logger.log(
      `User ${event.userId} activated by admin ${event.adminEmail}. User can now log in again.`,
    );
  }

  // ============================================
  // OTHER STATUS CHANGES
  // ============================================

  /**
   * EventEmitter2 handler for every status change. Acts only on the
   * statuses with no dedicated event: setting an account to PENDING, DELETED
   * or ANONYMIZED used to leave every session running, and moving it back to
   * ACTIVE resumed them.
   */
  @OnEvent('admin.user.status_changed')
  async handleUserStatusChangedLegacy(event: AdminUserStatusChangedEvent): Promise<void> {
    await this.endSessionsForStatus(event);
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
      event.sessionsEnded,
    );
  }
}
