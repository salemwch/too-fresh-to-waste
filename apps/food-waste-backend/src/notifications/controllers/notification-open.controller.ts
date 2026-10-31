import {
  Controller,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { GetUser } from '../../common/decorators/get-user.decorator';
import { appError } from '../../common/errors';
import { ObjectIdParam } from '../../common/pipes/object-id.pipe';
import { SendOpenedResponseDto } from '../dto/send-open.dto';
import { OutcomeRecorder } from '../outcomes/outcome-recorder';

/**
 * The app reports that a push was opened (plan 1C outcomes). Only the
 * person's own push that FCM may have shown answers (dispatching, retry_wait,
 * sent or unknown: a tap proves it was shown); another person's, one never
 * dispatched, one skipped or failed, and an unknown id all answer the same
 * 404, so a row's existence never leaks. The first open is kept and counted
 * once the row is sent; a second tap answers 200 and changes nothing.
 */
@ApiTags('Notifications')
@Controller('notifications/sends')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class NotificationOpenController {
  constructor(private readonly recorder: OutcomeRecorder) {}

  @Post(':sendId/open')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Record that a push was opened (once)' })
  @ApiOkResponse({ type: SendOpenedResponseDto })
  async open(
    @ObjectIdParam('sendId') sendId: string,
    @GetUser('userId') userId: string,
  ): Promise<SendOpenedResponseDto> {
    const opened = await this.recorder.open(userId, sendId, new Date());
    if (opened === null) {
      throw new NotFoundException(appError('NOTIFICATION_SEND_NOT_FOUND'));
    }
    return { sendId, openedAt: opened.openedAt.toISOString() };
  }
}
