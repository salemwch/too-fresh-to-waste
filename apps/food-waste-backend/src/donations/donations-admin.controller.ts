import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  Patch,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';

import { AdminOnlyGuard } from '../admin/guards/admin-only.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';

import { DonationsService } from './donations.service';
import { DonationGoalHistoryDto } from './dto/donation-history.dto';
import { DonationGoalsOverviewDto } from './dto/donation-stats.dto';
import { UpdateDonationGoalsDto } from './dto/update-donation-goals.dto';

/**
 * The admin's view of the donation fund: five goals open at once (owner,
 * 2026-12-11), each with its own price and count. Moving "the active goal"
 * and restarting a round meant something only while one goal was funded at a
 * time; both are gone.
 */
@ApiTags('Admin - Donations')
@Controller('admin/donations')
@UseGuards(JwtAuthGuard, AdminOnlyGuard)
@ApiBearerAuth()
export class DonationsAdminController {
  private readonly logger = new Logger(DonationsAdminController.name);

  constructor(private readonly donationsService: DonationsService) {}

  /**
   * GET /admin/donations/pool
   * The five goals, read only.
   */
  @Get('pool')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'The five donation goals (admin)',
    description:
      'Every goal in sequence order with its current round, the money waiting for its goal, where an unchosen gift goes now, and the all-time totals. Read only: a goal with no open round is shown empty at the round its first gift would open, and is not opened.',
  })
  @ApiResponse({ status: HttpStatus.OK, type: DonationGoalsOverviewDto })
  async getActivePool(): Promise<{ message: string; data: DonationGoalsOverviewDto }> {
    const goals = await this.donationsService.getGoalsOverview();
    return { message: 'Donation goals retrieved', data: goals };
  }

  /**
   * PATCH /admin/donations/pool
   * Each goal's item price and count.
   */
  @Patch('pool')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Set goals' item price and count (admin)",
    description:
      'Each goal named takes its new price and count, in one transaction. Its current round takes the new target at once; a round whose balance already reaches it is funded and the next round opens with the rest. Answers the five goals as they stand after the write.',
  })
  @ApiResponse({ status: HttpStatus.OK, type: DonationGoalsOverviewDto })
  @ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    description:
      'A goal named twice, an invalid price or count, or a field that is not a goal setting',
  })
  async updatePool(
    @Body() dto: UpdateDonationGoalsDto,
    @CurrentUser('userId') adminId: string,
  ): Promise<{ message: string; data: DonationGoalsOverviewDto }> {
    this.logger.log(`Admin ${adminId} updating donation goals: ${JSON.stringify(dto)}`);
    const goals = await this.donationsService.updateGoalSettings(dto.categoryPricing);
    return { message: 'Donation goals updated', data: goals };
  }

  /**
   * GET /admin/donations/history
   * The past rounds of each goal.
   */
  @Get('history')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Past donation rounds by goal (admin)',
    description:
      'Every goal with a past round, in sequence order, its rounds newest first. The open rounds are not history: they are in GET /admin/donations/pool.',
  })
  @ApiResponse({ status: HttpStatus.OK, type: [DonationGoalHistoryDto] })
  async getDonationHistory(): Promise<{ message: string; data: DonationGoalHistoryDto[] }> {
    const history = await this.donationsService.getDonationHistory();
    return { message: 'Donation history retrieved successfully', data: history };
  }
}
