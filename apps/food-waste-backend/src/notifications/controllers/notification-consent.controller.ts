import { Body, Controller, Get, HttpCode, HttpStatus, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { GetUser } from '../../common/decorators/get-user.decorator';
import { ConsentsResponseDto, UpdateFavoriteBackConsentDto } from '../dto/consent.dto';
import { NotificationConsentService } from '../services/notification-consent.service';

@ApiTags('Notifications')
@Controller('notifications/consents')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class NotificationConsentController {
  constructor(private readonly consents: NotificationConsentService) {}

  @Get()
  @ApiOperation({ summary: 'The push consents, and whether the app may ask now' })
  @ApiOkResponse({ type: ConsentsResponseDto })
  async read(
    @GetUser('userId') userId: string,
    @GetUser('role') role: string,
  ): Promise<ConsentsResponseDto> {
    const view = await this.consents.read(userId, role);
    return view;
  }

  @Put('favorite-back')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Answer the favourite-back consent (sheet or Settings)' })
  @ApiOkResponse({ type: ConsentsResponseDto })
  async decideFavoriteBack(
    @GetUser('userId') userId: string,
    @GetUser('role') role: string,
    @Body() dto: UpdateFavoriteBackConsentDto,
  ): Promise<ConsentsResponseDto> {
    const view = await this.consents.decideFavoriteBack(userId, role, dto);
    return view;
  }
}
