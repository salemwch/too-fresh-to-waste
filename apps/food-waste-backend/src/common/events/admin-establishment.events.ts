import type { EstablishmentStatus } from '@foodwaste/shared';

import { SYSTEM_ACTOR_EMAIL } from '../constants/system-actor.constant';

/**
 * The names a store's plan events are published under: the trial-expiry scan
 * and the admin's trial extension emit them, and `TrialExpiryListener` tells
 * the owner. One name per event, so the two sides cannot drift.
 */
export const STORE_PLAN_EVENTS = {
  trialExpiringSoon: 'establishment.trial.expiring_soon',
  trialExpired: 'establishment.trial.expired',
  trialExtended: 'establishment.trial.extended',
  subscriptionExpired: 'establishment.subscription.expired',
} as const;

/**
 * Base class for all admin establishment-related events
 * Provides common properties for audit trails and tracing
 */
export abstract class BaseAdminEstablishmentEvent {
  public readonly timestamp: Date;
  public readonly correlationId?: string | undefined;

  constructor(
    public readonly establishmentId: string,
    public readonly adminId: string,
    public readonly adminEmail: string,
    public readonly reason?: string,
    correlationId?: string,
  ) {
    this.timestamp = new Date();
    this.correlationId = correlationId;
  }
}

/**
 * The name `AdminEstablishmentApprovedEvent` is published under
 * (`EstablishmentManagementService`) and listened to (offers, loyalty
 * referrals): one constant, so the sides cannot drift.
 */
export const ADMIN_ESTABLISHMENT_APPROVED_EVENT = 'admin.establishment.approved';

/**
 * Emitted when an admin approves an establishment application
 * Triggers: search indexing, merchant onboarding, notification, analytics
 */
export class AdminEstablishmentApprovedEvent extends BaseAdminEstablishmentEvent {
  constructor(
    establishmentId: string,
    adminId: string,
    adminEmail: string,
    public readonly establishmentName: string,
    public readonly ownerId: string,
    public readonly adminNotes?: string,
    correlationId?: string,
  ) {
    super(establishmentId, adminId, adminEmail, undefined, correlationId);
  }
}

/**
 * Emitted when an admin rejects an establishment application
 * Triggers: notification to owner, analytics tracking
 */
export class AdminEstablishmentRejectedEvent extends BaseAdminEstablishmentEvent {
  constructor(
    establishmentId: string,
    adminId: string,
    adminEmail: string,
    public readonly establishmentName: string,
    public readonly ownerId: string,
    public readonly rejectionReason: string,
    public readonly adminNotes?: string,
    correlationId?: string,
  ) {
    super(establishmentId, adminId, adminEmail, rejectionReason, correlationId);
  }
}

/**
 * Emitted when an admin changes an establishment's status
 * Triggers: offer status updates, notification, search re-indexing
 */
export class AdminEstablishmentStatusChangedEvent extends BaseAdminEstablishmentEvent {
  constructor(
    establishmentId: string,
    adminId: string,
    adminEmail: string,
    public readonly previousStatus: EstablishmentStatus,
    public readonly newStatus: EstablishmentStatus,
    reason?: string,
    correlationId?: string,
  ) {
    super(establishmentId, adminId, adminEmail, reason, correlationId);
  }
}

/**
 * Emitted when an admin suspends an establishment
 * Triggers: deactivate all offers, cancel reservations, notify customers, search update
 */
export class AdminEstablishmentSuspendedEvent extends BaseAdminEstablishmentEvent {
  constructor(
    establishmentId: string,
    adminId: string,
    adminEmail: string,
    public readonly establishmentName: string,
    public readonly ownerId: string,
    public readonly suspensionReason: string,
    public readonly reactivationDate?: Date,
    public readonly adminNotes?: string,
    correlationId?: string,
  ) {
    super(establishmentId, adminId, adminEmail, suspensionReason, correlationId);
  }
}

/**
 * Emitted when an admin reactivates a suspended establishment
 * Triggers: enable offers, notification, search re-indexing, analytics
 */
export class AdminEstablishmentReactivatedEvent extends BaseAdminEstablishmentEvent {
  constructor(
    establishmentId: string,
    adminId: string,
    adminEmail: string,
    public readonly establishmentName: string,
    public readonly ownerId: string,
    reason?: string,
    correlationId?: string,
  ) {
    super(establishmentId, adminId, adminEmail, reason, correlationId);
  }
}

/**
 * Emitted when an admin verifies establishment documents
 * Triggers: status update, notification, badge assignment
 */
export class AdminEstablishmentVerifiedEvent extends BaseAdminEstablishmentEvent {
  constructor(
    establishmentId: string,
    adminId: string,
    adminEmail: string,
    public readonly establishmentName: string,
    public readonly ownerId: string,
    correlationId?: string,
  ) {
    super(establishmentId, adminId, adminEmail, 'Documents verified', correlationId);
  }
}

/**
 * Emitted when an admin schedules establishment reactivation
 * Triggers: queue job scheduling, notification to owner
 */
export class AdminEstablishmentReactivationScheduledEvent extends BaseAdminEstablishmentEvent {
  constructor(
    establishmentId: string,
    adminId: string,
    adminEmail: string,
    public readonly reactivationDate: Date,
    correlationId?: string,
  ) {
    super(establishmentId, adminId, adminEmail, 'Reactivation scheduled', correlationId);
  }
}

/**
 * Emitted by the daily scanner when a merchant's free trial is within 2 days of expiry
 * Triggers: email + in-app warning notification
 */
export class EstablishmentTrialExpiringSoonEvent extends BaseAdminEstablishmentEvent {
  constructor(
    establishmentId: string,
    public readonly establishmentName: string,
    public readonly ownerId: string,
    public readonly trialEndsAt: Date,
    public readonly daysRemaining: number,
    correlationId?: string,
  ) {
    super(establishmentId, 'system', SYSTEM_ACTOR_EMAIL, 'Trial expiring soon', correlationId);
  }
}

/**
 * Emitted by the daily scanner when a merchant's free trial has expired and was auto-suspended
 * Triggers: notification to owner, analytics, offer creation block (via subscriptionStatus flag)
 */
export class EstablishmentTrialExpiredEvent extends BaseAdminEstablishmentEvent {
  constructor(
    establishmentId: string,
    public readonly establishmentName: string,
    public readonly ownerId: string,
    public readonly trialEndedAt: Date,
    /** What the stop in force does with the open orders: false when an admin's stop keeps them. */
    public readonly openOrdersCancelled: boolean,
    correlationId?: string,
  ) {
    super(establishmentId, 'system', SYSTEM_ACTOR_EMAIL, 'Trial expired', correlationId);
  }
}

/**
 * Emitted by the trial-expiry scan when a paid period ended and the store was
 * stopped (after its stop was settled).
 * Triggers: notification to owner (TrialExpiryListener)
 */
export class EstablishmentSubscriptionExpiredEvent extends BaseAdminEstablishmentEvent {
  constructor(
    establishmentId: string,
    public readonly establishmentName: string,
    public readonly ownerId: string,
    public readonly expiredAt: Date,
    /** What the stop in force does with the open orders: false when an admin's stop keeps them. */
    public readonly openOrdersCancelled: boolean,
    correlationId?: string,
  ) {
    super(establishmentId, 'system', SYSTEM_ACTOR_EMAIL, 'Subscription expired', correlationId);
  }
}

/**
 * Emitted when an admin extends a merchant's free trial (after it is saved
 * and audited).
 * Triggers: the owner's email when `notifyOwner` (TrialExpiryListener)
 */
export class EstablishmentTrialExtendedEvent extends BaseAdminEstablishmentEvent {
  constructor(
    establishmentId: string,
    adminId: string,
    adminEmail: string,
    public readonly establishmentName: string,
    public readonly ownerId: string,
    public readonly previousTrialEndsAt: Date | undefined,
    public readonly newTrialEndsAt: Date,
    /** The admin's "notify the merchant" choice (`ExtendTrialDto.sendNotification`). */
    public readonly notifyOwner: boolean,
    correlationId?: string,
  ) {
    super(establishmentId, adminId, adminEmail, 'Trial extended', correlationId);
  }
}

/**
 * Emitted when an admin marks an establishment as paid (trial bypass)
 * Triggers: notification to owner, audit log, analytics
 */
export class EstablishmentMarkedAsPaidEvent extends BaseAdminEstablishmentEvent {
  constructor(
    establishmentId: string,
    adminId: string,
    adminEmail: string,
    public readonly establishmentName: string,
    public readonly ownerId: string,
    correlationId?: string,
  ) {
    super(establishmentId, adminId, adminEmail, 'Marked as paid', correlationId);
  }
}
