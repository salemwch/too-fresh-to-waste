import { Controller, Get, HttpStatus, Param, UseGuards } from '@nestjs/common';
import { ApiExtraModels, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';

import { Public } from '../common/decorators/public.decorator';

import {
  PublicFundItemDto,
  PublicMerchantListDto,
  PublicMerchantProfileDto,
} from './dto/public-merchant-profile.dto';
import { PublicMerchantService } from './public-merchant.service';

/**
 * A store's public impact page, by its address (`publicSlug`). No sign-in:
 * it is the page merchants link from Instagram and print on their door.
 */
@ApiTags('Public')
@ApiExtraModels(PublicFundItemDto)
@Controller('public/merchants')
export class PublicMerchantController {
  constructor(private readonly publicMerchantService: PublicMerchantService) {}

  @Public()
  @Get()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'The address of every store page',
    description:
      "Every store whose public page shows by the page rule (lapsed subscriptions included), for the website's sitemap. Addresses only. Cached five minutes, identical for every caller.",
  })
  @ApiResponse({ status: HttpStatus.OK, description: 'Addresses', type: PublicMerchantListDto })
  async list(): Promise<{ statusCode: number; message: string; data: PublicMerchantListDto }> {
    const data = await this.publicMerchantService.list();
    return { statusCode: HttpStatus.OK, message: 'Store addresses retrieved successfully', data };
  }

  @Public()
  @Get(':slug')
  // Throttling is per route here (there is no global guard). High on purpose:
  // link previews (WhatsApp, Facebook, Instagram) crawl from a few addresses
  // in bursts, and a refusal shows a blank preview. The page is cached by slug.
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  @ApiOperation({
    summary: "A store's public impact page",
    description:
      'Who its sales helped (children, the elderly, the planet), its customers, rating and highlights. 404 for an unknown address or a store with no public page (pending, rejected, closed, deleted, suspended for cause). A store whose subscription lapsed keeps its page, without offers. Cached five minutes, identical for every caller.',
  })
  @ApiParam({ name: 'slug', type: String, example: 'boulangerie-el-menzah-ariana' })
  @ApiResponse({ status: HttpStatus.OK, description: 'Profile', type: PublicMerchantProfileDto })
  @ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'No public page at this address' })
  async getProfile(
    @Param('slug') slug: string,
  ): Promise<{ statusCode: number; message: string; data: PublicMerchantProfileDto }> {
    const data = await this.publicMerchantService.profile(slug);
    return { statusCode: HttpStatus.OK, message: 'Store profile retrieved successfully', data };
  }
}
