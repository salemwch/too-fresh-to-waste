/**
 * User Events Listener for Loyalty Module
 * Handles user-related events to manage loyalty program interactions
 *
 * @module loyalty/listeners
 */

import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import * as Sentry from '@sentry/node';

import {
  USER_REFERRAL_SUBMITTED_EVENT,
  UserReferralSubmittedEvent,
  UserRegisteredEvent,
} from '../../common/events';
import { GamificationService } from '../services/gamification.service';
import { ReferralSettlementService } from '../services/referral-settlement.service';

@Injectable()
export class UserEventsListener {
  private readonly logger = new Logger(UserEventsListener.name);

  constructor(
    private readonly gamificationService: GamificationService,
    private readonly referralSettlement: ReferralSettlementService,
  ) {}

  // ============================================
  // USER REGISTERED HANDLERS
  // ============================================

  @OnEvent('user.registered')
  async handleUserRegisteredLegacy(event: UserRegisteredEvent): Promise<void> {
    await this.processUserRegistration(event);
  }

  /**
   * A referral code an account names after its registration (a merchant
   * Google take-over). Processed as at registration: the referred-identity
   * record makes a second delivery, or a code after one already counted, a
   * no-op, so the referrer is paid at most once.
   */
  @OnEvent(USER_REFERRAL_SUBMITTED_EVENT)
  async handleReferralSubmitted(event: UserReferralSubmittedEvent): Promise<void> {
    await this.processReferral(
      event.referralCode,
      event.userId,
      event.email,
      event.phoneNumber,
      event.role,
    );
  }

  private async processUserRegistration(event: UserRegisteredEvent): Promise<void> {
    const { userId, role, referralCode } = event;

    if (role !== 'merchant') {
      try {
        await this.gamificationService.createLoyaltyAccountForNewUser(userId);
        this.logger.log(`Loyalty account created for user: ${userId}`);
      } catch (error) {
        this.logger.error(
          `Failed to create loyalty account for ${userId}: ${error instanceof Error ? error.message : 'Unknown error'}`,
        );
      }
    }

    if (referralCode) {
      await this.processReferral(referralCode, userId, event.email, event.phoneNumber, role);
    }
  }

  private async processReferral(
    referralCode: string,
    userId: string,
    email: string,
    phone: string | undefined,
    role: string,
  ): Promise<void> {
    try {
      const referrerAccount = await this.gamificationService.findReferrerByCode(referralCode);
      if (!referrerAccount) {
        Sentry.captureMessage(`[REFERRAL] code="${referralCode}" NOT FOUND`, 'error');
        return;
      }

      if (referrerAccount.userId.toString() === userId) {
        Sentry.captureMessage(`[REFERRAL] self-referral blocked for ${userId}`, 'error');
        return;
      }

      const referredAs = role === 'merchant' ? 'merchant' : 'consumer';
      const isNewIdentity = await this.gamificationService.checkAndRecordReferredIdentity(
        email,
        phone,
        userId,
        referrerAccount.userId.toString(),
        referredAs,
      );

      if (!isNewIdentity) {
        Sentry.captureMessage(`[REFERRAL] anti-fraud blocked email=${email}`, 'error');
        return;
      }

      // Recorded, then paid at once when the person has already joined: a
      // Google sign-up is confirmed at creation, a shop may be approved before
      // its owner names a code. Otherwise the confirmation or the approval pays it.
      if (role === 'merchant') {
        await this.gamificationService.registerBusinessReferral(
          referrerAccount.userId.toString(),
          userId,
        );
        await this.referralSettlement.settleBusinessReferral(userId);
      } else {
        await this.gamificationService.registerFriendReferral(
          referrerAccount.userId.toString(),
          userId,
        );
        await this.referralSettlement.settleFriendReferral(userId);
      }

      Sentry.captureMessage(
        `[REFERRAL] SUCCESS: ${userId} referred by ${referrerAccount.userId} (code: ${referralCode})`,
        'info',
      );
    } catch (error) {
      Sentry.captureException(error, {
        tags: { flow: 'referral' },
        extra: { referralCode, userId, email, role },
      });
      this.logger.error(
        `Failed to process referral "${referralCode}" for ${userId}: ${error instanceof Error ? error.message : 'Unknown error'}`,
      );
    }
  }
}
