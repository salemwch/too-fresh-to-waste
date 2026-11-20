import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiExtraModels,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';

import { AdminOnlyGuard } from '../admin/guards/admin-only.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { nullableRef } from '../common/dto/nullable-object';

import { DonationsService } from './donations.service';
import { DonationStatsResponseDto } from './dto/donation-stats.dto';
import { ResetDonationPoolDto } from './dto/reset-donation-pool.dto';
import { UpdateDonationPoolDto } from './dto/update-donation-pool.dto';

@ApiTags('Admin - Donations')
@Controller('admin/donations')
@UseGuards(JwtAuthGuard, AdminOnlyGuard)
@ApiBearerAuth()
export class DonationsAdminController {
  private readonly logger = new Logger(DonationsAdminController.name);

  constructor(private readonly donationsService: DonationsService) {}

  /**
   * GET /admin/donations/pool
   * The pool the fund shows (admin view), read only. A round stored while the
   * old season stop waited for an admin is shown as SEASON_COMPLETE until the
   * next donation continues it.
   */
  @Get('pool')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get the shown donation pool (admin)',
    description:
      'The active pool, or a round stored as SEASON_COMPLETE before the pool started looping (the next donation continues it). data is null when neither exists (no donation yet, or only funded or archived pools). Never creates a pool.',
  })
  @ApiExtraModels(DonationStatsResponseDto)
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'The shown pool, or null when there is none',
    schema: nullableRef(DonationStatsResponseDto),
  })
  async getActivePool(): Promise<{
    message: string;
    data: DonationStatsResponseDto | null;
  }> {
    const stats = await this.donationsService.findCurrentStats();
    return {
      message: 'Active donation pool retrieved',
      data: stats,
    };
  }

  /**
   * PATCH /admin/donations/pool
   * Update the active donation pool (targetAmount, cause)
   */
  @Patch('pool')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update active donation pool (admin)' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Donation pool updated',
    type: DonationStatsResponseDto,
  })
  async updatePool(
    @Body() dto: UpdateDonationPoolDto,
    @CurrentUser('userId') adminId: string,
  ): Promise<{ message: string; data: DonationStatsResponseDto }> {
    this.logger.log(`Admin ${adminId} updating donation pool: ${JSON.stringify(dto)}`);
    const stats = await this.donationsService.updateActivePool(dto);
    return {
      message: 'Donation pool updated successfully',
      data: stats,
    };
  }

  /**
   * POST /admin/donations/pool/reset
   * The admin's restart: archive every pool and start a new round at the
   * first goal. Nothing else ends a round: the pool loops on its own. The
   * body names the round the admin saw; another round shown now is a 409.
   */
  @Post('pool/reset')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Restart the pool at the first goal, as a new round (admin)',
    description:
      'Archives every pool not yet archived (the money stays pledged) and resets the goal prices to their defaults. Only the round named in the body is restarted: when the pool shown now is another round (another admin restarted it, or a donation finished the round), nothing changes and the answer is 409 CONFLICT.',
  })
  // Optional: a restart with no pool shown names no round.
  @ApiBody({ type: ResetDonationPoolDto, required: false })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'The first goal of the new round',
    type: DonationStatsResponseDto,
  })
  @ApiResponse({
    status: HttpStatus.CONFLICT,
    description: 'The pool shown now is not the round named (code CONFLICT)',
  })
  async resetPool(
    @Body() dto: ResetDonationPoolDto,
    @CurrentUser('userId') adminId: string,
  ): Promise<{ message: string; data: DonationStatsResponseDto }> {
    this.logger.log(`Admin ${adminId} resetting donation pool (round ${dto.season ?? 'none'})`);
    const stats = await this.donationsService.resetPool(dto.season);
    return {
      message: 'Donation pool reset successfully',
      data: stats,
    };
  }

  @Get('history')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get donation pool history grouped by round (admin)' })
  @ApiResponse({ status: HttpStatus.OK, description: 'Donation history retrieved' })
  async getDonationHistory(): Promise<{
    message: string;
    data: Array<{
      season: number;
      pools: Array<{
        _id: string;
        activeGoalCategory: string;
        targetAmount: number;
        currentAmount: number;
        status: string;
        cause: string;
        startDate: string;
        archivedAt?: string;
        contributorCount: number;
        mealCount: number;
        goalIndex: number;
        completedGoals: string[];
      }>;
    }>;
  }> {
    const history = await this.donationsService.getDonationHistory();
    return {
      message: 'Donation history retrieved successfully',
      data: history,
    };
  }
}
