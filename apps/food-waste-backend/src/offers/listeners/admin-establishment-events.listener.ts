import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import {
  AdminEstablishmentReactivatedEvent,
  ADMIN_ESTABLISHMENT_APPROVED_EVENT,
  AdminEstablishmentApprovedEvent,
} from '../../common/events/admin-establishment.events';

/**
 * Listener for admin establishment events in the Offers module: logs
 * reactivations and approvals. A suspension's offers are withdrawn by
 * StoreStopService, in the admin request itself, with the store's orders.
 */
@Injectable()
export class AdminEstablishmentEventsListener {
  private readonly logger = new Logger(AdminEstablishmentEventsListener.name);

  // ============================================
  // ESTABLISHMENT REACTIVATED HANDLERS
  // ============================================

  /**
   * EventEmitter2 handler for establishment reactivation
   */
  @OnEvent('admin.establishment.reactivated')
  handleEstablishmentReactivatedLegacy(event: AdminEstablishmentReactivatedEvent): void {
    this.logEstablishmentReactivation(event);
  }

  /**
   * Shared logic: Log establishment reactivation (offers remain deactivated until merchant reactivates)
   */
  private logEstablishmentReactivation(event: AdminEstablishmentReactivatedEvent): void {
    try {
      this.logger.log(
        `Establishment ${event.establishmentId} (${event.establishmentName}) reactivated by admin ${event.adminEmail}.`,
      );

      // Log notification - offers remain deactivated until merchant reactivates them
      this.logger.log(
        `Establishment ${event.establishmentId} reactivated. Offers remain deactivated until merchant reviews and reactivates them.`,
      );

      // Optional: Send notification to merchant about reactivation
      // The notification service will handle this via its own listener
    } catch (error) {
      this.logger.error(
        `Error handling reactivation for establishment ${event.establishmentId}:`,
        error,
      );
    }
  }

  // ============================================
  // ESTABLISHMENT APPROVED HANDLERS
  // ============================================

  /**
   * EventEmitter2 handler for establishment approval
   */
  @OnEvent(ADMIN_ESTABLISHMENT_APPROVED_EVENT)
  handleEstablishmentApprovedLegacy(event: AdminEstablishmentApprovedEvent): void {
    this.logEstablishmentApproval(event);
  }

  /**
   * Shared logic: Log establishment approval (merchant can now create offers)
   */
  private logEstablishmentApproval(event: AdminEstablishmentApprovedEvent): void {
    try {
      this.logger.log(
        `Establishment ${event.establishmentId} (${event.establishmentName}) approved by admin ${event.adminEmail}. Merchant can now create offers.`,
      );

      // Log approval - merchant can now start creating offers
      this.logger.log(
        `Establishment ${event.establishmentId} approved. Owner ${event.ownerId} can now create and publish offers.`,
      );
    } catch (error) {
      this.logger.error(
        `Error logging establishment approval for ${event.establishmentId}:`,
        error,
      );
    }
  }
}
