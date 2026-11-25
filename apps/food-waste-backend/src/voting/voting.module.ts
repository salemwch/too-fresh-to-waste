import { Module, forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { CommonModule } from '../common/common.module';
import { Establishment, EstablishmentSchema } from '../establishments/schemas/establishment.schema';
import { LoyaltyModule } from '../loyalty/loyalty.module';
import { PrizeClaim, PrizeClaimSchema } from '../loyalty/schemas/prize-claim.schema';
import { NotificationsModule } from '../notifications/notifications.module';
import { User, UserSchema } from '../users/schemas/user.schema';

import { Counter, CounterSchema } from './schemas/counter.schema';
import {
  SeasonStandingDraft,
  SeasonStandingDraftSchema,
} from './schemas/season-standing-draft.schema';
import {
  SeasonQualifyReminder,
  SeasonQualifyReminderSchema,
} from './schemas/season-qualify-reminder.schema';
import { SeasonStanding, SeasonStandingSchema } from './schemas/season-standing.schema';
import { Vote, VoteSchema } from './schemas/vote.schema';
import { VotingAuditLog, VotingAuditLogSchema } from './schemas/voting-audit-log.schema';
import { VotingCycle, VotingCycleSchema } from './schemas/voting-cycle.schema';
import { VotingEligibility, VotingEligibilitySchema } from './schemas/voting-eligibility.schema';
import { PrizeImageAdminController } from './prize-image-admin.controller';
import { VotingAdminController } from './voting-admin.controller';
import { VotingController } from './voting.controller';
import { VotingCron } from './voting.cron';
import { SeasonWinnerNoticeProcessor } from './processors/season-winner-notice.processor';
import { PrizeImageCleanupService } from './services/prize-image-cleanup.service';
import { SeasonProgressService } from './services/season-progress.service';
import { SeasonQualifyReminderService } from './services/season-qualify-reminder.service';
import { SeasonRolloverService } from './services/season-rollover.service';
import { SeasonStandingsService } from './services/season-standings.service';
import { SeasonWinnerNotifier } from './services/season-winner-notifier.service';
import { VotingPrizeAdminService } from './services/voting-prize-admin.service';
import { VotingPrizeService } from './services/voting-prize.service';
import { PrizeImageSweepTask } from './tasks/prize-image-sweep.task';
import { SeasonLiveWinnersTask } from './tasks/season-live-winners.task';
import { SeasonWinnerNoticeSweepTask } from './tasks/season-winner-notice-sweep.task';
import { VotingService } from './voting.service';

@Module({
  imports: [
    // VotingCron injects CronLockService from CommonModule, which is not
    // @Global — without this import Nest cannot resolve it.
    CommonModule,
    MongooseModule.forFeature([
      { name: VotingCycle.name, schema: VotingCycleSchema },
      { name: Vote.name, schema: VoteSchema },
      { name: VotingEligibility.name, schema: VotingEligibilitySchema },
      { name: VotingAuditLog.name, schema: VotingAuditLogSchema },
      { name: Counter.name, schema: CounterSchema },
      { name: SeasonStanding.name, schema: SeasonStandingSchema },
      // The freeze's working rows (SeasonStandingsService).
      { name: SeasonStandingDraft.name, schema: SeasonStandingDraftSchema },
      { name: SeasonQualifyReminder.name, schema: SeasonQualifyReminderSchema },
      { name: PrizeClaim.name, schema: PrizeClaimSchema },
      { name: Establishment.name, schema: EstablishmentSchema },
      { name: User.name, schema: UserSchema },
    ]),
    forwardRef(() => LoyaltyModule),
    NotificationsModule,
  ],
  controllers: [VotingController, VotingAdminController, PrizeImageAdminController],
  providers: [
    VotingService,
    VotingCron,
    VotingPrizeService,
    VotingPrizeAdminService,
    SeasonStandingsService,
    SeasonWinnerNotifier,
    SeasonWinnerNoticeProcessor,
    SeasonWinnerNoticeSweepTask,
    SeasonProgressService,
    SeasonQualifyReminderService,
    SeasonRolloverService,
    SeasonLiveWinnersTask,
    PrizeImageCleanupService,
    PrizeImageSweepTask,
  ],
  // SeasonStandingsService: the discount claim (LoyaltyModule) ranks a closed
  // season from the same frozen standings as the grand prize.
  exports: [
    VotingService,
    VotingPrizeService,
    VotingPrizeAdminService,
    SeasonStandingsService,
    SeasonProgressService,
  ],
})
export class VotingModule {}
