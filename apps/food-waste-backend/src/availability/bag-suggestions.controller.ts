import { UserRole } from '@foodwaste/shared';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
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
import { BagSuggestionsService } from './bag-suggestions.service';
import { BagSuggestionDto, DismissBagSuggestionDto } from './dto/bag-suggestion.dto';
import { BAG_SUGGESTION_DISMISS_DAYS, BAG_SUGGESTION_MIN_DAYS } from './utils/bag-suggestion.util';

const FORBIDDEN =
  'DAILY_BAGS_UNAVAILABLE (the feature is off), FORBIDDEN (not shop staff), ESTABLISHMENT_NOT_YOURS';

/**
 * Daily bag suggestions, beside today's bags: an offer made by hand that
 * comes back day after day, offered as a daily bag. Accepting one is
 * `POST /establishments/:id/bag-listings` with its `listing` fields.
 */
@ApiTags('🏪 Establishments Management')
@Controller()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.MERCHANT, UserRole.LOCATION_MANAGER)
export class BagSuggestionsController {
  constructor(private readonly suggestions: BagSuggestionsService) {}

  @Get('establishments/:id/bag-listings/suggestions')
  @ApiOperation({
    summary: 'Daily bags the shop could set up',
    description: `Each Surprise Bag offer made by hand (no bag listing) that went on sale on at least ${BAG_SUGGESTION_MIN_DAYS} consecutive Tunis days, the last today or yesterday, as the same offer (the same title, whatever the case and spacing, and the same items), with no active bag of that name and no "Not now" in the last ${BAG_SUGGESTION_DISMISS_DAYS} days. \`listing\` holds the fields of POST /establishments/{id}/bag-listings, from the latest offer. Reading changes nothing.`,
  })
  @ApiResponse({ status: 200, description: 'Most recent first', type: [BagSuggestionDto] })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  @ApiResponse({ status: 404, description: 'ESTABLISHMENT_NOT_FOUND' })
  async list(@ObjectIdParam('id') id: string, @Request() req: AuthenticatedRequest) {
    const data = await this.suggestions.suggestions(id, req.user);
    return { message: 'Daily bag suggestions', data };
  }

  @Post('establishments/:id/bag-listings/suggestions/dismiss')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Not now, for a daily bag suggestion',
    description: `Hides the suggestion for the shop, on every device, for ${BAG_SUGGESTION_DISMISS_DAYS} days; then it comes back if the offer still does. A key the shop is not shown changes nothing.`,
  })
  @ApiResponse({ status: 200, description: 'The suggestions left', type: [BagSuggestionDto] })
  @ApiResponse({ status: 400, description: 'VALIDATION_FAILED: not a suggestion key' })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  @ApiResponse({ status: 404, description: 'ESTABLISHMENT_NOT_FOUND' })
  async dismiss(
    @ObjectIdParam('id') id: string,
    @Body() dto: DismissBagSuggestionDto,
    @Request() req: AuthenticatedRequest,
  ) {
    const data = await this.suggestions.dismiss(id, dto.key, req.user);
    return { message: 'Suggestion dismissed', data };
  }
}
