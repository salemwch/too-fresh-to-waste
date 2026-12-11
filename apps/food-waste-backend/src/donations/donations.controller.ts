import { UserRole } from '@foodwaste/shared';
import {
  Body,
  Controller,
  Get,
  Post,
  UseGuards,
  Logger,
  HttpStatus,
  HttpCode,
} from '@nestjs/common';
import { ApiBearerAuth, ApiExtraModels, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Types } from 'mongoose';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { nullableRef } from '../common/dto/nullable-object';
import { Public } from '../common/decorators/public.decorator';

import { DonationsService } from './donations.service';
import {
  ChooseDonationGoalDto,
  DonationChoiceResponseDto,
  PendingDonationsResponseDto,
} from './dto/donation-choice.dto';
import { DonationStatsResponseDto, UserDonationStatsResponseDto } from './dto/donation-stats.dto';

/**
 * DonationsController
 * Handles HTTP endpoints for donation statistics and user impact tracking
 * Enterprise-grade with Swagger documentation and authentication
 */
@ApiTags('Donations')
@Controller('donations')
export class DonationsController {
  private readonly logger = new Logger(DonationsController.name);

  constructor(private readonly donationsService: DonationsService) {}

  /**
   * GET /donations/stats
   * Public endpoint - Get current donation pool statistics
   * Used by frontend to display community impact metrics
   */
  @Public()
  @Get('stats')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'The donation fund: five goals and the single-pool fields',
    description:
      'goals: every goal in sequence order with its current round; pendingAmount: the order gifts still waiting for their goal; autoGoalCategory: where an unchosen gift goes now; the all-time totals. The single-pool fields (totalDonations, season, activeGoalCategory, ...) describe the ACTIVE pool of autoGoalCategory, for the app versions already installed, or a round stored as SEASON_COMPLETE before the pool started looping. data is null while neither exists. Read only: it never creates a pool. Public, no authentication.',
  })
  @ApiExtraModels(DonationStatsResponseDto)
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'The fund, or null when no pool is shown',
    schema: nullableRef(DonationStatsResponseDto),
  })
  @ApiResponse({
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    description: 'Failed to retrieve donation statistics',
  })
  async getCurrentDonationStats(): Promise<{
    message: string;
    data: DonationStatsResponseDto | null;
  }> {
    this.logger.log('Fetching current donation pool statistics');

    try {
      const stats = await this.donationsService.findCurrentStats();
      return {
        message: 'Donation statistics retrieved successfully',
        data: stats,
      };
    } catch (error) {
      this.logger.error('Error fetching donation stats', error);
      throw error;
    }
  }

  /**
   * GET /donations/user/stats
   * Protected endpoint - Get user-specific donation statistics
   * Requires authentication
   */
  @UseGuards(JwtAuthGuard)
  @Get('user/stats')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get user donation statistics',
    description:
      'Retrieve personalized donation statistics for the authenticated user including total contributions, badges earned, and rank among contributors. Requires authentication.',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'User donation statistics retrieved successfully',
    type: UserDonationStatsResponseDto,
  })
  @ApiResponse({
    status: HttpStatus.UNAUTHORIZED,
    description: 'User not authenticated',
  })
  @ApiResponse({
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    description: 'Failed to retrieve user statistics',
  })
  async getUserDonationStats(
    @CurrentUser('userId') userId: string,
  ): Promise<{ message: string; data: UserDonationStatsResponseDto }> {
    this.logger.log(`Fetching donation statistics for user ${userId}`);

    try {
      const userObjectId = new Types.ObjectId(userId);
      const stats = await this.donationsService.getUserStats(userObjectId);
      return {
        message: 'User donation statistics retrieved successfully',
        data: stats,
      };
    } catch (error) {
      this.logger.error(`Error fetching user stats for ${userId}`, error);
      throw error;
    }
  }

  /**
   * GET /donations/me/pending
   * The caller's gifts waiting for their goal (the Profile badge and card).
   */
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.CONSUMER)
  @Get('me/pending')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary: "The caller's gifts waiting for their goal",
    description:
      'How many of the caller’s order gifts still wait for a goal, their total, the earliest deadline (completion + 24 h; past it the sequence rule chooses), and the goal the rule would choose now. Read only. Consumers only.',
  })
  @ApiResponse({ status: HttpStatus.OK, type: PendingDonationsResponseDto })
  @ApiResponse({ status: HttpStatus.UNAUTHORIZED, description: 'Not signed in' })
  @ApiResponse({ status: HttpStatus.FORBIDDEN, description: 'Not a consumer account' })
  async getPendingDonations(
    @CurrentUser('userId') userId: string,
  ): Promise<{ message: string; data: PendingDonationsResponseDto }> {
    const pending = await this.donationsService.getPendingDonations(new Types.ObjectId(userId));
    return { message: 'Pending donations retrieved', data: pending };
  }

  /**
   * POST /donations/me/choice
   * The customer's goal for every gift of theirs still waiting. Final.
   */
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.CONSUMER)
  @Post('me/choice')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Choose the goal of every gift waiting',
    description:
      'Every gift of the caller still waiting for its goal goes to the goal named, at once; what fills a round goes to that goal’s next round. The choice is final: a gift already given its goal (by an earlier choice or by the sequence rule after 24 h) is not moved. Consumers only.',
  })
  @ApiResponse({ status: HttpStatus.OK, type: DonationChoiceResponseDto })
  @ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'category is not a goal' })
  @ApiResponse({ status: HttpStatus.UNAUTHORIZED, description: 'Not signed in' })
  @ApiResponse({ status: HttpStatus.FORBIDDEN, description: 'Not a consumer account' })
  @ApiResponse({
    status: HttpStatus.CONFLICT,
    description: 'DONATION_NOTHING_PENDING: no gift of the caller waits for its goal',
  })
  async chooseGoal(
    @CurrentUser('userId') userId: string,
    @Body() dto: ChooseDonationGoalDto,
  ): Promise<{ message: string; data: DonationChoiceResponseDto }> {
    const chosen = await this.donationsService.chooseGoal(new Types.ObjectId(userId), dto.category);
    return { message: 'Donation goal chosen', data: chosen };
  }

  /**
   * GET /donations/health
   * Health check endpoint for monitoring
   */
  @Public()
  @Get('health')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Health check for donations service',
    description: 'Simple health check endpoint to verify the donations service is operational',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Service is healthy',
  })
  healthCheck(): { status: string; timestamp: string } {
    return {
      status: 'healthy',
      timestamp: new Date().toISOString(),
    };
  }
}
