/**
 * User Domain Events
 * Events emitted by the users module for cross-module communication
 *
 * @module common/events
 */

/**
 * Emitted when a new user successfully registers
 * Listeners: Loyalty (signup bonus), Notifications (welcome email), Analytics
 */
export class UserRegisteredEvent {
  constructor(
    public readonly userId: string,
    public readonly email: string,
    public readonly role: string,
    public readonly registeredAt: Date,
    public readonly phoneNumber?: string | undefined,
    public readonly referralCode?: string | undefined,
  ) {}
}

/**
 * The name `UserReferralSubmittedEvent` is emitted under (GoogleAuthService)
 * and listened to (loyalty UserEventsListener): one constant, so the two
 * cannot drift apart.
 */
export const USER_REFERRAL_SUBMITTED_EVENT = 'user.referral-submitted';

/**
 * Emitted when an account that already went through `user.registered` names a
 * referral code afterwards: a merchant Google take-over of an unverified
 * email sign-up. Listeners: Loyalty (the same referral processing as at
 * registration; its identity record makes a second claim a no-op). Not a
 * second registration: nothing else listens.
 */
export class UserReferralSubmittedEvent {
  constructor(
    public readonly userId: string,
    public readonly email: string,
    public readonly role: string,
    public readonly referralCode: string,
    public readonly phoneNumber?: string | undefined,
  ) {}
}

/**
 * Emitted when a user requests data deletion (GDPR compliance)
 * Listeners: Orders, Favorites, Reviews, Notifications, Analytics
 */
export class UserDataDeletionRequestedEvent {
  constructor(
    public readonly userId: string,
    public readonly requestedAt: Date,
    public readonly reason?: string,
  ) {}
}

/**
 * Emitted when user data deletion is completed
 * For audit trail and notification purposes
 */
export class UserDataDeletionCompletedEvent {
  constructor(
    public readonly userId: string,
    public readonly completedAt: Date,
    public readonly deletedRecords: {
      orders: number;
      favorites: number;
      reviews: number;
      notifications: number;
    },
  ) {}
}
