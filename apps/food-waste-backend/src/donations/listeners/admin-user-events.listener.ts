import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { AdminUserDeletedEvent } from '../../common/events/admin-user.events';
import { DonationsService } from '../donations.service';
import { UserDonation, UserDonationDocument } from '../schemas/user-donation.schema';

@Injectable()
export class AdminUserEventsListener {
  private readonly logger = new Logger('DonationsAdminUserEventsListener');

  constructor(
    @InjectModel(UserDonation.name)
    private readonly userDonationModel: Model<UserDonationDocument>,
    private readonly donationsService: DonationsService,
  ) {}

  // ============================================
  // USER DELETED HANDLERS (no restore — financial records)
  // ============================================

  @OnEvent('admin.user.deleted')
  async handleUserDeletedLegacy(event: AdminUserDeletedEvent): Promise<void> {
    await this.allocatePendingGifts(event);
    await this.softDeleteUserDonations(event);
  }

  // ============================================
  // PRIVATE METHODS
  // ============================================

  /**
   * A closed account's gifts still waiting for their goal are allocated by the
   * sequence rule now (owner, 2026-12-11), before they are soft-deleted. A
   * failure is logged: the sweep allocates a soft-deleted PENDING gift at its
   * deadline all the same.
   */
  private async allocatePendingGifts(event: AdminUserDeletedEvent): Promise<void> {
    try {
      const allocated = await this.donationsService.allocatePendingForUser(
        new Types.ObjectId(event.userId),
      );
      if (allocated > 0) {
        this.logger.log(`Allocated ${allocated} waiting gift(s) of closed account ${event.userId}`);
      }
    } catch (error) {
      this.logger.error(
        `Waiting gifts of closed account ${event.userId} were not allocated; the sweep allocates them at their deadline`,
        error,
      );
    }
  }

  private async softDeleteUserDonations(event: AdminUserDeletedEvent): Promise<void> {
    try {
      const now = new Date();
      // The event carries the id as a string, and `userId` is a Mixed path
      // (@Prop({ type: Types.ObjectId }) is not cast by @nestjs/mongoose), so a
      // string filter never matches the stored ObjectId. Cast it here; an id
      // that is not an ObjectId throws into the catch below and touches nothing.
      const result = await this.userDonationModel
        .updateMany(
          { userId: new Types.ObjectId(event.userId), isDeleted: { $ne: true } },
          {
            $set: {
              isDeleted: true,
              deletedAt: now,
              deletedBy: event.adminId,
            },
          },
        )
        .setOptions({ includeDeleted: true });

      if (result.modifiedCount > 0) {
        this.logger.log(
          `Soft-deleted ${result.modifiedCount} donation(s) for user ${event.userId}`,
        );
      }
    } catch (error) {
      this.logger.error(`Failed to soft-delete donations for user ${event.userId}`, error);
    }
  }
}
