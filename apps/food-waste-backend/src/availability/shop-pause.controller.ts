import { UserRole } from '@foodwaste/shared';
import { Controller, Patch, Request, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AuthenticatedRequest } from '../common/decorators/get-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { ObjectIdParam } from '../common/pipes/object-id.pipe';
import { ShopPauseStateDto } from './dto/shop-pause.dto';
import { ShopPauseService } from './shop-pause.service';

/** A shop pausing and resuming its orders: its own decision, never an administrator's. */
@ApiTags('🏪 Establishments Management')
@Controller('establishments')
export class ShopPauseController {
  constructor(private readonly shopPause: ShopPauseService) {}

  @Patch(':id/orders/pause')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.MERCHANT, UserRole.LOCATION_MANAGER)
  @ApiOperation({
    summary: 'Pause the shop (no new orders for now)',
    description:
      'The owner or the location manager of the shop stops taking orders. Its offers on sale are paused with it; orders already placed continue. Administrators suspend instead.',
  })
  @ApiResponse({ status: 200, description: 'The shop is paused', type: ShopPauseStateDto })
  @ApiResponse({ status: 400, description: 'SHOP_ALREADY_PAUSED' })
  @ApiResponse({ status: 403, description: 'Not this shop, or not shop staff' })
  @ApiResponse({ status: 404, description: 'ESTABLISHMENT_NOT_FOUND' })
  async pause(@ObjectIdParam('id') id: string, @Request() req: AuthenticatedRequest) {
    const data = await this.shopPause.pause(id, req.user);
    return { message: 'Shop paused', data };
  }

  @Patch(':id/orders/resume')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.MERCHANT, UserRole.LOCATION_MANAGER)
  @ApiOperation({
    summary: 'Resume the shop (take orders again)',
    description:
      'Puts back on sale the offers the shop pause took off sale and still in their window, as their stock says. Offers paused one by one stay paused. Refused while the shop cannot trade (not approved, suspended, or its trial or subscription ended).',
  })
  @ApiResponse({ status: 200, description: 'The shop takes orders again', type: ShopPauseStateDto })
  @ApiResponse({ status: 400, description: 'SHOP_NOT_PAUSED' })
  @ApiResponse({
    status: 403,
    description: 'Not this shop, not shop staff, or the shop cannot trade now',
  })
  @ApiResponse({ status: 404, description: 'ESTABLISHMENT_NOT_FOUND' })
  async resume(@ObjectIdParam('id') id: string, @Request() req: AuthenticatedRequest) {
    const data = await this.shopPause.resume(id, req.user);
    return { message: 'Shop resumed', data };
  }
}
