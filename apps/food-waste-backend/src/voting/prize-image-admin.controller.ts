import { UserRole } from '@foodwaste/shared';
import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { IMAGE_PRESETS } from '../common/constants/image-presets.constant';
import { Roles } from '../common/decorators/roles.decorator';
import { appError } from '../common/errors';
import { SupabaseStorageService } from '../common/services/supabase-storage.service';
import { publicStorageUrlPrefix } from '../common/utils/own-public-storage-url';

import {
  PrizeImageSettingsResponseDto,
  PrizeImageUploadResponseDto,
} from './dto/voting-response.dto';
import {
  PRIZE_IMAGE_MAX_UPLOAD_MB,
  PrizeImageUploadInterceptor,
  prizeImageMaxUploadMb,
} from './prize-image-upload.interceptor';
import { PRIZE_IMAGE_FOLDER } from './utils/prize-image-links.util';

/**
 * Image types a prize picture may be sent as. The storage service also takes
 * PDFs and text files for other routes; a prize takes images only. Each is
 * checked against its bytes by the service and stored re-encoded as WebP.
 */
const PRIZE_IMAGE_TYPES: ReadonlySet<string> = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
]);

/**
 * Prize pictures, uploaded to our own storage. The URL it answers is the only
 * kind of new prize `imageUrl` a season accepts (`assertPrizeImageLinks`).
 *
 * Same guards and roles as the rest of the voting admin (`VotingAdminController`).
 */
@ApiTags('Voting Admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.MODERATOR)
@Controller('voting/admin/prize-images')
export class PrizeImageAdminController {
  constructor(private readonly storage: SupabaseStorageService) {}

  @Get('settings')
  @ApiOperation({
    summary: 'Prize picture settings',
    description:
      'Our storage public URL prefix (null while storage is not configured) and the upload limit in MB, so the admin form names the limit and flags a link that is not ours. The season write holds the exact rule.',
  })
  @ApiResponse({ status: 200, description: 'Settings', type: PrizeImageSettingsResponseDto })
  getSettings(): { message: string; data: PrizeImageSettingsResponseDto } {
    return {
      message: 'Prize image settings',
      data: {
        storagePrefix: publicStorageUrlPrefix(),
        maxUploadMb: prizeImageMaxUploadMb(this.storage),
      },
    };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(PrizeImageUploadInterceptor)
  @ApiOperation({
    summary: 'Upload a prize picture',
    description: `One image (JPEG, PNG, WebP or GIF, at most SUPABASE_MAX_FILE_SIZE_MB and never over ${PRIZE_IMAGE_MAX_UPLOAD_MB} MB), stored in our public storage resized to the prize thumbnail as WebP. Answers its public URL, to send as a prize imageUrl.`,
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['image'],
      properties: { image: { type: 'string', format: 'binary' } },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'Picture stored',
    type: PrizeImageUploadResponseDto,
  })
  @ApiResponse({
    status: 400,
    description:
      'FILE_REQUIRED (no image part), FILE_EMPTY (an empty file), FILE_TOO_LARGE (over the size limit), FILE_TYPE_NOT_ALLOWED (not a JPEG, PNG, WebP or GIF), FILE_TYPE_UNKNOWN (content not recognised as an image), FILE_TYPE_MISMATCH (content of another type than declared), FILE_UPLOAD_UNREADABLE (a file in another field, a second file, or a malformed body)',
  })
  @ApiResponse({
    status: 500,
    description:
      'IMAGE_PROCESSING_FAILED (the image could not be resized), STORAGE_UNAVAILABLE (storage not configured), FILE_UPLOAD_FAILED (storage refused the file)',
  })
  async uploadPrizeImage(
    @UploadedFile() file: Express.Multer.File | undefined,
  ): Promise<{ message: string; data: PrizeImageUploadResponseDto }> {
    if (!file) {
      throw new BadRequestException(appError('FILE_REQUIRED'));
    }
    if (!PRIZE_IMAGE_TYPES.has(file.mimetype)) {
      throw new BadRequestException(appError('FILE_TYPE_NOT_ALLOWED'));
    }
    const stored = await this.storage.uploadFile(file, {
      folder: PRIZE_IMAGE_FOLDER,
      imageProcessing: IMAGE_PRESETS.prize,
    });
    return {
      message: 'Prize image uploaded',
      data: { url: stored.downloadURL },
    };
  }
}
