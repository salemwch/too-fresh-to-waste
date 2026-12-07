import { UserRole } from '@foodwaste/shared';
import { Controller, Get, Query, UseGuards, UseInterceptors } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiParam } from '@nestjs/swagger';

import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { LoggingInterceptor } from '../../common/interceptors/loggin.interceptor';
import { ObjectIdParam } from '../../common/pipes/object-id.pipe';
import { IsoDateQuery, LimitQuery, PageQuery } from '../../common/pipes/query-params.pipe';
import { ModerationLogQueryDto } from '../dtos/moderation-log-query.dto';
import { AdminOnlyModerationGuard, ModerationAccessGuard } from '../guards/moderation-access.guard';
import { ModerationLogService } from '../services/moderation-log.service';

@ApiTags('Moderation - Logs')
@ApiBearerAuth()
@Controller('moderation/logs')
@UseGuards(JwtAuthGuard)
@UseInterceptors(LoggingInterceptor)
export class ModerationLogController {
  constructor(private readonly moderationLogService: ModerationLogService) {}

  @Get()
  @ApiOperation({ summary: 'Get moderation logs (Admin only)' })
  @ApiResponse({ status: 200, description: 'Moderation logs retrieved successfully' })
  @ApiResponse({ status: 403, description: 'Admin access required' })
  @UseGuards(AdminOnlyModerationGuard)
  async getModerationLogs(
    @Query() queryDto: ModerationLogQueryDto,
    @PageQuery() page: number,
    @LimitQuery({ default: 20, max: 100 }) limit: number,
    @IsoDateQuery('startDate') startDate?: Date,
    @IsoDateQuery('endDate') endDate?: Date,
  ) {
    const filters = {
      ...(queryDto.level !== undefined ? { level: queryDto.level } : {}),
      ...(queryDto.category !== undefined ? { category: queryDto.category } : {}),
      ...(queryDto.performedBy !== undefined ? { performedBy: queryDto.performedBy } : {}),
      ...(queryDto.targetId !== undefined ? { targetId: queryDto.targetId } : {}),
      ...(queryDto.isAutomated !== undefined ? { isAutomated: queryDto.isAutomated } : {}),
      ...(queryDto.tags !== undefined ? { tags: queryDto.tags } : {}),
      ...(startDate !== undefined ? { startDate } : {}),
      ...(endDate !== undefined ? { endDate } : {}),
    };
    const pagination = {
      page,
      limit,
      sortBy: queryDto.sortBy ?? 'createdAt',
      sortOrder: queryDto.sortOrder ?? 'desc',
    };

    const result = await this.moderationLogService.getModerationLogs(filters, pagination);

    return {
      success: true,
      message: 'Moderation logs retrieved successfully',
      data: result.logs,
      pagination: {
        page: pagination.page,
        limit: pagination.limit,
        total: result.total,
        totalPages: result.totalPages,
      },
    };
  }

  @Get('user/:userId/history')
  @ApiOperation({ summary: 'Get moderation history for a specific user' })
  @ApiParam({ name: 'userId', description: 'User ID to get history for' })
  @ApiResponse({ status: 200, description: 'User moderation history retrieved successfully' })
  @ApiResponse({ status: 400, description: 'Invalid user ID format' })
  @ApiResponse({ status: 403, description: 'Insufficient permissions' })
  @UseGuards(ModerationAccessGuard)
  async getUserModerationHistory(
    @ObjectIdParam('userId') userId: string,
    @LimitQuery({ default: 10, max: 50 }) limit: number,
    @CurrentUser('role') userRole?: UserRole,
  ) {
    const history = await this.moderationLogService.getUserModerationHistory(userId, limit);

    // Filter sensitive information for moderators
    const filteredHistory =
      userRole === UserRole.MODERATOR
        ? history.map(log => ({
            level: log.level,
            category: log.category,
            action: log.action,
            description: log.description,
            createdAt: (log as { createdAt?: Date }).createdAt,
            isAutomated: log.isAutomated,
            tags: log.tags,
            // Remove sensitive fields like IP addresses, full request context
            performedBy: log.performedBy,
          }))
        : history;

    return {
      success: true,
      message: 'User moderation history retrieved successfully',
      data: filteredHistory,
    };
  }

  @Get('statistics')
  @ApiOperation({ summary: 'Get moderation statistics (Admin only)' })
  @ApiResponse({ status: 200, description: 'Moderation statistics retrieved successfully' })
  @ApiResponse({ status: 403, description: 'Admin access required' })
  @UseGuards(AdminOnlyModerationGuard)
  async getModerationStatistics(
    @IsoDateQuery('startDate') startDate?: Date,
    @IsoDateQuery('endDate') endDate?: Date,
  ) {
    const statistics = await this.moderationLogService.getModerationStatistics(startDate, endDate);

    return {
      success: true,
      message: 'Moderation statistics retrieved successfully',
      data: {
        ...statistics,
        dateRange: {
          startDate: startDate?.toISOString(),
          endDate: endDate?.toISOString(),
        },
      },
    };
  }

  @Get('my-activity')
  @ApiOperation({ summary: 'Get current moderator activity log' })
  @ApiResponse({ status: 200, description: 'Moderator activity retrieved successfully' })
  @ApiResponse({ status: 403, description: 'Moderation access required' })
  @UseGuards(ModerationAccessGuard)
  async getMyModerationActivity(
    @CurrentUser('userId') userId: string,
    @LimitQuery({ default: 20, max: 100 }) limit: number,
    @IsoDateQuery('startDate') startDate?: Date,
    @IsoDateQuery('endDate') endDate?: Date,
  ) {
    const filters = {
      performedBy: userId,
      ...(startDate !== undefined ? { startDate } : {}),
      ...(endDate !== undefined ? { endDate } : {}),
    };

    const pagination = {
      page: 1,
      limit,
      sortBy: 'createdAt' as const,
      sortOrder: 'desc' as const,
    };

    const result = await this.moderationLogService.getModerationLogs(filters, pagination);

    return {
      success: true,
      message: 'Your moderation activity retrieved successfully',
      data: result.logs,
      pagination: {
        total: result.total,
        showing: result.logs.length,
      },
    };
  }
}
