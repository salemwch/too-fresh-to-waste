import { Process, Processor } from '@nestjs/bull';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Job } from 'bull';
import { Model, Types } from 'mongoose';

import { QueueConcurrency } from '../../common/constants/queue-concurrency.constant';
import { DonationBadge, UserDonation, UserDonationDocument } from '../schemas/user-donation.schema';

/**
 * Queued after a gift is recorded, once per gift (job id `post-donation-<id>`).
 * Contributors are no longer counted here: the transaction that credits a
 * pool counts them. A job queued before that change still carries `poolId`,
 * which is ignored.
 */
export interface PostDonationJobData {
  userId: string;
  donationId: string;
}

@Injectable()
@Processor('donations')
export class DonationProcessor {
  private readonly logger = new Logger(DonationProcessor.name);

  constructor(
    @InjectModel(UserDonation.name)
    private readonly userDonationModel: Model<UserDonationDocument>,
  ) {}

  @Process({ name: 'post-donation', concurrency: QueueConcurrency.DONATIONS })
  async handlePostDonation(job: Job<PostDonationJobData>): Promise<void> {
    const userId = new Types.ObjectId(job.data.userId);
    const donationId = new Types.ObjectId(job.data.donationId);

    await this.assignBadges(userId, donationId);
  }

  /**
   * Badge assignment based on cumulative donation history.
   * Non-critical: errors are logged but never propagate to Bull.
   */
  private async assignBadges(userId: Types.ObjectId, donationId: Types.ObjectId): Promise<void> {
    try {
      const userDonations = await this.userDonationModel.find({ userId }).select('amount').lean();

      const totalDonated = userDonations.reduce((sum, d) => sum + d.amount, 0);
      const contributionCount = userDonations.length;

      const badges: DonationBadge[] = [];
      if (contributionCount >= 1) {
        badges.push(DonationBadge.FIRST_STEP);
      }
      if (contributionCount >= 10) {
        badges.push(DonationBadge.COMMUNITY_HELPER);
      }
      if (totalDonated >= 50) {
        badges.push(DonationBadge.IMPACT_MAKER);
      }
      if (totalDonated >= 100) {
        badges.push(DonationBadge.FOOD_HERO);
      }
      if (totalDonated >= 500) {
        badges.push(DonationBadge.CHAMPION);
      }

      if (badges.length > 0) {
        await this.userDonationModel.findByIdAndUpdate(donationId, { badgesEarned: badges });
      }
    } catch (error) {
      this.logger.error(`Failed to assign badges for user ${userId}`, error);
      // intentionally not re-thrown — badge failure must not fail the job
    }
  }
}
