import { UserRole } from '@foodwaste/shared';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Put,
  Request,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { IMAGE_PRESETS } from '../common/constants/image-presets.constant';
import { AuthenticatedRequest } from '../common/decorators/get-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { appError } from '../common/errors';
import { ObjectIdParam } from '../common/pipes/object-id.pipe';
import { SupabaseStorageService } from '../common/services/supabase-storage.service';
import { BagListingsService } from './bag-listings.service';
import { BagListingDto, CreateBagListingDto, UpdateBagListingDto } from './dto/bag-listing.dto';

const FORBIDDEN =
  'DAILY_BAGS_UNAVAILABLE (the feature is off), FORBIDDEN (not shop staff), ESTABLISHMENT_NOT_YOURS';

/** A shop's Surprise Bag listings: set up once, on sale day after day from a weekly schedule. */
@ApiTags('🏪 Establishments Management')
@Controller()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.MERCHANT, UserRole.LOCATION_MANAGER)
export class BagListingsController {
  constructor(
    private readonly listings: BagListingsService,
    private readonly storage: SupabaseStorageService,
  ) {}

  @Get('establishments/:id/bag-listings')
  @ApiOperation({
    summary: "The shop's Surprise Bags",
    description:
      'Its default bag first, then the others oldest first. Each says what setup it still needs.',
  })
  @ApiResponse({ status: 200, description: 'The bags', type: [BagListingDto] })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  @ApiResponse({ status: 404, description: 'ESTABLISHMENT_NOT_FOUND' })
  async list(@ObjectIdParam('id') id: string, @Request() req: AuthenticatedRequest) {
    const data = await this.listings.list(id, req.user);
    return { message: 'Surprise Bags', data };
  }

  @Post('establishments/:id/bag-listings')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Set up a Surprise Bag',
    description:
      'A complete bag, active at once. The merchant promises every bag holds food worth at least its original price.',
  })
  @ApiResponse({ status: 201, description: 'The bag', type: BagListingDto })
  @ApiResponse({
    status: 400,
    description:
      'DAILY_BAG_VALUE_PROMISE, DAILY_BAG_SALE_TIME, OFFER_SLOT_ORDER, the offer pricing codes, VALIDATION_FAILED',
  })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  @ApiResponse({ status: 404, description: 'ESTABLISHMENT_NOT_FOUND' })
  async create(
    @ObjectIdParam('id') id: string,
    @Body() dto: CreateBagListingDto,
    @Request() req: AuthenticatedRequest,
  ) {
    const data = await this.listings.create(id, dto, req.user);
    return { message: 'Surprise Bag created', data };
  }

  @Patch('bag-listings/:id')
  @ApiOperation({
    summary: 'Change a Surprise Bag',
    description:
      'Each part sent replaces the stored one. A new original price needs the value promise in the same request. A bag that becomes complete becomes active, unless switched off.',
  })
  @ApiResponse({ status: 200, description: 'The bag', type: BagListingDto })
  @ApiResponse({
    status: 400,
    description:
      'DAILY_BAG_VALUE_PROMISE, DAILY_BAG_SALE_TIME, OFFER_SLOT_ORDER, OFFER_PRICES_REQUIRED, the offer pricing codes, VALIDATION_FAILED',
  })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  @ApiResponse({ status: 404, description: 'DAILY_BAG_NOT_FOUND' })
  @ApiResponse({ status: 409, description: 'DAILY_BAG_CHANGED' })
  async update(
    @ObjectIdParam('id') id: string,
    @Body() dto: UpdateBagListingDto,
    @Request() req: AuthenticatedRequest,
  ) {
    const data = await this.listings.update(id, dto, req.user);
    return { message: 'Surprise Bag updated', data };
  }

  @Patch('bag-listings/:id/deactivate')
  @ApiOperation({ summary: 'Switch a Surprise Bag off (nothing more goes on sale from it)' })
  @ApiResponse({ status: 200, description: 'The bag', type: BagListingDto })
  @ApiResponse({ status: 400, description: 'DAILY_BAG_STATE_UNCHANGED' })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  @ApiResponse({ status: 404, description: 'DAILY_BAG_NOT_FOUND' })
  @ApiResponse({ status: 409, description: 'DAILY_BAG_CHANGED' })
  async deactivate(@ObjectIdParam('id') id: string, @Request() req: AuthenticatedRequest) {
    const data = await this.listings.deactivate(id, req.user);
    return { message: 'Surprise Bag switched off', data };
  }

  @Patch('bag-listings/:id/activate')
  @ApiOperation({ summary: 'Switch a Surprise Bag on (only once its setup is complete)' })
  @ApiResponse({ status: 200, description: 'The bag', type: BagListingDto })
  @ApiResponse({
    status: 400,
    description: 'DAILY_BAG_STATE_UNCHANGED, DAILY_BAG_SETUP_NEEDED, DAILY_BAG_VALUE_PROMISE',
  })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  @ApiResponse({ status: 404, description: 'DAILY_BAG_NOT_FOUND' })
  @ApiResponse({ status: 409, description: 'DAILY_BAG_CHANGED' })
  async activate(@ObjectIdParam('id') id: string, @Request() req: AuthenticatedRequest) {
    const data = await this.listings.activate(id, req.user);
    return { message: 'Surprise Bag switched on', data };
  }

  @Put('bag-listings/:id/image')
  @UseInterceptors(FileInterceptor('image'))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['image'],
      properties: { image: { type: 'string', format: 'binary' } },
    },
  })
  @ApiOperation({
    summary: "Set a Surprise Bag's photo",
    description:
      'One JPEG, PNG or WebP image, stored and resized as an offer image is. Each day of the bag on sale shows it.',
  })
  @ApiResponse({ status: 200, description: 'The bag', type: BagListingDto })
  @ApiResponse({
    status: 400,
    description: 'IMAGES_REQUIRED, FILE_TYPE_NOT_ALLOWED, FILE_TOO_LARGE',
  })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  @ApiResponse({ status: 404, description: 'DAILY_BAG_NOT_FOUND' })
  async setImage(
    @ObjectIdParam('id') id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Request() req: AuthenticatedRequest,
  ) {
    if (!file) {
      throw new BadRequestException(appError('IMAGES_REQUIRED'));
    }
    // Refuse before uploading: a refused caller stores nothing.
    await this.listings.assertMayEdit(id, req.user);
    const [uploaded] = await this.storage.uploadFiles([file], {
      folder: 'offers',
      makePublic: true,
      metadata: { uploadedBy: req.user.userId, category: 'bag-listing-image' },
      imageProcessing: IMAGE_PRESETS.offer,
    });
    // One result per file stored; none would mean nothing was stored.
    if (!uploaded) {
      throw new BadRequestException(appError('IMAGES_REQUIRED'));
    }
    const data = await this.listings.setImage(id, uploaded.downloadURL, req.user);
    return { message: 'Surprise Bag photo saved', data };
  }
}
