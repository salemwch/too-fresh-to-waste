import { ESTABLISHMENT_IMAGES_MAX, UserRole } from '@foodwaste/shared';
import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  UseGuards,
  Request,
  HttpCode,
  HttpStatus,
  ParseIntPipe,
  DefaultValuePipe,
  BadRequestException,
  ConflictException,
  Logger,
  UseInterceptors,
  UploadedFiles,
  UploadedFile,
} from '@nestjs/common';
import { FilesInterceptor, FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AuthenticatedRequest } from '../common/decorators/get-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { SupabaseStorageService } from '../common/services/supabase-storage.service';
import { QueryOptimizer } from '../common/utils/query-optimization.util';

import { CreateEstablishmentDto } from './DTO/create-establishment.dto';
import {
  mapToSafeEstablishmentResponse,
  type SafeEstablishmentResponse,
} from './DTO/safe-establishment-response.dto';
import { SearchEstablishmentsDto } from './DTO/search-establishments.dto';
import {
  RemoveEstablishmentPhotoQueryDto,
  UpdateEstablishmentDto,
  UpdateEstablishmentFormDto,
} from './DTO/update-establishment.dto';
import { ApiFormBody } from '../common/decorators/api-form-body.decorator';
import { DocumentType, VerifyDocumentDto } from './DTO/upload-documents.dto';
import { EstablishmentsService, type LegalDocumentWrite } from './establishments.service';
import { ParseFloatPipe } from './float/parse-float.pipe';
import { EstablishmentStatus } from './schemas/establishment.schema';
import {
  DOCUMENT_LINK_TTL_SECONDS,
  establishmentDocumentFolder,
} from './utils/establishment-document-path.util';
import { DocumentLinkResponseDto } from './DTO/document-link-response.dto';
import { MyEstablishmentDto } from './DTO/my-establishment-response.dto';
import { toMyEstablishment } from './utils/my-establishment.presenter';
import { strictValidation } from '../common/pipes/validation-pipes';

import { appError, toHttpException } from '../common/errors';
import { IMAGE_PRESETS } from '../common/constants/image-presets.constant';
import { ObjectIdParam, ObjectIdQuery } from '../common/pipes/object-id.pipe';
/** The request's correlation id (`CorrelationIdMiddleware`), for a log line. */
const correlationIdOf = (req: AuthenticatedRequest): string =>
  String((req as AuthenticatedRequest & { correlationId?: unknown }).correlationId ?? 'none');

@ApiTags('🏪 Establishments Management')
@Controller('establishments')
@UseGuards(JwtAuthGuard)
export class EstablishmentsController {
  constructor(
    private readonly establishmentsService: EstablishmentsService,
    private readonly supabaseStorageService: SupabaseStorageService,
  ) {}

  /**
   * Public endpoint — no JWT required.
   * Called during merchant signup to verify a Google Place ID is not already
   * claimed by an active, admin-approved establishment.
   */
  @Get('check-place/:placeId')
  @Public()
  @ApiOperation({
    summary: '🔍 Check if a Google Place is already registered',
    description:
      'Returns { available: true } when the place can be registered. Returns { available: false } when an active, verified establishment already owns it.',
  })
  @ApiResponse({ status: 200, description: 'Availability result' })
  async checkPlaceAvailability(
    // nosemgrep: wfa-route-id-must-be-validated -- a Google place id, not an ObjectId
    @Param('placeId') placeId: string,
  ): Promise<{ data: { available: boolean; message?: string } }> {
    if (!placeId?.trim()) {
      return { data: { available: false, message: 'Invalid place ID' } };
    }
    const taken = await this.establishmentsService.isGooglePlaceRegistered(placeId.trim());
    if (taken) {
      return {
        data: {
          available: false,
          message:
            'This business location is already registered on our platform. If you own this business, please contact support.',
        },
      };
    }
    return { data: { available: true } };
  }

  @Post()
  @UseGuards(RolesGuard)
  @Roles(UserRole.MERCHANT)
  @UseInterceptors(FilesInterceptor('images', 8))
  @ApiOperation({
    summary: '🏪 Create New Establishment',
    description:
      'Register a new food establishment with images. Merchants can upload up to 8 images (storefront, interior, menu, etc.)',
  })
  @ApiConsumes('multipart/form-data')
  @ApiResponse({
    status: 201,
    description: '✅ Establishment created successfully',
    schema: {
      // What the client receives after the global TransformInterceptor
      // (api-response-examples.spec.ts checks every success example).
      example: {
        status: 201,
        message: 'Establishment created successfully. Pending admin approval.',
        data: {
          id: '507f1f77bcf86cd799439011',
          name: 'Fresh Corner Bakery',
          description: 'Artisanal bakery serving fresh bread and pastries daily',
          type: 'bakery',
          status: 'pending',
          images: [
            'https://<project>.supabase.co/storage/v1/object/public/uploads/establishments/storefront_1625097600000_abc123.jpg',
            'https://<project>.supabase.co/storage/v1/object/public/uploads/establishments/interior_1625097600000_def456.jpg',
          ],
          address: {
            street: '123 Main Street',
            city: 'Paris',
            postalCode: '75001',
            country: 'France',
          },
        },
        timestamp: '2026-10-25T10:00:00.000Z',
      },
    },
  })
  @ApiResponse({ status: 400, description: '❌ Invalid establishment data or image upload failed' })
  @ApiResponse({ status: 401, description: '❌ Unauthorized' })
  @ApiResponse({
    status: 403,
    description: '❌ Forbidden - Only merchants can create establishments',
  })
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Body() createEstablishmentDto: CreateEstablishmentDto,
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @Request() req: AuthenticatedRequest,
  ): Promise<{ message: string; data: SafeEstablishmentResponse }> {
    const logger = new Logger('EstablishmentsController');

    try {
      const uploadedFiles = files ?? [];
      logger.debug('Received createEstablishmentDto:');
      logger.debug(JSON.stringify(createEstablishmentDto, null, 2));
      logger.debug(`Received files: ${uploadedFiles.length}`);
      if (uploadedFiles.length > 0) {
        logger.debug(
          `File details: ${JSON.stringify(uploadedFiles.map(f => ({ originalname: f.originalname, mimetype: f.mimetype, size: f.size })))}`,
        );
      }

      let imageUrls: string[] = [];

      // Upload images to Supabase Storage if provided
      if (uploadedFiles.length > 0) {
        const uploadResults = await this.supabaseStorageService.uploadFiles(uploadedFiles, {
          folder: 'establishments',
          makePublic: true,
          metadata: { uploadedBy: req.user.userId, category: 'establishment-image' },
          imageProcessing: IMAGE_PRESETS.establishment,
        });

        imageUrls = uploadResults.map(result => result.downloadURL);
        logger.debug(`Uploaded ${imageUrls.length} images for establishment`);
      }

      // Create establishment with uploaded image URLs
      const establishmentData = {
        ...createEstablishmentDto,
        images: imageUrls,
      };

      const establishment = await this.establishmentsService.create(
        establishmentData,
        req.user.userId,
      );

      logger.debug('Establishment created successfully:', JSON.stringify(establishment, null, 2));

      // SECURITY: Use safe mapper to exclude sensitive fields (metadata, internal _id fields, etc.)
      const safeEstablishment = mapToSafeEstablishmentResponse(establishment.toObject());

      return {
        message: 'Establishment created successfully. Pending admin approval.',
        data: safeEstablishment,
      };
    } catch (error) {
      logger.error('Failed to create establishment', (error as Error).stack ?? error);
      // Re-wrapping every error as a 400 lost the real code and status
      // (LOCATION_ALREADY_REGISTERED, 403...) and sent internal text to the user.
      throw toHttpException(error, 'ESTABLISHMENT_CREATE_FAILED');
    }
  }

  @Get()
  async findAll(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit: number,
    @Query(strictValidation()) filters: SearchEstablishmentsDto,
    @Request() req: AuthenticatedRequest,
  ) {
    const result = await this.establishmentsService.findAll(page, limit, filters, req.user);

    return {
      message: 'Establishments retrieved successfully',
      data: result.establishments,
      meta: QueryOptimizer.getPaginationMeta(result.total, page, limit),
    };
  }

  @Get('my-establishment')
  @UseGuards(RolesGuard)
  @Roles(UserRole.MERCHANT, UserRole.LOCATION_MANAGER)
  @ApiOperation({
    summary: "The caller's shops",
    description:
      "The owner's shops, or the location manager's one shop: the fields the merchant dashboard reads, never the stored document, each with `ordersState`: where it stands for orders now, computed on each answer from the rules its pause and resume routes apply.",
  })
  @ApiResponse({ status: 200, description: "The caller's shops", type: [MyEstablishmentDto] })
  async getMyEstablishment(@Request() req: AuthenticatedRequest) {
    const now = new Date();
    if (req.user.role === UserRole.LOCATION_MANAGER) {
      if (!req.user.assignedEstablishmentId) {
        return { message: 'Your establishments retrieved successfully', data: [] };
      }
      const establishment = await this.establishmentsService.findById(
        req.user.assignedEstablishmentId,
      );
      return {
        message: 'Your establishments retrieved successfully',
        data: [toMyEstablishment(establishment, now)],
      };
    }

    const shops = await this.establishmentsService.findOwnShops(req.user.userId);
    return {
      message: 'Your establishments retrieved successfully',
      data: shops.map(establishment => toMyEstablishment(establishment, now)),
    };
  }

  @Get('nearby')
  async findNearby(
    @Query('longitude', ParseFloatPipe) longitude: number,
    @Query('latitude', ParseFloatPipe) latitude: number,
    @Query('maxDistance', new DefaultValuePipe(5000), ParseIntPipe) maxDistance: number,
    @Request() req: AuthenticatedRequest,
  ) {
    const establishments = await this.establishmentsService.getNearby(
      req.user,
      longitude,
      latitude,
      maxDistance,
    );

    return {
      message: 'Nearby establishments retrieved successfully',
      data: establishments,
    };
  }

  @Get('pending')
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN)
  async getPendingEstablishments(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit: number,
    @Request() req: AuthenticatedRequest,
  ) {
    const result = await this.establishmentsService.findAll(
      page,
      limit,
      { status: EstablishmentStatus.PENDING },
      req.user,
    );

    return {
      message: 'Pending establishments retrieved successfully',
      data: result.establishments,
      meta: QueryOptimizer.getPaginationMeta(result.total, page, limit),
    };
  }

  @Get(':id')
  async findOne(@ObjectIdParam('id') id: string, @Request() req: AuthenticatedRequest) {
    const establishment = await this.establishmentsService.findByIdForViewer(id, req.user);

    return {
      message: 'Establishment retrieved successfully',
      data: establishment,
    };
  }

  @Get(':id/stats')
  async getStats(@ObjectIdParam('id') id: string, @Request() req: AuthenticatedRequest) {
    await this.establishmentsService.assertCanManage(id, req.user, 'point');
    const stats = await this.establishmentsService.getStats(id);

    return {
      message: 'Establishment stats retrieved successfully',
      data: stats,
    };
  }

  @Patch(':id')
  @UseInterceptors(FilesInterceptor('images', ESTABLISHMENT_IMAGES_MAX))
  @ApiOperation({
    summary: '✏️ Update Establishment',
    description:
      "Changes the fields sent and keeps the others: as JSON (`UpdateEstablishmentDto`), or as a form with photos (`UpdateEstablishmentFormDto`), whose `images` files are added after the shop's own. A photo is removed with DELETE /establishments/{id}/images.",
  })
  @ApiFormBody(UpdateEstablishmentFormDto)
  @ApiResponse({
    status: 200,
    description:
      'The shop after the edit, as GET /establishments/my-establishment lists it: the fields the merchant dashboard reads, never the stored document.',
    type: MyEstablishmentDto,
  })
  @ApiResponse({ status: 400, description: '❌ Invalid update data' })
  @ApiResponse({ status: 403, description: '❌ Not authorized to update this establishment' })
  @ApiResponse({ status: 404, description: '❌ Establishment not found' })
  @ApiResponse({
    status: 409,
    description: `ESTABLISHMENT_PHOTOS_LIMIT_REACHED: the shop would hold more than ${ESTABLISHMENT_IMAGES_MAX} photos; nothing is uploaded or changed`,
  })
  async update(
    @ObjectIdParam('id') id: string,
    @Body() updateEstablishmentDto: UpdateEstablishmentDto,
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @Request() req: AuthenticatedRequest,
  ) {
    const uploadedFiles = files ?? [];

    // New photos are added after the shop's own. Uploaded only once the
    // caller may change this shop and it has room for them, so nothing is
    // stored against a shop that is not theirs or is full.
    if (uploadedFiles.length > 0) {
      await this.establishmentsService.assertCanManage(id, req.user, 'point');
      if (uploadedFiles.length > (await this.establishmentsService.photoRoom(id))) {
        throw new ConflictException(appError('ESTABLISHMENT_PHOTOS_LIMIT_REACHED'));
      }
      const uploadResults = await this.supabaseStorageService.uploadFiles(uploadedFiles, {
        folder: 'establishments',
        makePublic: true,
        metadata: { uploadedBy: req.user.userId, category: 'establishment-image-update' },
        imageProcessing: IMAGE_PRESETS.establishment,
      });
      const urls = uploadResults.map(result => result.downloadURL);
      try {
        await this.establishmentsService.addPhotos(id, urls);
      } catch (error) {
        // Filled meanwhile by another upload: the files just stored are nobody's.
        await this.supabaseStorageService.deleteFiles(urls).catch((cause: unknown) => {
          new Logger(EstablishmentsController.name).warn(
            `Could not release unrecorded shop photos (correlationId ${correlationIdOf(req)}): ${String(cause)}`,
          );
        });
        throw error;
      }
    }

    const updatedEstablishment = await this.establishmentsService.update(
      id,
      updateEstablishmentDto,
      req.user.userId,
      req.user.role,
      req.user.assignedEstablishmentId,
    );

    return {
      message: 'Establishment updated successfully',
      data: toMyEstablishment(updatedEstablishment, new Date()),
    };
  }

  @Delete(':id/images')
  @ApiOperation({
    summary: "Remove one of the shop's photos",
    description:
      'Removes the photo at `url` from the shop, for whoever may edit it (its owner, its location manager, an administrator). A photo the shop does not hold changes nothing.',
  })
  @ApiResponse({
    status: 200,
    description: 'The shop after the removal, as GET /establishments/my-establishment lists it.',
    type: MyEstablishmentDto,
  })
  @ApiResponse({ status: 400, description: 'VALIDATION_FAILED: no photo address' })
  @ApiResponse({ status: 403, description: 'ESTABLISHMENT_NOT_YOURS' })
  @ApiResponse({ status: 404, description: 'ESTABLISHMENT_NOT_FOUND' })
  async removePhoto(
    @ObjectIdParam('id') id: string,
    @Query(strictValidation()) query: RemoveEstablishmentPhotoQueryDto,
    @Request() req: AuthenticatedRequest,
  ) {
    const { shop, removed } = await this.establishmentsService.removePhoto(id, query.url, req.user);
    // The database is the truth: the photo is gone from the shop. Its stored
    // file goes too, best effort, and only for a photo this shop held.
    if (removed) {
      await this.supabaseStorageService.deleteFile(query.url).catch((cause: unknown) => {
        new Logger(EstablishmentsController.name).warn(
          `Could not delete the file of a removed shop photo (correlationId ${correlationIdOf(req)}): ${String(cause)}`,
        );
      });
    }
    return {
      message: 'Photo removed',
      data: toMyEstablishment(shop, new Date()),
    };
  }

  @Post(':id/documents')
  @UseGuards(RolesGuard)
  @Roles(UserRole.MERCHANT, UserRole.ADMIN)
  @UseInterceptors(FileInterceptor('document'))
  @ApiOperation({
    summary: '📄 Upload Legal Document',
    description:
      'Upload a legal document (business license, food safety certificate, etc.) for an establishment. Merchants can only upload to their own establishments. Stored in the private bucket: the answer and the establishment carry its object path, never a URL; it is read through GET /establishments/{id}/documents/{documentType}/url.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiResponse({
    status: 201,
    description: '✅ Document uploaded successfully',
    schema: {
      example: {
        status: 201,
        message: 'business license uploaded successfully',
        data: {
          success: true,
          document: {
            type: 'business_license',
            path: 'establishments/507f1f77bcf86cd799439011/documents/business_license_1625097600000_abc123.pdf',
            fileName:
              'establishments/507f1f77bcf86cd799439011/documents/business_license_1625097600000_abc123.pdf',
            fileSize: 245760,
            mimeType: 'application/pdf',
            uploadedAt: '2025-10-26T10:30:00.000Z',
            verified: false,
          },
          establishment: {
            id: '507f1f77bcf86cd799439011',
            name: 'Fresh Corner Bakery',
            status: 'pending',
          },
        },
        timestamp: '2026-10-25T10:00:00.000Z',
      },
    },
  })
  @ApiResponse({ status: 400, description: '❌ Invalid document or file type' })
  @ApiResponse({ status: 403, description: '❌ Forbidden - Can only upload to own establishment' })
  @ApiResponse({ status: 404, description: '❌ Establishment not found' })
  @HttpCode(HttpStatus.CREATED)
  async uploadDocument(
    @ObjectIdParam('id') id: string,
    @Body('documentType') documentType: DocumentType,
    @Body('expiryDate') expiryDate: string,
    @Body('notes') notes: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Request() req: AuthenticatedRequest,
  ) {
    const logger = new Logger('EstablishmentsController');

    try {
      // Validate file exists
      if (file === null || file === undefined) {
        throw new BadRequestException(appError('DOCUMENT_REQUIRED'));
      }

      // Validate document type
      if (!Object.values(DocumentType).includes(documentType)) {
        throw new BadRequestException(appError('DOCUMENT_TYPE_INVALID'));
      }

      // Validate file type (only PDFs for legal documents)
      if (file.mimetype !== 'application/pdf') {
        throw new BadRequestException(appError('DOCUMENT_PDF_ONLY'));
      }

      // Refuse before uploading, not after: see update().
      await this.establishmentsService.assertCanManage(id, req.user);

      logger.debug(`Uploading ${documentType} for establishment ${id}`);

      // The private bucket: read only through a short-lived signed URL
      // (documentLink). The establishment keeps the object path.
      const uploadResult = await this.supabaseStorageService.uploadPrivateFile(file, {
        folder: establishmentDocumentFolder(id).slice(0, -1),
      });

      logger.debug(`Document stored: ${uploadResult.path}`);

      // Save document reference in database
      let written: LegalDocumentWrite;
      try {
        written = await this.establishmentsService.uploadDocument(
          id,
          documentType,
          uploadResult.path,
          {
            fileName: uploadResult.path,
            fileSize: uploadResult.size,
            mimeType: uploadResult.mimeType,
            uploadedBy: req.user.userId,
            expiryDate: expiryDate ? new Date(expiryDate) : undefined,
            notes,
          },
          req.user.userId,
          req.user.role,
          req.user.assignedEstablishmentId,
        );
      } catch (error) {
        // Nothing records the new object: it goes, unless a write that
        // reported a failure stored it after all.
        await this.releaseUnrecordedUpload(uploadResult.path, logger);
        throw error;
      }
      const { establishment: updatedEstablishment, releasedPath } = written;
      // The replaced document's object, now that the new path is saved.
      await this.releaseDocumentObject(releasedPath, logger);

      return {
        success: true,
        message: `${documentType.replace(/_/g, ' ')} uploaded successfully`,
        document: {
          type: documentType,
          path: uploadResult.path,
          fileName: uploadResult.path,
          fileSize: uploadResult.size,
          mimeType: uploadResult.mimeType,
          uploadedAt: new Date(),
          expiryDate: expiryDate ? new Date(expiryDate) : undefined,
          notes,
          verified: false,
        },
        establishment: {
          id: updatedEstablishment._id,
          name: updatedEstablishment.name,
          status: updatedEstablishment.status,
        },
      };
    } catch (error) {
      logger.error('Failed to upload document', (error as Error).stack ?? error);
      throw error;
    }
  }

  @Get(':id/documents/:documentType/url')
  @ApiOperation({
    summary: 'Open a legal document',
    description: `A signed URL to one legal document, valid ${DOCUMENT_LINK_TTL_SECONDS} seconds, for those who see the documents on GET /establishments/{id}: its owner, an administrator, a moderator, and the location manager assigned to it. An additional document (documentType \`additional\`) is named by its entry's _id in \`documentId\`; a single-document type ignores \`documentId\`.`,
  })
  @ApiQuery({
    name: 'documentId',
    required: false,
    type: String,
    description:
      'The additional document entry _id (legalDocuments.additionalDocuments[]._id). Required when documentType is `additional`.',
  })
  @ApiResponse({ status: 200, description: 'Signed URL', type: DocumentLinkResponseDto })
  @ApiResponse({
    status: 400,
    description:
      'DOCUMENT_TYPE_INVALID, DOCUMENT_ID_REQUIRED (an additional document without documentId), INVALID_ID (id or documentId)',
  })
  @ApiResponse({ status: 403, description: 'ESTABLISHMENT_NOT_YOURS' })
  @ApiResponse({
    status: 404,
    description:
      'ESTABLISHMENT_NOT_FOUND (unknown, or hidden from the caller), FILE_NOT_FOUND (no such document stored privately)',
  })
  @ApiResponse({ status: 500, description: 'FILE_URL_FAILED, STORAGE_UNAVAILABLE' })
  async documentLink(
    @ObjectIdParam('id') id: string,
    @Param('documentType') documentType: DocumentType,
    @Request() req: AuthenticatedRequest,
    @ObjectIdQuery('documentId', { optional: true }) documentId?: string,
  ): Promise<{ message: string; data: DocumentLinkResponseDto }> {
    const path = await this.establishmentsService.documentPathFor(
      id,
      documentType,
      req.user,
      documentId,
    );
    // The signed URL is a bearer credential to the document: never logged.
    const url = await this.supabaseStorageService.getPrivateSignedUrl(
      path,
      DOCUMENT_LINK_TTL_SECONDS,
    );
    return {
      message: 'Document link',
      data: { url, expiresInSeconds: DOCUMENT_LINK_TTL_SECONDS },
    };
  }

  @Patch(':id/documents/:documentType/verify')
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: '✅ Verify Document (Admin Only)',
    description:
      'Mark a legal document as verified after review. Only admins can verify documents.',
  })
  @ApiResponse({
    status: 200,
    description: '✅ Document verified successfully',
  })
  @ApiResponse({ status: 400, description: '❌ Document not found or invalid type' })
  @ApiResponse({ status: 403, description: '❌ Forbidden - Admin only' })
  async verifyDocument(
    @ObjectIdParam('id') id: string,
    @Param('documentType') documentType: DocumentType,
    @Body() verifyDto: VerifyDocumentDto,
    @Request() req: AuthenticatedRequest,
  ) {
    const updatedEstablishment = await this.establishmentsService.verifyDocument(
      id,
      documentType,
      req.user.userId,
      verifyDto.notes,
    );

    return {
      success: true,
      message: `${documentType.replace(/_/g, ' ')} verified successfully`,
      establishment: {
        id: updatedEstablishment._id,
        name: updatedEstablishment.name,
        status: updatedEstablishment.status,
      },
    };
  }

  @Delete(':id/documents/:documentType')
  @UseGuards(RolesGuard)
  @Roles(UserRole.MERCHANT, UserRole.ADMIN)
  @ApiOperation({
    summary: '🗑️ Delete Document',
    description:
      'Delete a legal document from an establishment. Merchants can only delete from their own establishments.',
  })
  @ApiResponse({
    status: 200,
    description: '✅ Document deleted successfully',
  })
  @ApiResponse({
    status: 403,
    description: '❌ Forbidden - Can only delete from own establishment',
  })
  @ApiResponse({ status: 404, description: '❌ Establishment or document not found' })
  async deleteDocument(
    @ObjectIdParam('id') id: string,
    @Param('documentType') documentType: DocumentType,
    @Request() req: AuthenticatedRequest,
  ) {
    const { releasedPath } = await this.establishmentsService.deleteDocument(
      id,
      documentType,
      req.user.userId,
      req.user.role,
      req.user.assignedEstablishmentId,
    );
    // The removed document's object, now that the field is cleared.
    await this.releaseDocumentObject(releasedPath, new Logger('EstablishmentsController'));

    return {
      success: true,
      message: `${documentType.replace(/_/g, ' ')} deleted successfully`,
    };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@ObjectIdParam('id') id: string, @Request() req: AuthenticatedRequest) {
    await this.establishmentsService.remove(
      id,
      req.user.userId,
      req.user.role,
      undefined,
      req.user.assignedEstablishmentId,
    );

    return {
      message: 'Establishment deleted successfully',
    };
  }

  /**
   * Deletes a legal document's private object once the write that dropped it
   * is saved. Never throws: a failed delete leaves an object nothing points
   * at, so it is only logged (by its path; no signed URL is ever made here),
   * and the write stands.
   */
  private async releaseDocumentObject(path: string | null, logger: Logger): Promise<void> {
    if (path === null) {
      return;
    }
    try {
      await this.supabaseStorageService.deletePrivateObject(path);
    } catch (error) {
      logger.warn(
        `Could not delete the replaced or removed document ${path}: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Deletes the private object an upload stored when the write that should
   * record it failed, once no establishment stores its path. Never throws: a
   * failed check or delete leaves an object nothing points at, logged by its
   * path (no signed URL is ever made here), and the request answers the
   * write's own error.
   */
  private async releaseUnrecordedUpload(path: string, logger: Logger): Promise<void> {
    try {
      if (await this.establishmentsService.isDocumentPathStored(path)) {
        return;
      }
      await this.supabaseStorageService.deletePrivateObject(path);
    } catch (error) {
      logger.warn(
        `Could not delete the document ${path} stored for a failed write: ${(error as Error).message}`,
      );
    }
  }
}
