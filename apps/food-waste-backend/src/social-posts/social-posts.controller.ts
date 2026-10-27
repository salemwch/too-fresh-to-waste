import { UserRole } from '@foodwaste/shared';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AuthenticatedRequest } from '../common/decorators/get-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { ObjectIdParam } from '../common/pipes/object-id.pipe';
import { RateLimitGuard } from '../common/validators/RateLimitGuard';
import {
  ApproveSocialPostDto,
  RefuseSocialPostDto,
  SocialPostBoxDto,
  SocialPostClaimViewDto,
  SocialPostQueueDto,
  SocialPostQueueQueryDto,
  SubmitSocialPostDto,
} from './dto/social-post.dto';
import { SocialPostsService } from './social-posts.service';

/** A customer's post link for the latest bag they received. */
@ApiTags('Social posts')
@Controller('social-posts')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.CONSUMER)
export class SocialPostsController {
  constructor(private readonly socialPostsService: SocialPostsService) {}

  @Get('me')
  @ApiOperation({ summary: 'The link box: the latest bag received, and the link sent for it' })
  @ApiResponse({ status: 200, type: SocialPostBoxDto })
  async getBox(@Request() req: AuthenticatedRequest) {
    const box = await this.socialPostsService.getBox(req.user.userId);
    return { message: 'Social post box retrieved', data: box };
  }

  @Post()
  @UseGuards(RateLimitGuard)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Send a post link for the latest bag received' })
  @ApiResponse({ status: 201, type: SocialPostClaimViewDto })
  @ApiResponse({
    status: 400,
    description: 'SOCIAL_POST_LINK_INVALID or SOCIAL_POST_TAGS_NOT_CONFIRMED',
  })
  @ApiResponse({
    status: 409,
    description: 'SOCIAL_POST_NOT_OPEN, SOCIAL_POST_ALREADY_SENT or SOCIAL_POST_LINK_USED',
  })
  async submit(@Body() dto: SubmitSocialPostDto, @Request() req: AuthenticatedRequest) {
    const claim = await this.socialPostsService.submit(req.user.userId, dto);
    return { message: 'Social post sent for check', data: claim };
  }
}

/** Admins and moderators check each link, then approve or refuse it. */
@ApiTags('Social posts (moderation)')
@Controller('social-posts/moderation')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.MODERATOR)
export class SocialPostsModerationController {
  constructor(private readonly socialPostsService: SocialPostsService) {}

  @Get()
  @ApiOperation({ summary: 'The links to check (pending), or those decided' })
  @ApiResponse({ status: 200, type: SocialPostQueueDto })
  async queue(@Query() query: SocialPostQueueQueryDto) {
    const { items, total, page, limit, points } = await this.socialPostsService.queue(query);
    const totalPages = Math.max(1, Math.ceil(total / limit));
    return {
      message: 'Social posts retrieved',
      data: { items, points },
      meta: { page, limit, total, totalPages, hasNext: page < totalPages, hasPrev: page > 1 },
    };
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Approve a link as a video or a photo; its points are added' })
  @ApiResponse({ status: 200, type: SocialPostClaimViewDto })
  @ApiResponse({
    status: 409,
    description:
      'SOCIAL_POST_ALREADY_DECIDED, SOCIAL_POST_ORDER_NOT_ELIGIBLE or SOCIAL_POST_ALREADY_PAID',
  })
  async approve(
    @ObjectIdParam('id') id: string,
    @Body() dto: ApproveSocialPostDto,
    @Request() req: AuthenticatedRequest,
  ) {
    const claim = await this.socialPostsService.approve(id, req.user.userId, dto.kind);
    return { message: 'Social post approved', data: claim };
  }

  @Post(':id/refuse')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Refuse a link with a reason; the bag can be shared again' })
  @ApiResponse({ status: 200, type: SocialPostClaimViewDto })
  @ApiResponse({ status: 409, description: 'SOCIAL_POST_ALREADY_DECIDED' })
  async refuse(
    @ObjectIdParam('id') id: string,
    @Body() dto: RefuseSocialPostDto,
    @Request() req: AuthenticatedRequest,
  ) {
    const claim = await this.socialPostsService.refuse(id, req.user.userId, dto.reason);
    return { message: 'Social post refused', data: claim };
  }
}
