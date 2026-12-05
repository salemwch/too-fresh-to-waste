import { UserRole } from '@foodwaste/shared';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AuthenticatedRequest } from '../common/decorators/get-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { ObjectIdParam } from '../common/pipes/object-id.pipe';
import { DailyBagsService } from './daily-bags.service';
import { DailyBagDto, DailyBagQuantityDto } from './dto/daily-bag.dto';

const FORBIDDEN =
  'DAILY_BAGS_UNAVAILABLE (the feature is off), FORBIDDEN (not shop staff), ESTABLISHMENT_NOT_YOURS';

/** What every decision on today's bags may be told: the day is closed to it. */
const CLOSED_DAY =
  'DAILY_BAG_WINDOW_OVER, DAILY_BAG_SWITCHED_OFF, DAILY_BAG_SETUP_NEEDED, DAILY_BAG_VALUE_PROMISE';

/** Today's Surprise Bags: what the shop sees and decides for each bag today, and putting it on sale. */
@ApiTags('🏪 Establishments Management')
@Controller()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.MERCHANT, UserRole.LOCATION_MANAGER)
export class DailyBagsController {
  constructor(private readonly dailyBags: DailyBagsService) {}

  @Get('establishments/:id/bag-listings/today')
  @ApiOperation({
    summary: "The shop's Surprise Bags today",
    description:
      'Each bag with where it stands today (derived on each read; reading changes nothing), in the order of the bag list.',
  })
  @ApiResponse({ status: 200, description: 'Today', type: [DailyBagDto] })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  @ApiResponse({ status: 404, description: 'ESTABLISHMENT_NOT_FOUND' })
  async today(@ObjectIdParam('id') id: string, @Request() req: AuthenticatedRequest) {
    const data = await this.dailyBags.today(id, req.user);
    return { message: "Today's Surprise Bags", data };
  }

  @Patch('bag-listings/:id/today')
  @ApiOperation({
    summary: "Change today's number of bags",
    description:
      'Before the bags go on sale it beats the week’s number, also on a day the week leaves off. Once on sale it is the offer’s total: never below the bags booked or collected, sold out at exactly those, back on sale above them; booked bags do not block it. Nothing changes after the pickup ends.',
  })
  @ApiResponse({ status: 200, description: 'The bag today', type: DailyBagDto })
  @ApiResponse({
    status: 400,
    description: `${CLOSED_DAY}, VALIDATION_FAILED; on sale: OFFER_QUANTITY_BELOW_COMMITTED, OFFER_WINDOW_PASSED, OFFER_SLOT_CAPACITY_EXCEEDED`,
  })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  @ApiResponse({ status: 404, description: 'DAILY_BAG_NOT_FOUND, OFFER_NOT_FOUND' })
  @ApiResponse({ status: 409, description: 'DAILY_BAG_CHANGED, OFFER_CHANGED' })
  async setQuantity(
    @ObjectIdParam('id') id: string,
    @Body() dto: DailyBagQuantityDto,
    @Request() req: AuthenticatedRequest,
  ) {
    const data = await this.dailyBags.setQuantity(id, dto.quantity, req.user);
    return { message: "Today's bags changed", data };
  }

  @Patch('bag-listings/:id/today/pause')
  @ApiOperation({ summary: 'Pause the bag for today (nothing goes on sale from it today)' })
  @ApiResponse({ status: 200, description: 'The bag today', type: DailyBagDto })
  @ApiResponse({
    status: 400,
    description: `${CLOSED_DAY}, DAILY_BAG_ALREADY_PUBLISHED, DAILY_BAG_CANCELLED, DAILY_BAG_STATE_UNCHANGED`,
  })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  @ApiResponse({ status: 404, description: 'DAILY_BAG_NOT_FOUND' })
  @ApiResponse({ status: 409, description: 'DAILY_BAG_CHANGED' })
  async pause(@ObjectIdParam('id') id: string, @Request() req: AuthenticatedRequest) {
    const data = await this.dailyBags.pause(id, req.user);
    return { message: 'Surprise Bag paused for today', data };
  }

  @Patch('bag-listings/:id/today/resume')
  @ApiOperation({ summary: "Take back today's pause" })
  @ApiResponse({ status: 200, description: 'The bag today', type: DailyBagDto })
  @ApiResponse({
    status: 400,
    description: `${CLOSED_DAY}, DAILY_BAG_ALREADY_PUBLISHED, DAILY_BAG_CANCELLED, DAILY_BAG_STATE_UNCHANGED`,
  })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  @ApiResponse({ status: 404, description: 'DAILY_BAG_NOT_FOUND' })
  @ApiResponse({ status: 409, description: 'DAILY_BAG_CHANGED' })
  async resume(@ObjectIdParam('id') id: string, @Request() req: AuthenticatedRequest) {
    const data = await this.dailyBags.resume(id, req.user);
    return { message: 'Surprise Bag resumed for today', data };
  }

  @Post('bag-listings/:id/today/publish')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Put today's bags on sale now",
    description:
      'Yes, Publish and Retry: on sale at once until the pickup ends, with today’s number of bags. A day already on sale answers as it is (one live offer per bag per day; a deleted offer lets go of its day, which is then published as a new offer). A refusal by the shop’s state is recorded on the day (state failed) and returned. A cancelled day goes back on sale as the same offer while that offer’s window is open; an offer that ended answers as it is.',
  })
  @ApiResponse({ status: 200, description: 'The bag today', type: DailyBagDto })
  @ApiResponse({
    status: 400,
    description: `${CLOSED_DAY}, DAILY_BAG_PAUSED_TODAY, the offer pricing and slot codes; cancelled: OFFER_WINDOW_PASSED, OFFER_NO_BAGS_LEFT`,
  })
  @ApiResponse({
    status: 403,
    description: `${FORBIDDEN}, and the publish gate: ESTABLISHMENT_PENDING_APPROVAL, ESTABLISHMENT_SUSPENDED, ESTABLISHMENT_REJECTED, ESTABLISHMENT_INACTIVE, TRIAL_EXPIRED, SHOP_PAUSED, SHOP_PUBLISHING_STOPPED (an administrator cancelled one of the shop’s offers today); cancelled: OFFER_SUSPENDED`,
  })
  @ApiResponse({ status: 404, description: 'DAILY_BAG_NOT_FOUND' })
  async publish(@ObjectIdParam('id') id: string, @Request() req: AuthenticatedRequest) {
    const data = await this.dailyBags.publish(id, req.user);
    return { message: "Today's Surprise Bags are on sale", data };
  }
}
