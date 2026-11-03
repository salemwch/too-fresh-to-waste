import {
  Injectable,
  Logger,
  BadRequestException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, FilterQuery } from 'mongoose';

import { LeanDocument } from '../../common/types/mongoose.types';
import {
  OptOutRequestDto,
  OptInRequestDto,
  BulkOptOutCheckDto,
  OptOutQueryDto,
  OptOutStatusResponseDto,
  BulkOptOutStatusResponseDto,
  OptOutListResponseDto,
  OptOutOperationResponseDto,
  IOptOutMetadata,
  IMessageStats,
  IOptOutAuditEntry,
} from '../dto/opt-out.dto';
import {
  OptOutAudit,
  type OptOutAuditAction,
  OptOutAuditDocument,
} from '../schemas/opt-out-audit.schema';
import {
  OptOutRecord,
  OptOutRecordDocument,
  OptOutReason,
  OptOutScope,
  OptOutStatus as OptOutRecordStatus,
} from '../schemas/opt-out-record.schema';

import { PhoneValidatorService } from './phone-validator.service';

import { appError } from '../../common/errors';
import { RegexSecurityUtil } from '../../common/utils/regex-security.util';

/** Stateless; module scope so specs building the class by prototype still have it. */
const searchRegex = new RegexSecurityUtil();

@Injectable()
export class OptOutManagerService {
  private readonly logger = new Logger(OptOutManagerService.name);
  private readonly defaultExpirationDays: number;
  private readonly maxBulkSize: number;
  private readonly rateLimitWindow: number;
  private readonly maxRetries: number;

  constructor(
    @InjectModel(OptOutRecord.name) private readonly optOutModel: Model<OptOutRecordDocument>,
    @InjectModel(OptOutAudit.name) private readonly auditModel: Model<OptOutAuditDocument>,
    private readonly phoneValidator: PhoneValidatorService,
    private readonly configService: ConfigService,
    private readonly eventEmitter: EventEmitter2,
  ) {
    this.defaultExpirationDays = this.configService.get<number>(
      'sms.optOut.defaultExpirationDays',
      365,
    );
    this.maxBulkSize = this.configService.get<number>('sms.optOut.maxBulkSize', 1000);
    this.rateLimitWindow = this.configService.get<number>('sms.optOut.rateLimitWindow', 60000);
    this.maxRetries = this.configService.get<number>('sms.optOut.maxRetries', 3);
    void this.rateLimitWindow;
    void this.maxRetries;
  }

  /**
   * Audit entries for many records, grouped by record id — one query for the batch.
   *
   * The audit trail used to be an array embedded in each opt-out record, so reading
   * it was free once the record was loaded. Now that it lives in its own collection,
   * the list endpoint would issue one query per row if each record fetched its own.
   * Callers must therefore resolve the whole page up front and look entries up from
   * the returned map.
   *
   * Only call this when the caller actually asked for the audit log. Skipping it is
   * now cheaper than the old behaviour, which loaded the array on every read whether
   * or not anyone wanted it.
   */
  private async fetchAuditByRecord(
    recordIds: Types.ObjectId[],
  ): Promise<Map<string, IOptOutAuditEntry[]>> {
    const grouped = new Map<string, IOptOutAuditEntry[]>();

    if (recordIds.length === 0) {
      return grouped;
    }

    const rows = await this.auditModel
      .find({ recordId: { $in: recordIds } })
      .sort({ timestamp: -1 })
      .lean()
      .exec();

    for (const row of rows) {
      const key = row.recordId.toString();
      const entries = grouped.get(key) ?? [];

      entries.push({
        action: row.action,
        timestamp: row.timestamp,
        ...(row.reason !== undefined ? { reason: row.reason } : {}),
        ...(row.userId !== undefined ? { userId: row.userId } : {}),
        ...(row.ipAddress !== undefined ? { ipAddress: row.ipAddress } : {}),
        ...(row.userAgent !== undefined ? { userAgent: row.userAgent } : {}),
        ...(row.metadata !== undefined ? { metadata: row.metadata } : {}),
      });

      grouped.set(key, entries);
    }

    return grouped;
  }

  /** Audit entries for a single record, newest first. */
  private async fetchAuditForRecord(recordId: Types.ObjectId): Promise<IOptOutAuditEntry[]> {
    const grouped = await this.fetchAuditByRecord([recordId]);
    return grouped.get(recordId.toString()) ?? [];
  }

  /**
   * Append audit rows for opt-out records.
   *
   * These used to be `$push: { auditLog: … }` operators folded into the same
   * `updateOne`/`updateMany` that changed the record. Now that the trail is its own
   * collection they are a separate write, so this is always called **after** the
   * record update succeeds — auditing first would record an event that never
   * happened.
   *
   * A failure is logged and swallowed: the opt-out has already been applied, and
   * failing the request would leave the caller believing their opt-out did not take
   * effect when it did. For an SMS consent flow that is the worse outcome.
   */
  private async writeAuditEntries(
    entries: Array<{
      recordId: Types.ObjectId;
      action: OptOutAuditAction;
      reason?: string | undefined;
      userId?: Types.ObjectId | undefined;
      ipAddress?: string | undefined;
      userAgent?: string | undefined;
      metadata?: Record<string, unknown> | undefined;
    }>,
  ): Promise<void> {
    if (entries.length === 0) {
      return;
    }

    const timestamp = new Date();

    try {
      await this.auditModel.insertMany(
        entries.map(e => ({ ...e, timestamp })),
        // Persist every row we can rather than losing the batch to one bad entry.
        { ordered: false },
      );
    } catch (error) {
      this.logger.error(
        `Failed to write ${entries.length} opt-out audit row(s): ` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async checkOptOutStatus(
    phoneNumber: string,
    includeAuditLog: boolean = false,
    includeStats: boolean = false,
  ): Promise<OptOutStatusResponseDto> {
    const operationId = this.generateOperationId();
    const startTime = Date.now();

    try {
      const sanitized = this.phoneValidator.sanitizePhoneNumber(phoneNumber);

      if (!this.phoneValidator.validatePhoneNumber(sanitized)) {
        this.logger.warn(
          `Invalid phone number format attempted: ${this.phoneValidator.maskPhoneNumber(phoneNumber)}`,
          {
            operationId,
            phoneNumber: this.phoneValidator.maskPhoneNumber(phoneNumber),
          },
        );
        throw new BadRequestException(appError('INVALID_PHONE'));
      }

      const record = await this.optOutModel
        .findOne({
          phoneNumber: sanitized,
          status: { $ne: OptOutRecordStatus.REVOKED },
        })
        .lean()
        .exec();

      if (!record) {
        this.logger.debug(`No opt-out record found for phone number`, {
          operationId,
          phoneNumber: this.phoneValidator.maskPhoneNumber(sanitized),
          processingTimeMs: Date.now() - startTime,
        });

        return {
          phoneNumber: this.phoneValidator.maskPhoneNumber(sanitized),
          isOptedOut: false,
          status: OptOutRecordStatus.ACTIVE,
          scope: OptOutScope.ALL_SMS,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
      }

      // Check if record is expired
      const isExpired = record.expiresAt ? new Date() > record.expiresAt : false;
      if (isExpired && record.status !== OptOutRecordStatus.EXPIRED) {
        await this.optOutModel.updateOne(
          { _id: record._id },
          {
            status: OptOutRecordStatus.EXPIRED,
            isOptedOut: false,
          },
        );

        await this.writeAuditEntries([
          {
            recordId: record._id,
            action: 'expired',
            reason: 'Record automatically expired',
            metadata: { operationId },
          },
        ]);

        this.logger.warn(`Opt-out record expired and updated`, {
          operationId,
          phoneNumber: this.phoneValidator.maskPhoneNumber(sanitized),
          recordId: record._id.toString(),
        });
      }

      const response: OptOutStatusResponseDto = {
        phoneNumber: this.phoneValidator.maskPhoneNumber(sanitized),
        isOptedOut: isExpired ? false : record.isOptedOut,
        status: isExpired ? OptOutRecordStatus.EXPIRED : record.status,
        scope: record.scope,
        optedOutAt: record.optedOutAt,
        optedInAt: record.optedInAt,
        reason: record.reason,
        expiresAt: record.expiresAt,
        isExpired,
        userId: record.userId?.toString(),
        source: record.source,
        metadata: record.metadata,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      };

      if (includeAuditLog) {
        response.auditLog = await this.fetchAuditForRecord(record._id);
      }

      if (includeStats) {
        response.messageStats = record.messageStats as IMessageStats | undefined;
      }

      this.logger.debug(`Opt-out status checked successfully`, {
        operationId,
        phoneNumber: this.phoneValidator.maskPhoneNumber(sanitized),
        isOptedOut: response.isOptedOut,
        status: response.status,
        processingTimeMs: Date.now() - startTime,
      });

      return response;
    } catch (error) {
      this.logger.error(`Failed to check opt-out status`, {
        operationId,
        phoneNumber: this.phoneValidator.maskPhoneNumber(phoneNumber),
        error: (error as Error).message,
        stack: (error as Error).stack,
        processingTimeMs: Date.now() - startTime,
      });

      if (error instanceof BadRequestException) {
        throw error;
      }

      throw new InternalServerErrorException(appError('SMS_OPT_OUT_FAILED'));
    }
  }

  async handleOptOut(optOutRequest: OptOutRequestDto): Promise<OptOutOperationResponseDto> {
    const operationId = this.generateOperationId();
    const startTime = Date.now();

    try {
      const sanitized = this.phoneValidator.sanitizePhoneNumber(optOutRequest.phoneNumber);

      if (!this.phoneValidator.validatePhoneNumber(sanitized)) {
        this.logger.warn(`Invalid phone number format for opt-out`, {
          operationId,
          phoneNumber: this.phoneValidator.maskPhoneNumber(optOutRequest.phoneNumber),
        });
        throw new BadRequestException(appError('INVALID_PHONE'));
      }

      // Calculate expiration date if not provided
      const expiresAt = new Date();
      expiresAt.setDate(expiresAt.getDate() + this.defaultExpirationDays);

      // Prepare metadata
      const metadata: IOptOutMetadata = {
        ...optOutRequest.metadata,
        operationId,
        requestTimestamp: new Date().toISOString(),
      };

      const updateData = {
        phoneNumber: sanitized,
        isOptedOut: true,
        status: OptOutRecordStatus.ACTIVE,
        scope: optOutRequest.scope ?? OptOutScope.ALL_SMS,
        reason: optOutRequest.reason ?? OptOutReason.USER_REQUESTED,
        optedOutAt: new Date(),
        expiresAt,
        userId: optOutRequest.userId ? new Types.ObjectId(optOutRequest.userId) : undefined,
        ipAddress: optOutRequest.ipAddress,
        userAgent: optOutRequest.userAgent,
        source: optOutRequest.source,
        metadata,
        lastVerifiedAt: new Date(),
        isVerified: true,
        retryCount: 0,
      };

      // `$unset`, not `optedInAt: undefined`: Mongoose drops undefined keys, so
      // a number opted out again kept the date of its earlier opt-in.
      const result = await this.optOutModel
        .findOneAndUpdate(
          { phoneNumber: sanitized },
          { $set: updateData, $unset: { optedInAt: 1 } },
          { upsert: true, new: true, runValidators: true },
        )
        .exec();

      await this.writeAuditEntries([
        {
          recordId: result._id,
          action: 'opt_out',
          reason: optOutRequest.reason ?? OptOutReason.USER_REQUESTED,
          ...(optOutRequest.userId !== undefined
            ? { userId: new Types.ObjectId(optOutRequest.userId) }
            : {}),
          ...(optOutRequest.ipAddress !== undefined ? { ipAddress: optOutRequest.ipAddress } : {}),
          ...(optOutRequest.userAgent !== undefined ? { userAgent: optOutRequest.userAgent } : {}),
          metadata: { operationId, source: optOutRequest.source },
        },
      ]);

      // Emit event for downstream processing
      this.eventEmitter.emit('sms.opt-out.processed', {
        phoneNumber: sanitized,
        userId: optOutRequest.userId,
        reason: optOutRequest.reason,
        scope: optOutRequest.scope,
        recordId: result._id.toString(),
        operationId,
      });

      const response: OptOutOperationResponseDto = {
        success: true,
        message: 'Phone number successfully opted out from SMS notifications',
        phoneNumber: this.phoneValidator.maskPhoneNumber(sanitized),
        details: {
          previousStatus: false, // We could check this from existing record
          newStatus: true,
          reason: optOutRequest.reason ?? OptOutReason.USER_REQUESTED,
          scope: optOutRequest.scope ?? OptOutScope.ALL_SMS,
          recordId: result._id.toString(),
        },
        timestamp: new Date(),
        operationId,
      };

      this.logger.warn(`Opt-out processed successfully`, {
        operationId,
        phoneNumber: this.phoneValidator.maskPhoneNumber(sanitized),
        reason: optOutRequest.reason,
        scope: optOutRequest.scope,
        userId: optOutRequest.userId,
        recordId: result._id.toString(),
        processingTimeMs: Date.now() - startTime,
      });

      return response;
    } catch (error) {
      this.logger.error(`Failed to process opt-out`, {
        operationId,
        phoneNumber: this.phoneValidator.maskPhoneNumber(optOutRequest.phoneNumber),
        error: (error as Error).message,
        stack: (error as Error).stack,
        processingTimeMs: Date.now() - startTime,
      });

      if (error instanceof BadRequestException) {
        throw error;
      }

      throw new InternalServerErrorException(appError('SMS_OPT_OUT_FAILED'));
    }
  }

  async handleOptIn(optInRequest: OptInRequestDto): Promise<OptOutOperationResponseDto> {
    const operationId = this.generateOperationId();
    const startTime = Date.now();

    try {
      const sanitized = this.phoneValidator.sanitizePhoneNumber(optInRequest.phoneNumber);

      if (!this.phoneValidator.validatePhoneNumber(sanitized)) {
        this.logger.warn(`Invalid phone number format for opt-in`, {
          operationId,
          phoneNumber: this.phoneValidator.maskPhoneNumber(optInRequest.phoneNumber),
        });
        throw new BadRequestException(appError('INVALID_PHONE'));
      }

      // Check if record exists
      const existingRecord = await this.optOutModel.findOne({ phoneNumber: sanitized }).exec();

      if (!existingRecord) {
        this.logger.warn(`Attempted to opt-in non-existent record`, {
          operationId,
          phoneNumber: this.phoneValidator.maskPhoneNumber(sanitized),
        });
        throw new NotFoundException(appError('SMS_OPT_OUT_NOT_FOUND'));
      }

      if (!existingRecord.isOptedOut) {
        this.logger.warn(`Phone number already opted in`, {
          operationId,
          phoneNumber: this.phoneValidator.maskPhoneNumber(sanitized),
        });

        return {
          success: true,
          message: 'Phone number is already opted in for SMS notifications',
          phoneNumber: this.phoneValidator.maskPhoneNumber(sanitized),
          details: {
            previousStatus: false,
            newStatus: false,
            reason: OptOutReason.USER_REQUESTED,
            scope: existingRecord.scope,
            recordId: existingRecord._id.toString(),
          },
          timestamp: new Date(),
          operationId,
        };
      }

      // Prepare metadata
      const metadata: IOptOutMetadata = {
        ...optInRequest.metadata,
        operationId,
        requestTimestamp: new Date().toISOString(),
        previousOptOutReason: existingRecord.reason,
      };

      const result = await this.optOutModel
        .findOneAndUpdate(
          { phoneNumber: sanitized },
          {
            $set: {
              isOptedOut: false,
              status: OptOutRecordStatus.ACTIVE,
              optedInAt: new Date(),
              userId: optInRequest.userId
                ? new Types.ObjectId(optInRequest.userId)
                : existingRecord.userId,
              ipAddress: optInRequest.ipAddress,
              userAgent: optInRequest.userAgent,
              source: optInRequest.source,
              metadata,
              lastVerifiedAt: new Date(),
              isVerified: true,
            },
            // Clear the opt-out expiry. `expiresAt: undefined` was dropped by
            // Mongoose: the record read as expired and the TTL index deleted it.
            $unset: { expiresAt: 1 },
          },
          { new: true, runValidators: true },
        )
        .exec();

      if (!result) {
        throw new InternalServerErrorException(appError('SMS_OPT_OUT_FAILED'));
      }

      await this.writeAuditEntries([
        {
          recordId: result._id,
          action: 'opt_in',
          reason: 'User requested opt-in',
          ...(optInRequest.userId !== undefined
            ? { userId: new Types.ObjectId(optInRequest.userId) }
            : {}),
          ...(optInRequest.ipAddress !== undefined ? { ipAddress: optInRequest.ipAddress } : {}),
          ...(optInRequest.userAgent !== undefined ? { userAgent: optInRequest.userAgent } : {}),
          metadata: { operationId, source: optInRequest.source },
        },
      ]);

      // Emit event for downstream processing
      this.eventEmitter.emit('sms.opt-in.processed', {
        phoneNumber: sanitized,
        userId: optInRequest.userId,
        previousReason: existingRecord.reason,
        recordId: result._id.toString(),
        operationId,
      });

      const response: OptOutOperationResponseDto = {
        success: true,
        message: 'Phone number successfully opted in for SMS notifications',
        phoneNumber: this.phoneValidator.maskPhoneNumber(sanitized),
        details: {
          previousStatus: true,
          newStatus: false,
          reason: OptOutReason.USER_REQUESTED,
          scope: result.scope,
          recordId: result._id.toString(),
        },
        timestamp: new Date(),
        operationId,
      };

      this.logger.warn(`Opt-in processed successfully`, {
        operationId,
        phoneNumber: this.phoneValidator.maskPhoneNumber(sanitized),
        userId: optInRequest.userId,
        recordId: result._id.toString(),
        processingTimeMs: Date.now() - startTime,
      });

      return response;
    } catch (error) {
      this.logger.error(`Failed to process opt-in`, {
        operationId,
        phoneNumber: this.phoneValidator.maskPhoneNumber(optInRequest.phoneNumber),
        error: (error as Error).message,
        stack: (error as Error).stack,
        processingTimeMs: Date.now() - startTime,
      });

      if (error instanceof BadRequestException || error instanceof NotFoundException) {
        throw error;
      }

      throw new InternalServerErrorException(appError('SMS_OPT_OUT_FAILED'));
    }
  }

  private validateBulkRequestSize(phoneNumberCount: number): void {
    if (phoneNumberCount > this.maxBulkSize) {
      throw new BadRequestException(appError('BULK_TOO_LARGE', { max: this.maxBulkSize }));
    }
  }

  private processPhoneNumbers(
    phoneNumbers: string[],
    operationId: string,
  ): {
    sanitizedNumbers: string[];
    phoneNumberMap: Map<string, string>;
    results: Record<string, OptOutStatusResponseDto>;
    totalErrors: number;
  } {
    const sanitizedNumbers: string[] = [];
    const phoneNumberMap = new Map<string, string>();
    const results: Record<string, OptOutStatusResponseDto> = {};
    let totalErrors = 0;

    for (const phoneNumber of phoneNumbers) {
      try {
        const sanitized = this.phoneValidator.sanitizePhoneNumber(phoneNumber);
        if (this.phoneValidator.validatePhoneNumber(sanitized)) {
          sanitizedNumbers.push(sanitized);
          phoneNumberMap.set(sanitized, phoneNumber);
        } else {
          results[phoneNumber] = this.createFailSafeResponse(phoneNumber);
          totalErrors++;
        }
      } catch (error) {
        this.logPhoneNumberValidationError(operationId, phoneNumber, error as Error);
        results[phoneNumber] = this.createFailSafeResponse(phoneNumber);
        totalErrors++;
      }
    }

    return { sanitizedNumbers, phoneNumberMap, results, totalErrors };
  }

  private createFailSafeResponse(phoneNumber: string): OptOutStatusResponseDto {
    return {
      phoneNumber: this.phoneValidator.maskPhoneNumber(phoneNumber),
      isOptedOut: true, // Fail safe - treat invalid numbers as opted out
      status: OptOutRecordStatus.ACTIVE,
      scope: OptOutScope.ALL_SMS,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  }

  private logPhoneNumberValidationError(
    operationId: string,
    phoneNumber: string,
    error: Error,
  ): void {
    this.logger.warn(`Invalid phone number in bulk request`, {
      operationId,
      phoneNumber: this.phoneValidator.maskPhoneNumber(phoneNumber),
      error: error.message,
    });
  }

  private async fetchOptOutRecords(
    sanitizedNumbers: string[],
  ): Promise<LeanDocument<OptOutRecordDocument>[]> {
    const records = await this.optOutModel
      .find({
        phoneNumber: { $in: sanitizedNumbers },
        status: { $ne: OptOutRecordStatus.REVOKED },
      })
      .lean()
      .exec();
    return records;
  }

  private createRecordLookupMap(
    records: LeanDocument<OptOutRecordDocument>[],
  ): Map<string, LeanDocument<OptOutRecordDocument>> {
    const recordMap = new Map<string, LeanDocument<OptOutRecordDocument>>();
    records.forEach(record => recordMap.set(record.phoneNumber, record));
    return recordMap;
  }

  private processOptOutResults(
    sanitizedNumbers: string[],
    phoneNumberMap: Map<string, string>,
    recordMap: Map<string, LeanDocument<OptOutRecordDocument>>,
    existingResults: Record<string, OptOutStatusResponseDto>,
    bulkRequest: BulkOptOutCheckDto,
    auditByRecord: Map<string, IOptOutAuditEntry[]> | undefined,
  ): {
    processedResults: Record<string, OptOutStatusResponseDto>;
    counters: { totalOptedOut: number; totalActive: number };
  } {
    const results = { ...existingResults };
    let totalOptedOut = 0;
    let totalActive = 0;

    for (const sanitized of sanitizedNumbers) {
      const originalNumber = phoneNumberMap.get(sanitized);
      if (!originalNumber) {
        continue;
      }
      const record = recordMap.get(sanitized);

      if (!record) {
        results[originalNumber] = this.createActiveResponse(sanitized);
        totalActive++;
      } else {
        const response = this.createRecordResponse(record, sanitized, bulkRequest, auditByRecord);
        results[originalNumber] = response;

        if (response.isOptedOut) {
          totalOptedOut++;
        } else {
          totalActive++;
        }
      }
    }

    return {
      processedResults: results,
      counters: { totalOptedOut, totalActive },
    };
  }

  private createActiveResponse(sanitizedPhoneNumber: string): OptOutStatusResponseDto {
    return {
      phoneNumber: this.phoneValidator.maskPhoneNumber(sanitizedPhoneNumber),
      isOptedOut: false,
      status: OptOutRecordStatus.ACTIVE,
      scope: OptOutScope.ALL_SMS,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  }

  /**
   * Stays synchronous, and takes the audit entries rather than fetching them.
   * It is called once per phone number in a bulk check — up to `maxBulkSize` (1000)
   * — so fetching here would be an N+1 of that size. The caller resolves the whole
   * batch in one query.
   */
  private createRecordResponse(
    record: LeanDocument<OptOutRecordDocument>,
    sanitizedPhoneNumber: string,
    bulkRequest: BulkOptOutCheckDto,
    auditByRecord: Map<string, IOptOutAuditEntry[]> | undefined,
  ): OptOutStatusResponseDto {
    const isExpired = record.expiresAt ? new Date() > record.expiresAt : false;
    const effectiveOptedOut = isExpired ? false : record.isOptedOut;

    const response: OptOutStatusResponseDto = {
      phoneNumber: this.phoneValidator.maskPhoneNumber(sanitizedPhoneNumber),
      isOptedOut: effectiveOptedOut,
      status: isExpired ? OptOutRecordStatus.EXPIRED : record.status,
      scope: record.scope,
      optedOutAt: record.optedOutAt,
      optedInAt: record.optedInAt,
      reason: record.reason,
      expiresAt: record.expiresAt,
      isExpired,
      userId: record.userId?.toString(),
      source: record.source,
      metadata: record.metadata,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };

    if (bulkRequest.includeAuditLog === true) {
      response.auditLog = auditByRecord?.get(record._id.toString()) ?? [];
    }

    if (bulkRequest.includeStats === true) {
      response.messageStats = record.messageStats;
    }

    return response;
  }

  private buildBulkResponse(
    results: Record<string, OptOutStatusResponseDto>,
    totalProcessed: number,
    totalOptedOut: number,
    totalActive: number,
    totalErrors: number,
    processingTimeMs: number,
  ): BulkOptOutStatusResponseDto {
    return {
      results,
      totalProcessed,
      totalOptedOut,
      totalActive,
      totalErrors,
      processedAt: new Date(),
      processingTimeMs,
    };
  }

  private logBulkOperationSuccess(
    operationId: string,
    response: BulkOptOutStatusResponseDto,
  ): void {
    this.logger.warn(`Bulk opt-out status check completed`, {
      operationId,
      totalProcessed: response.totalProcessed,
      totalOptedOut: response.totalOptedOut,
      totalActive: response.totalActive,
      totalErrors: response.totalErrors,
      processingTimeMs: response.processingTimeMs,
    });
  }

  private logBulkOperationError(
    operationId: string,
    totalRequested: number,
    error: Error,
    processingTimeMs: number,
  ): void {
    this.logger.error(`Failed to process bulk opt-out check`, {
      operationId,
      totalRequested,
      error: error.message,
      stack: error.stack,
      processingTimeMs,
    });
  }

  async bulkCheckOptOutStatus(
    bulkRequest: BulkOptOutCheckDto,
  ): Promise<BulkOptOutStatusResponseDto> {
    const operationId = this.generateOperationId();
    const startTime = Date.now();

    try {
      this.validateBulkRequestSize(bulkRequest.phoneNumbers.length);

      const { sanitizedNumbers, phoneNumberMap, results, totalErrors } = this.processPhoneNumbers(
        bulkRequest.phoneNumbers,
        operationId,
      );

      const records = await this.fetchOptOutRecords(sanitizedNumbers);
      const recordMap = this.createRecordLookupMap(records);

      // One query for the whole batch, and only when the caller asked for it — a
      // bulk check can cover up to maxBulkSize numbers.
      const auditByRecord =
        bulkRequest.includeAuditLog === true
          ? await this.fetchAuditByRecord(records.map(record => record._id))
          : undefined;

      const { processedResults, counters } = this.processOptOutResults(
        sanitizedNumbers,
        phoneNumberMap,
        recordMap,
        results,
        bulkRequest,
        auditByRecord,
      );

      const response = this.buildBulkResponse(
        processedResults,
        bulkRequest.phoneNumbers.length,
        counters.totalOptedOut,
        counters.totalActive,
        totalErrors,
        Date.now() - startTime,
      );

      this.logBulkOperationSuccess(operationId, response);
      return response;
    } catch (error) {
      this.logBulkOperationError(
        operationId,
        bulkRequest.phoneNumbers.length,
        error as Error,
        Date.now() - startTime,
      );

      if (error instanceof BadRequestException) {
        throw error;
      }

      throw new InternalServerErrorException(appError('SMS_OPT_OUT_FAILED'));
    }
  }

  async getOptOutList(query: OptOutQueryDto): Promise<OptOutListResponseDto> {
    const operationId = this.generateOperationId();
    const startTime = Date.now();

    try {
      const page = query.page ?? 1;
      const limit = Math.min(query.limit ?? 50, 1000);
      const skip = (page - 1) * limit;
      const sortBy =
        query.sortBy !== null && query.sortBy !== undefined && query.sortBy.length > 0
          ? query.sortBy
          : 'createdAt';
      const sortOrder = query.sortOrder === 'asc' ? 1 : -1;

      // Build filter criteria
      const filter: FilterQuery<OptOutRecordDocument> = {};

      if (query.phoneNumber) {
        filter.phoneNumber = query.phoneNumber;
      }

      if (query.userId) {
        filter.userId = new Types.ObjectId(query.userId);
      }

      if (query.status !== null && query.status !== undefined) {
        filter.status = query.status;
      }

      if (query.reason !== null && query.reason !== undefined) {
        filter.reason = query.reason;
      }

      if (query.scope !== null && query.scope !== undefined) {
        filter.scope = query.scope;
      }

      if (query.isOptedOut !== undefined) {
        filter.isOptedOut = query.isOptedOut;
      }

      // Date range filtering
      if (query.startDate || query.endDate) {
        const createdAtFilter: { $gte?: Date; $lte?: Date } = {};
        if (query.startDate) {
          createdAtFilter.$gte = query.startDate;
        }
        if (query.endDate) {
          createdAtFilter.$lte = query.endDate;
        }
        filter.createdAt = createdAtFilter;
      }

      // Text search
      if (query.search) {
        // The shared word search, over the fields the text index covered.
        searchRegex.addWordsSearch(filter, query.search, ['phoneNumber', 'reason', 'source']);
      }

      // Execute queries in parallel
      const [records, total] = await Promise.all([
        this.optOutModel
          .find(filter)
          .sort({ [sortBy]: sortOrder })
          .skip(skip)
          .limit(limit)
          .lean()
          .exec(),
        this.optOutModel.countDocuments(filter).exec(),
      ]);

      // Transform records to response format
      // Resolved before the map, in one query for the whole page. Fetching per
      // record inside the map would be an N+1 — and it is skipped entirely when the
      // caller did not ask for the audit log.
      const auditByRecord =
        query.includeAuditLog === true
          ? await this.fetchAuditByRecord(records.map(record => record._id))
          : undefined;

      const data: OptOutStatusResponseDto[] = records.map(record => {
        const isExpired = record.expiresAt ? new Date() > record.expiresAt : false;

        const response: OptOutStatusResponseDto = {
          phoneNumber: this.phoneValidator.maskPhoneNumber(record.phoneNumber),
          isOptedOut: isExpired ? false : record.isOptedOut,
          status: isExpired ? OptOutRecordStatus.EXPIRED : record.status,
          scope: record.scope,
          optedOutAt: record.optedOutAt,
          optedInAt: record.optedInAt,
          reason: record.reason,
          expiresAt: record.expiresAt,
          isExpired,
          userId: record.userId?.toString(),
          source: record.source,
          metadata: record.metadata,
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
        };

        if (query.includeAuditLog === true) {
          response.auditLog = auditByRecord?.get(record._id.toString()) ?? [];
        }

        if (query.includeStats === true) {
          response.messageStats = record.messageStats as IMessageStats | undefined;
        }

        return response;
      });

      const totalPages = Math.ceil(total / limit);

      const response: OptOutListResponseDto = {
        data,
        pagination: {
          page,
          limit,
          total,
          totalPages,
          hasNext: page < totalPages,
          hasPrev: page > 1,
        },
        query: {
          filters: filter,
          sort: { field: sortBy, order: query.sortOrder ?? 'desc' },
          search: query.search,
        },
        timestamp: new Date(),
      };

      this.logger.debug(`Opt-out list retrieved successfully`, {
        operationId,
        page,
        limit,
        total,
        recordsReturned: data.length,
        processingTimeMs: Date.now() - startTime,
      });

      return response;
    } catch (error) {
      this.logger.error(`Failed to retrieve opt-out list`, {
        operationId,
        query,
        error: (error as Error).message,
        stack: (error as Error).stack,
        processingTimeMs: Date.now() - startTime,
      });

      throw new InternalServerErrorException(appError('SMS_OPT_OUT_FAILED'));
    }
  }

  async cleanupExpiredRecords(): Promise<{ updated: number; errors: number }> {
    const operationId = this.generateOperationId();
    const startTime = Date.now();

    try {
      const expiredFilter = {
        expiresAt: { $lte: new Date() },
        status: { $ne: OptOutRecordStatus.EXPIRED },
        isOptedOut: true,
      };

      // The ids have to be collected before the update: `updateMany` reports only a
      // count, and once the records are marked EXPIRED the filter no longer matches
      // them, so there would be no way to know which ones to audit afterwards.
      // Projected to _id only — nothing else is needed.
      const expiring = await this.optOutModel.find(expiredFilter).select('_id').lean().exec();

      const result = await this.optOutModel
        .updateMany(expiredFilter, {
          status: OptOutRecordStatus.EXPIRED,
          isOptedOut: false,
        })
        .exec();

      await this.writeAuditEntries(
        expiring.map(record => ({
          recordId: record._id,
          action: 'expired' as const,
          reason: 'Automatic cleanup - record expired',
          metadata: { operationId, cleanupType: 'scheduled' },
        })),
      );

      this.logger.warn(`Expired opt-out records cleanup completed`, {
        operationId,
        recordsUpdated: result.modifiedCount,
        processingTimeMs: Date.now() - startTime,
      });

      return {
        updated: result.modifiedCount,
        errors: 0,
      };
    } catch (error) {
      this.logger.error(`Failed to cleanup expired opt-out records`, {
        operationId,
        error: (error as Error).message,
        stack: (error as Error).stack,
        processingTimeMs: Date.now() - startTime,
      });

      return {
        updated: 0,
        errors: 1,
      };
    }
  }

  async canSendMessage(
    phoneNumber: string,
    messageType: string = 'general',
  ): Promise<{
    canSend: boolean;
    reason?: string | undefined;
    record?: OptOutStatusResponseDto | undefined;
  }> {
    try {
      const status = await this.checkOptOutStatus(phoneNumber);

      if (!status.isOptedOut) {
        return { canSend: true, record: status };
      }

      // Check if the message type is allowed based on scope
      const record: OptOutRecordDocument | null = await this.optOutModel
        .findOne({
          phoneNumber: this.phoneValidator.sanitizePhoneNumber(phoneNumber),
        })
        .exec();

      if (!record) {
        return { canSend: true, record: status };
      }

      const canSend = record.canReceiveMessageType(messageType);

      return {
        canSend,
        reason: canSend
          ? undefined
          : `Phone number is opted out for ${messageType} messages (scope: ${record.scope})`,
        record: status,
      };
    } catch (error) {
      this.logger.error(`Failed to check message send permission`, {
        phoneNumber: this.phoneValidator.maskPhoneNumber(phoneNumber),
        messageType,
        error: (error as Error).message,
      });

      // Fail safe - don't send if can't verify
      return {
        canSend: false,
        reason: 'Unable to verify opt-out status',
      };
    }
  }

  private generateOperationId(): string {
    return `opt-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
  }

  async getOptOutStatistics(
    startDate?: Date,
    endDate?: Date,
  ): Promise<{
    totalOptOuts: number;
    totalOptIns: number;
    activeOptOuts: number;
    expiredRecords: number;
    byReason: Record<string, number>;
    byScope: Record<string, number>;
    recentActivity: number;
  }> {
    const operationId = this.generateOperationId();
    const startTime = Date.now();

    try {
      const dateFilter: FilterQuery<OptOutRecordDocument> = {};
      if (startDate || endDate) {
        const createdAtFilter: { $gte?: Date; $lte?: Date } = {};
        if (startDate) {
          createdAtFilter.$gte = startDate;
        }
        if (endDate) {
          createdAtFilter.$lte = endDate;
        }
        dateFilter.createdAt = createdAtFilter;
      }

      const [
        totalOptOuts,
        totalOptIns,
        activeOptOuts,
        expiredRecords,
        reasonStats,
        scopeStats,
        recentActivity,
      ] = await Promise.all([
        this.optOutModel.countDocuments({ ...dateFilter, isOptedOut: true }).exec(),
        this.optOutModel
          .countDocuments({ ...dateFilter, isOptedOut: false, optedInAt: { $exists: true } })
          .exec(),
        this.optOutModel
          .countDocuments({ isOptedOut: true, status: OptOutRecordStatus.ACTIVE })
          .exec(),
        this.optOutModel.countDocuments({ status: OptOutRecordStatus.EXPIRED }).exec(),
        this.optOutModel
          .aggregate([{ $match: dateFilter }, { $group: { _id: '$reason', count: { $sum: 1 } } }])
          .exec(),
        this.optOutModel
          .aggregate([{ $match: dateFilter }, { $group: { _id: '$scope', count: { $sum: 1 } } }])
          .exec(),
        this.optOutModel
          .countDocuments({
            updatedAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
          })
          .exec(),
      ]);

      const byReason: Record<string, number> = {};
      reasonStats.forEach((stat: { _id: string; count: number }) => {
        byReason[stat._id] = stat.count;
      });

      const byScope: Record<string, number> = {};
      scopeStats.forEach((stat: { _id: string; count: number }) => {
        byScope[stat._id] = stat.count;
      });

      this.logger.debug(`Opt-out statistics generated`, {
        operationId,
        totalOptOuts,
        activeOptOuts,
        processingTimeMs: Date.now() - startTime,
      });

      return {
        totalOptOuts,
        totalOptIns,
        activeOptOuts,
        expiredRecords,
        byReason,
        byScope,
        recentActivity,
      };
    } catch (error) {
      this.logger.error(`Failed to generate opt-out statistics`, {
        operationId,
        error: (error as Error).message,
        stack: (error as Error).stack,
        processingTimeMs: Date.now() - startTime,
      });

      throw new InternalServerErrorException(appError('SMS_OPT_OUT_FAILED'));
    }
  }
}
