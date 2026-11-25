import { PointReasonCode, UserRole } from '@foodwaste/shared';
import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { GetUser } from '../common/decorators/get-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { PRODUCT_WEBSITE_URL } from '../common/constants/product.constant';

import {
  CreateLoyaltyAccountDto,
  AddPointsDto,
  DonatePointsDto,
  DonatePointsResponseDto,
  UpdateLeaderboardConsentDto,
} from './dto/loyalty-account.dto';
import { HeroWallConsentResponseDto, UpdateHeroWallDto } from './dto/hero-wall.dto';
import { LoyaltyAccountResponseDto } from './dto/loyalty-account-response.dto';
import { ClaimDiscountDto, PrizeClaimResponseDto } from './dto/prize-claim.dto';
import { MarkLockedInSeenDto, SeasonProgressResponseDto } from './dto/season-progress.dto';
import { LoyaltyService } from './loyalty.service';
import { GamificationService } from './services/gamification.service';
import { HeroWallService } from './services/hero-wall.service';
import { PrizeClaimService } from './services/prize-claim.service';
import { ObjectIdParam } from '../common/pipes/object-id.pipe';
import { SeasonProgressService } from '../voting/services/season-progress.service';

/**
 * LoyaltyController
 * Handles loyalty program endpoints including points, badges, tiers, donations, and gamification
 */
@ApiTags('Loyalty')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('loyalty')
export class LoyaltyController {
  constructor(
    private readonly loyaltyService: LoyaltyService,
    private readonly gamificationService: GamificationService,
    private readonly prizeClaimService: PrizeClaimService,
    private readonly heroWallService: HeroWallService,
    private readonly seasonProgress: SeasonProgressService,
  ) {}

  // =============================================================================
  // CORE LOYALTY ENDPOINTS
  // =============================================================================

  @Post('account')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create loyalty account' })
  @ApiResponse({ status: 201, description: 'Loyalty account created successfully' })
  @ApiResponse({ status: 400, description: 'Account already exists' })
  async createAccount(@Body() createDto: CreateLoyaltyAccountDto, @GetUser('id') userId: string) {
    createDto.userId = userId;
    const account = await this.loyaltyService.createLoyaltyAccount(createDto);
    return { message: 'Loyalty account created successfully', data: account };
  }

  @Get('account')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get user loyalty account' })
  @ApiResponse({
    status: 200,
    description: 'Loyalty account retrieved successfully',
    type: LoyaltyAccountResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Loyalty account not found' })
  async getAccount(@GetUser('id') userId: string) {
    const account = await this.loyaltyService.getLoyaltyAccountWithImpact(userId);
    return { message: 'Loyalty account retrieved successfully', data: account };
  }

  @Get('stats')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get loyalty statistics' })
  @ApiResponse({ status: 200, description: 'Loyalty statistics retrieved successfully' })
  async getStats(@GetUser('id') userId: string) {
    const stats = await this.loyaltyService.getLoyaltyStats(userId);
    return { message: 'Loyalty statistics retrieved successfully', data: stats };
  }

  @Post('points/add/:userId')
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Add points to user account (Admin only)' })
  @ApiResponse({ status: 200, description: 'Points added successfully' })
  @ApiResponse({ status: 403, description: 'Forbidden - Admin role required' })
  async addPoints(@ObjectIdParam('userId') userId: string, @Body() addPointsDto: AddPointsDto) {
    // The admin's reason is free text: stored as typed, and shown as typed.
    const result = await this.loyaltyService.addPoints(userId, addPointsDto, {
      code: PointReasonCode.ADMIN_ADJUSTMENT,
    });
    return result;
  }

  // =============================================================================
  // DONATION ENDPOINTS
  // =============================================================================

  @Post('donate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Donate points to community food relief',
    description:
      'Convert loyalty points to TND and donate to the community food relief pool. 500 points = 5 TND.',
  })
  @ApiResponse({
    status: 200,
    description: 'Points donated successfully',
    type: DonatePointsResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Insufficient points' })
  @ApiResponse({ status: 404, description: 'Loyalty account not found' })
  async donatePoints(
    @GetUser('id') userId: string,
    @Body() donateDto: DonatePointsDto,
  ): Promise<DonatePointsResponseDto> {
    const result = await this.loyaltyService.donatePoints(userId, donateDto);
    return result;
  }

  @Get('donations/history')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get user donation history',
    description: 'Retrieve the history of points donated by the user to community food relief',
  })
  @ApiResponse({ status: 200, description: 'Donation history retrieved successfully' })
  @ApiResponse({ status: 404, description: 'Loyalty account not found' })
  async getDonationHistory(@GetUser('id') userId: string) {
    const history = await this.loyaltyService.getDonationHistory(userId);
    return { message: 'Donation history retrieved successfully', data: history };
  }

  // =============================================================================
  // GAMIFICATION: REFERRAL CODE
  // =============================================================================

  @Get('referral-code')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get or generate referral code',
    description: "Get the user's unique referral code for sharing with friends and businesses",
  })
  @ApiResponse({ status: 200, description: 'Referral code retrieved successfully' })
  async getReferralCode(@GetUser('id') userId: string) {
    const code = await this.gamificationService.getReferralCode(userId);
    return { message: 'Referral code retrieved successfully', data: { referralCode: code } };
  }

  @Get('referral-link')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get full referral link for sharing',
    description: "Returns the user's referral link URL for sharing with friends and businesses",
  })
  @ApiResponse({ status: 200, description: 'Referral link retrieved successfully' })
  async getReferralLink(@GetUser('id') userId: string) {
    const code = await this.gamificationService.getReferralCode(userId);
    const referralLink = `${PRODUCT_WEBSITE_URL}/r/${code}`;
    return {
      message: 'Referral link retrieved successfully',
      data: { referralCode: code, referralLink },
    };
  }

  // =============================================================================
  // GAMIFICATION: STATS
  // =============================================================================

  @Get('gamification')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get gamification progress',
    description: "Get user's progress on all gamification features: referrals, streaks, reviews",
  })
  @ApiResponse({ status: 200, description: 'Gamification stats retrieved successfully' })
  async getGamificationStats(@GetUser('id') userId: string) {
    const stats = await this.gamificationService.getGamificationStats(userId);
    return { message: 'Gamification stats retrieved successfully', data: stats };
  }

  // =============================================================================
  // GAMIFICATION: LOGIN STREAK (called by auth service, but can also check manually)
  // =============================================================================

  @Post('login-streak')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Record daily login for streak',
    description:
      'Record a login for daily streak tracking. Awards 2 pts/day for 10-day streaks (max 120 pts per season)',
  })
  @ApiResponse({ status: 200, description: 'Login recorded' })
  async recordLogin(@GetUser('id') userId: string) {
    const result = await this.gamificationService.recordDailyLogin(userId);
    return {
      streakDays: result.streakDays,
      pointsAwarded: result.pointsAwarded,
      message:
        result.pointsAwarded > 0
          ? `Day ${result.streakDays} streak! +${result.pointsAwarded} points`
          : `Day ${result.streakDays} streak (already logged in today or max reached)`,
    };
  }

  // =============================================================================
  // LEADERBOARD
  // =============================================================================

  @Get('leaderboard/neighborhood')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get leaderboard neighborhood',
    description:
      'Returns ±5 users around the caller on the leaderboard. Useful for users ranked beyond the browsable top 200.',
  })
  @ApiResponse({ status: 200, description: 'Neighborhood retrieved successfully' })
  @ApiResponse({ status: 404, description: 'User not found on leaderboard' })
  async getNeighborhood(@GetUser('id') userId: string) {
    const around = await this.loyaltyService.getNeighborhood(userId);
    const { entries } = await this.seasonProgress.markPrizeNow(around);
    const data = { ...around, entries };
    return { message: 'Neighborhood retrieved successfully', data };
  }

  @Get('leaderboard/champion')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get current leaderboard champion',
    description: 'Returns lightweight data for the #1 ranked user. Cached for 5 minutes.',
  })
  @ApiResponse({ status: 200, description: 'Champion retrieved successfully' })
  async getChampion() {
    const data = await this.loyaltyService.getChampion();
    return { message: 'Champion retrieved successfully', data };
  }

  @Get('leaderboard')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get loyalty leaderboard',
    description:
      "Returns top users ranked by total loyalty points. Also returns the calling user's entry when they fall outside the top N.",
  })
  @ApiResponse({ status: 200, description: 'Leaderboard retrieved successfully' })
  async getLeaderboard(
    @GetUser('id') userId: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    const parsedLimit = limit ? Math.min(Math.max(parseInt(limit, 10) || 50, 1), 100) : 50;
    const parsedOffset = offset ? Math.max(parseInt(offset, 10) || 0, 0) : 0;
    const page = await this.loyaltyService.getLeaderboard(userId, parsedLimit, parsedOffset);
    const data = { ...page, ...(await this.seasonProgress.markPrizeNow(page)) };
    return { message: 'Leaderboard retrieved successfully', data };
  }

  // =============================================================================
  // SEASON PROGRESS (the grand prize bag bar)
  // =============================================================================

  @Get('season-progress')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "The caller's race for the season's grand prize",
    description:
      'Bags saved this season against its minimum, rank, and whether the caller would win the ' +
      'grand prize now or once qualified. data is null when no season is in play.',
  })
  @ApiResponse({ status: 200, description: 'Season progress', type: SeasonProgressResponseDto })
  async getSeasonProgress(@GetUser('id') userId: string): Promise<SeasonProgressResponseDto> {
    const data = await this.seasonProgress.progressOf(userId);
    return { message: 'Season progress retrieved', data };
  }

  @Post('season-progress/locked-in-seen')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Record that the "spot locked in" sheet was shown for the season in play',
    description: 'Recorded only while cycleId is still the season in play.',
  })
  @ApiResponse({ status: 204, description: 'Recorded (nothing to record with no season in play)' })
  async markLockedInSeen(
    @GetUser('id') userId: string,
    @Body() dto: MarkLockedInSeenDto,
  ): Promise<void> {
    await this.seasonProgress.markLockedInSeen(userId, dto.cycleId);
  }

  // =============================================================================
  // LEADERBOARD CONSENT
  // =============================================================================

  @Patch('leaderboard-consent')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Set leaderboard display preference',
    description:
      'Save whether the user wants to appear with their real name/photo or as Anonymous. ' +
      'Must be called at least once before the user appears in the leaderboard.',
  })
  @ApiResponse({ status: 200, description: 'Leaderboard consent saved successfully' })
  async updateLeaderboardConsent(
    @GetUser('id') userId: string,
    @Body() dto: UpdateLeaderboardConsentDto,
  ) {
    await this.loyaltyService.updateLeaderboardConsent(userId, dto.showRealName);
    return {
      message: 'Leaderboard consent saved successfully',
      data: { showRealName: dto.showRealName },
    };
  }

  // =============================================================================
  // HEROES WALL CONSENT
  // =============================================================================

  @Patch('hero-wall')
  @UseGuards(RolesGuard)
  @Roles(UserRole.CONSUMER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Set Heroes Wall consent',
    description:
      'Whether the user appears on the public Heroes Wall (first name, last initial, city, bags ' +
      'saved) and whether their photo is shown. Both off by default; showPhoto is stored as ' +
      'false whenever optedIn is false. Takes effect on the next request to GET /heroes.',
  })
  @ApiResponse({
    status: 200,
    description: 'Heroes Wall consent saved',
    type: HeroWallConsentResponseDto,
  })
  @ApiResponse({ status: 400, description: 'optedIn or showPhoto missing or not a boolean' })
  @ApiResponse({ status: 403, description: 'Only consumers can appear on the Heroes Wall' })
  @ApiResponse({ status: 404, description: 'Loyalty account not found' })
  async updateHeroWall(
    @GetUser('id') userId: string,
    @Body() dto: UpdateHeroWallDto,
  ): Promise<HeroWallConsentResponseDto> {
    const data = await this.heroWallService.updateConsent(userId, dto);
    return { message: 'Heroes Wall consent saved successfully', data };
  }

  // =============================================================================
  // PRIZE CLAIMS
  // =============================================================================

  @Get('prize-claim/status')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get prize claim status',
    description:
      'Check whether the user is eligible to claim a prize and whether they already have.',
  })
  @ApiResponse({ status: 200, description: 'Prize claim status retrieved' })
  async getPrizeClaimStatus(@GetUser('id') userId: string) {
    const data = await this.prizeClaimService.getClaimStatus(userId);
    return { message: 'Prize claim status retrieved', data };
  }

  @Post('prize-claim/discount')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Claim discount prize (rank 4+, or everyone if the goal was missed)',
    description:
      'Ranks below the season recipientCount choose a partner business to receive the season discount from (VotingCycle.discountPercent, 10 unless the admin set another); the claim stores that percent. A season without a grand prize pays its top ranks a discount here too.',
  })
  @ApiResponse({ status: 201, description: 'Discount prize claimed', type: PrizeClaimResponseDto })
  @ApiResponse({ status: 400, description: 'Not eligible or challenge not ended' })
  @ApiResponse({ status: 409, description: 'Already claimed' })
  async claimDiscount(@GetUser('id') userId: string, @Body() dto: ClaimDiscountDto) {
    const data = await this.prizeClaimService.claimDiscount(userId, dto.establishmentId);
    return { message: 'Discount prize claimed successfully', data };
  }
}
