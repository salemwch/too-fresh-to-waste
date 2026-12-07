import { Body, Controller, Get, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { UserRole } from '@foodwaste/shared';

import {
  InitiatePaymentResponseDto,
  InitiateSubscriptionDto,
  SubscriptionStatusResponseDto,
  VerifyPaymentQueryDto,
} from './dto/subscription.dto';
import { SubscriptionService } from './services/subscription.service';
import { ObjectIdQuery } from '../common/pipes/object-id.pipe';

interface AuthenticatedRequest {
  user: { userId: string; role: string; assignedEstablishmentId?: string | null };
}

@ApiTags('Subscriptions')
@Controller('subscriptions')
export class SubscriptionController {
  constructor(private readonly subscriptionService: SubscriptionService) {}

  @Get('status')
  @UseGuards(JwtAuthGuard, RolesGuard)
  // A location manager reads their own point's status (owner decision
  // 2026-11-05); paying for it (initiate, verify) stays the owner's.
  @Roles(UserRole.MERCHANT, UserRole.LOCATION_MANAGER)
  @ApiOperation({ summary: 'Get current subscription status for the merchant' })
  async getStatus(
    @Req() req: AuthenticatedRequest,
    @ObjectIdQuery('establishmentId', { optional: true }) establishmentId?: string,
  ): Promise<SubscriptionStatusResponseDto> {
    const result = await this.subscriptionService.getStatusFor(req.user, establishmentId);
    return result;
  }

  @Post('initiate')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.MERCHANT)
  @ApiOperation({ summary: 'Initiate a subscription payment via Konnect' })
  async initiatePayment(
    @Req() req: AuthenticatedRequest,
    @Body() dto: InitiateSubscriptionDto,
  ): Promise<InitiatePaymentResponseDto> {
    const result = await this.subscriptionService.initiatePayment(
      req.user.userId,
      dto.tier,
      dto.cycle,
      dto.establishmentId,
    );
    return result;
  }

  @Post('webhook/konnect')
  @ApiOperation({ summary: 'Konnect payment webhook (called by Konnect servers)' })
  async handleKonnectWebhook(
    @Body() payload: Record<string, unknown>,
  ): Promise<{ received: true }> {
    await this.subscriptionService.handleWebhook(payload);
    return { received: true };
  }

  @Get('verify')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.MERCHANT)
  @ApiOperation({ summary: 'Verify a payment after Konnect redirect' })
  async verifyPayment(
    @Req() req: AuthenticatedRequest,
    @Query() query: VerifyPaymentQueryDto,
  ): Promise<{ success: boolean; establishmentId?: string }> {
    const result = await this.subscriptionService.handlePaymentCallback(
      query.paymentRef,
      req.user.userId,
    );
    return result;
  }
}
