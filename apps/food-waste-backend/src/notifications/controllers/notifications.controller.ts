import {
  Controller,
  Post,
  Get,
  Patch,
  Delete,
  Body,
  Query,
  Param,
  UseGuards,
  Req,
  HttpStatus,
  Logger,
  ParseEnumPipe,
  BadRequestException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiParam } from '@nestjs/swagger';
import { Request } from 'express';

import { AdminOnlyGuard } from '../../admin/guards/admin-only.guard';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { appError } from '../../common/errors/app-error';
import { createAppArrayPipe } from '../../common/errors/validation-pipe';
import {
  SendNotificationDto,
  TriggerNotificationDto,
  GetNotificationsQueryDto,
  UpdateNotificationPreferencesDto,
  AddDeviceTokenDto,
  RemoveDeviceTokenDto,
  DeviceTokenResponseDto,
  NotificationStatsQueryDto,
} from '../dto';
import {
  NotificationListResponseDto,
  SendNotificationResponseDto,
  NotificationStatsResponseDto,
  NotificationPreferencesResponseDto,
  BulkNotificationResponseDto,
  NotificationResponseDto,
} from '../dto/notification-response.dto';
import {
  ISendNotificationRequest,
  INotificationContext,
} from '../interfaces/notification.interfaces';
import { settableChannelsOf } from '../preferences/send-preference';
import type { NotificationPreferenceDocument } from '../schemas/notification-preference.schema';
import { NotificationPreferencesService } from '../services/notification-preferences.service';
import { NotificationService } from '../services/notification.service';
import { NotificationTrigger } from '../types/notification.types';
import { MAX_SEND_RECIPIENTS, recipientRequestsOf } from '../utils/recipient-requests.util';
import { ObjectIdParam } from '../../common/pipes/object-id.pipe';

type AuthRequest = Request & { user: { userId: string } };

/** 400 before anything is sent when one request would reach more than MAX_SEND_RECIPIENTS. */
function refuseOverRecipientCap(count: number): void {
  if (count > MAX_SEND_RECIPIENTS) {
    throw new BadRequestException(appError('BULK_TOO_LARGE', { max: MAX_SEND_RECIPIENTS }));
  }
}

/** One request per person named, at most MAX_SEND_RECIPIENTS in all. */
function recipientRequestsCapped(requests: ISendNotificationRequest[]): ISendNotificationRequest[] {
  const split = requests.flatMap(recipientRequestsOf);
  refuseOverRecipientCap(split.length);
  return split;
}

/**
 * A preference row as GET and PATCH answer it: every settable category through
 * the reader the send check uses (`settableChannelsOf`), so the settings show
 * what decides a send. Timestamps are absent until the first change is saved:
 * a read never creates the row.
 */
function toPreferencesResponse(
  userId: string,
  preferences: NotificationPreferenceDocument,
): NotificationPreferencesResponseDto {
  return {
    userId,
    channels: settableChannelsOf(preferences.channels),
    globalPushEnabled: preferences.globalPushEnabled,
    globalEmailEnabled: preferences.globalEmailEnabled,
    globalSmsEnabled: preferences.globalSmsEnabled,
    quietHours: preferences.quietHours,
    deviceTokens: preferences.deviceTokens,
    language: preferences.language,
    timezone: preferences.timezone,
    locationPreferences: preferences.locationPreferences,
    createdAt: preferences.createdAt ?? null,
    updatedAt: preferences.updatedAt ?? null,
  } as NotificationPreferencesResponseDto;
}

@ApiTags('Notifications')
@Controller('notifications')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class NotificationsController {
  private readonly logger = new Logger(NotificationsController.name);

  constructor(
    private readonly notificationService: NotificationService,
    private readonly preferencesService: NotificationPreferencesService,
  ) {}

  // Sends to whichever user the body names: admins only, never any session.
  @Post('send')
  @UseGuards(AdminOnlyGuard)
  @ApiOperation({ summary: 'Send a notification (Admin only)' })
  @ApiResponse({ status: HttpStatus.FORBIDDEN, description: 'Admin access required' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Notification sent successfully',
    type: SendNotificationResponseDto,
  })
  @ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'Invalid notification data' })
  async sendNotification(
    @Body() sendNotificationDto: SendNotificationDto,
  ): Promise<SendNotificationResponseDto> {
    try {
      const requests = recipientRequestsCapped([
        this.convertDtoToServiceRequest(sendNotificationDto),
      ]);
      const [only] = requests;
      if (requests.length === 1 && only !== undefined) {
        const result = await this.notificationService.sendNotification(only);
        return result;
      }
      // Several people: one send each, each through that person's preferences.
      const results = await this.notificationService.sendBulkNotification(requests);
      const failed = results.find(result => !result.success);
      return {
        success: failed === undefined,
        ...(failed?.error !== undefined ? { error: failed.error } : {}),
        results: results as SendNotificationResponseDto[],
      };
    } catch (error) {
      this.logger.error(
        `Failed to send notification: ${(error as Error).message}`,
        (error as Error).stack,
      );
      throw error;
    }
  }

  @Post('send/bulk')
  @UseGuards(AdminOnlyGuard)
  @ApiOperation({ summary: 'Send multiple notifications (Admin only)' })
  @ApiResponse({ status: HttpStatus.FORBIDDEN, description: 'Admin access required' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Bulk notifications processed',
    type: BulkNotificationResponseDto,
  })
  async sendBulkNotifications(
    // The global pipe does not look inside an array: each send is validated here.
    @Body(createAppArrayPipe(SendNotificationDto)) notifications: SendNotificationDto[],
  ): Promise<BulkNotificationResponseDto> {
    try {
      const serviceRequests = recipientRequestsCapped(
        notifications.map(dto => this.convertDtoToServiceRequest(dto)),
      );
      const results = await this.notificationService.sendBulkNotification(serviceRequests);

      return {
        totalProcessed: results.length,
        successCount: results.filter(r => r.success).length,
        failureCount: results.filter(r => !r.success).length,
        results: results as SendNotificationResponseDto[],
      };
    } catch (error) {
      this.logger.error(
        `Failed to send bulk notifications: ${(error as Error).message}`,
        (error as Error).stack,
      );
      throw error;
    }
  }

  @Post('trigger/:trigger')
  @UseGuards(AdminOnlyGuard)
  @ApiOperation({ summary: 'Send triggered notification with context (Admin only)' })
  @ApiResponse({ status: HttpStatus.FORBIDDEN, description: 'Admin access required' })
  @ApiParam({ name: 'trigger', enum: NotificationTrigger })
  @ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'Unknown trigger' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Triggered notifications sent',
    type: BulkNotificationResponseDto,
  })
  async sendTriggeredNotification(
    // A trigger outside the enum has no category to check: refused, never sent under a guess.
    @Param('trigger', new ParseEnumPipe(NotificationTrigger)) trigger: NotificationTrigger,
    @Body() context: TriggerNotificationDto,
  ): Promise<BulkNotificationResponseDto> {
    try {
      // Convert overrides to service request format if provided
      const convertedOverrides = context.overrides
        ? this.convertDtoToServiceRequest(context.overrides as SendNotificationDto)
        : undefined;
      // The people an override names are capped here; an override without a target names nobody.
      const overrideTarget: unknown = convertedOverrides?.target;
      refuseOverRecipientCap(
        convertedOverrides !== undefined && overrideTarget !== undefined
          ? recipientRequestsOf(convertedOverrides).length
          : 0,
      );

      const results = await this.notificationService.sendTriggeredNotification(
        trigger,
        context as INotificationContext,
        convertedOverrides,
      );

      return {
        totalProcessed: results.length,
        successCount: results.filter(r => r.success).length,
        failureCount: results.filter(r => !r.success).length,
        results: results as SendNotificationResponseDto[],
      };
    } catch (error) {
      this.logger.error(
        `Failed to send triggered notification: ${(error as Error).message}`,
        (error as Error).stack,
      );
      throw error;
    }
  }

  @Get()
  @ApiOperation({ summary: 'Get user notifications' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'User notifications retrieved',
    type: NotificationListResponseDto,
  })
  async getUserNotifications(
    @Req() req: AuthRequest,
    @Query() query: GetNotificationsQueryDto,
  ): Promise<NotificationListResponseDto> {
    const userId = req.user.userId;

    const { notifications, total } = await this.notificationService.getUserNotifications(userId, {
      limit: query.limit,
      offset: query.offset,
      unreadOnly: query.unreadOnly,
      type: query.type,
    });

    return {
      notifications: notifications.map(n => ({
        id: n._id.toString(),
        type: n.type,
        channel: n.channel,
        trigger: n.trigger,
        title: n.title,
        body: n.body,
        data: n.data,
        image: n.image,
        status: n.status,
        priority: n.priority,
        isRead: n.isRead,
        scheduledAt: n.scheduledAt,
        sentAt: n.sentAt,
        deliveredAt: n.deliveredAt,
        readAt: n.readAt,
        failedAt: n.failedAt,
        errorMessage: n.errorMessage,
        createdAt: n.createdAt ?? new Date(),
        updatedAt: n.updatedAt ?? new Date(),
      })) as NotificationResponseDto[],
      total,
      count: notifications.length,
      offset: query.offset ?? 0,
      limit: query.limit ?? 20,
      hasMore: (query.offset ?? 0) + notifications.length < total,
    };
  }

  @Get('unread/count')
  @ApiOperation({ summary: 'Get unread notification count' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Unread count retrieved',
    schema: { type: 'object', properties: { count: { type: 'number' } } },
  })
  async getUnreadCount(@Req() req: AuthRequest): Promise<{ count: number }> {
    const userId = req.user.userId;
    const count = await this.notificationService.getUnreadCount(userId);
    return { count };
  }

  @Patch(':id/read')
  @ApiOperation({ summary: 'Mark notification as read' })
  @ApiParam({ name: 'id', description: 'Notification ID' })
  @ApiResponse({ status: HttpStatus.OK, description: 'Notification marked as read' })
  async markAsRead(
    @Req() req: AuthRequest,
    @ObjectIdParam('id') notificationId: string,
  ): Promise<{ success: boolean }> {
    const userId = req.user.userId;
    await this.notificationService.markAsRead(notificationId, userId);
    return { success: true };
  }

  @Patch('read/all')
  @ApiOperation({ summary: 'Mark all notifications as read' })
  @ApiResponse({ status: HttpStatus.OK, description: 'All notifications marked as read' })
  async markAllAsRead(@Req() req: AuthRequest): Promise<{ success: boolean }> {
    const userId = req.user.userId;
    await this.notificationService.markAllAsRead(userId);
    return { success: true };
  }

  @Get('preferences')
  @ApiOperation({ summary: 'Get user notification preferences' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'User preferences retrieved',
    type: NotificationPreferencesResponseDto,
  })
  async getPreferences(@Req() req: AuthRequest): Promise<NotificationPreferencesResponseDto> {
    const userId = req.user.userId;
    const preferences = await this.preferencesService.getPreferences(userId);
    return toPreferencesResponse(userId, preferences);
  }

  @Patch('preferences')
  @ApiOperation({ summary: 'Update user notification preferences' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Preferences updated successfully',
    type: NotificationPreferencesResponseDto,
  })
  async updatePreferences(
    @Req() req: AuthRequest,
    @Body() updateDto: UpdateNotificationPreferencesDto,
  ): Promise<NotificationPreferencesResponseDto> {
    const userId = req.user.userId;
    const preferences = await this.preferencesService.updatePreferences(userId, updateDto);
    return toPreferencesResponse(userId, preferences);
  }

  @Post('device-token')
  @ApiOperation({ summary: 'Add device token for push notifications' })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description: 'Device token added successfully',
    type: DeviceTokenResponseDto,
  })
  async addDeviceToken(
    @Req() req: AuthRequest,
    @Body() addTokenDto: AddDeviceTokenDto,
  ): Promise<DeviceTokenResponseDto> {
    const userId = req.user.userId;
    await this.preferencesService.addDeviceToken(userId, addTokenDto.deviceToken, {
      ...(addTokenDto.platform !== undefined ? { platform: addTokenDto.platform } : {}),
      ...(addTokenDto.osPermission !== undefined ? { osPermission: addTokenDto.osPermission } : {}),
      ...(addTokenDto.offersChannel !== undefined
        ? { offersChannel: addTokenDto.offersChannel }
        : {}),
    });
    return { success: true };
  }

  @Delete('device-token')
  @ApiOperation({ summary: 'Remove device token' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Device token removed successfully',
    type: DeviceTokenResponseDto,
  })
  async removeDeviceToken(
    @Req() req: AuthRequest,
    @Body() removeTokenDto: RemoveDeviceTokenDto,
  ): Promise<DeviceTokenResponseDto> {
    const userId = req.user.userId;
    await this.preferencesService.removeDeviceToken(userId, removeTokenDto.deviceToken);
    return { success: true };
  }

  @Get('stats')
  @UseGuards(AdminOnlyGuard)
  @ApiOperation({ summary: 'Get notification statistics (Admin only)' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Notification statistics',
    type: NotificationStatsResponseDto,
  })
  @ApiResponse({ status: HttpStatus.FORBIDDEN, description: 'Admin access required' })
  async getStats(@Query() query: NotificationStatsQueryDto): Promise<NotificationStatsResponseDto> {
    const stats = await this.notificationService.getNotificationStats({
      startDate: query.startDate ? new Date(query.startDate) : undefined,
      endDate: query.endDate ? new Date(query.endDate) : undefined,
      type: query.type,
      channel: query.channel,
    });

    return stats as NotificationStatsResponseDto;
  }

  private convertDtoToServiceRequest(
    dto: SendNotificationDto | Partial<SendNotificationDto>,
  ): ISendNotificationRequest {
    const { schedule, ...rest } = dto as SendNotificationDto;

    // Convert schedule.sendAt from ISO string to Date (network may send ISO string)
    const convertedSchedule = schedule
      ? {
          ...schedule,
          ...(schedule.sendAt !== undefined ? { sendAt: new Date(schedule.sendAt) } : {}),
        }
      : undefined;

    return {
      ...rest,
      ...(convertedSchedule !== undefined ? { schedule: convertedSchedule } : {}),
    } as unknown as ISendNotificationRequest;
  }
}
