import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { appError } from '../../../common/errors';
import { type FieldError, fieldErrorsException } from '../../../common/errors/validation-errors';
import { SentryService } from '../../../common/services/sentry.service';
import { isDuplicateKeyError } from '../../../common/utils/mongo.utils';
import {
  NotificationEngineSettings,
  NotificationEngineSettingsDocument,
} from '../../schemas/notification-engine-settings.schema';
import {
  type CopyOverrides,
  parseCopyOverride,
} from '../messages/favorite-back/favorite-back.slots';
import { validateFavoriteBackCopy } from '../messages/favorite-back/favorite-back.validation';

import {
  clampSettings,
  DEFAULT_ENGINE_SETTINGS,
  type EngineSettings,
  quietHoursProblem,
} from './engine-settings';
import type {
  RollbackEngineSettingsDto,
  UpdateEngineCopyDto,
  UpdateEngineSettingsDto,
} from './engine-settings.dto';

export interface EngineSettingsView {
  version: number;
  settings: EngineSettings;
  copy: CopyOverrides;
  createdBy: string | null;
  reason: string | null;
  createdAt: string | null;
  restoredFrom: number | null;
}

interface StoredRow {
  version: number;
  settings?: unknown;
  copy?: unknown;
  createdBy?: unknown;
  reason?: unknown;
  createdAt?: unknown;
  restoredFrom?: unknown;
}

const DEFAULTS_VIEW: EngineSettingsView = Object.freeze({
  version: 0,
  settings: DEFAULT_ENGINE_SETTINGS,
  copy: {},
  createdBy: null,
  reason: null,
  createdAt: null,
  restoredFrom: null,
});

const copyOf = (raw: unknown): CopyOverrides => {
  const stored =
    typeof raw === 'object' && raw !== null
      ? (raw as Record<string, unknown>)['favorite_back']
      : undefined;
  return stored === undefined ? {} : { favorite_back: parseCopyOverride(stored).override };
};

/**
 * The engine's settings and the admin's wording, one appended version per
 * save. `current()` is what every send reads: it never throws, and answers
 * the code defaults when the store is empty or cannot be read.
 */
@Injectable()
export class EngineSettingsService {
  /** Versions already reported as clamped by this process: one Sentry warning each. */
  private readonly reported = new Set<number>();

  constructor(
    @InjectModel(NotificationEngineSettings.name)
    private readonly model: Model<NotificationEngineSettingsDocument>,
    private readonly sentry: SentryService,
  ) {}

  async current(): Promise<EngineSettingsView> {
    try {
      const view = this.viewOf(await this.latest(), true);
      return view;
    } catch (error) {
      this.sentry.captureException(error instanceof Error ? error : new Error(String(error)), {
        notificationEngine: { settings: 'unreadable; code defaults applied' },
      });
      return DEFAULTS_VIEW;
    }
  }

  async history(limit: number): Promise<EngineSettingsView[]> {
    const rows = await this.model
      .find()
      .sort({ version: -1 })
      .limit(limit)
      .lean<StoredRow[]>()
      .exec();
    return rows.map(row => this.viewOf(row, false));
  }

  async saveSettings(dto: UpdateEngineSettingsDto, adminId: string): Promise<EngineSettingsView> {
    const quiet = quietHoursProblem(dto.settings.quietHours);
    if (quiet !== null) {
      const problem: FieldError = { field: 'settings.quietHours', ...quiet };
      throw fieldErrorsException([problem]);
    }
    const latest = this.viewOf(await this.latest(), false);
    const settings: EngineSettings = {
      types: { favorite_back: { enabled: dto.settings.types.favorite_back.enabled } },
      quietHours: { start: dto.settings.quietHours.start, end: dto.settings.quietHours.end },
      maxPromotionalPerDay: dto.settings.maxPromotionalPerDay,
      peoplePerBag: dto.settings.peoplePerBag,
      waveIntervalMinutes: dto.settings.waveIntervalMinutes,
      maxWaves: dto.settings.maxWaves,
      settleMinutes: dto.settings.settleMinutes,
      minMinutesBeforePickupEnds: dto.settings.minMinutesBeforePickupEnds,
      scarcityMaxLeft: dto.settings.scarcityMaxLeft,
    };
    const view = await this.append(latest, { settings, copy: latest.copy }, dto, adminId);
    return view;
  }

  async saveCopy(dto: UpdateEngineCopyDto, adminId: string): Promise<EngineSettingsView> {
    const { override, errors } = parseCopyOverride(dto.copy);
    if (errors.length > 0) {
      throw fieldErrorsException(errors);
    }
    const violations = validateFavoriteBackCopy(override);
    if (violations.length > 0) {
      throw fieldErrorsException(violations);
    }
    const latest = this.viewOf(await this.latest(), false);
    const copy: CopyOverrides =
      Object.keys(override).length === 0 ? {} : { favorite_back: override };
    const view = await this.append(latest, { settings: latest.settings, copy }, dto, adminId);
    return view;
  }

  async rollback(
    version: number,
    dto: RollbackEngineSettingsDto,
    adminId: string,
  ): Promise<EngineSettingsView> {
    const target =
      version === 0
        ? DEFAULTS_VIEW
        : this.viewOfNullable(await this.model.findOne({ version }).lean<StoredRow>().exec());
    if (target === null) {
      throw new NotFoundException(appError('CONFIG_VERSION_NOT_FOUND', { version }));
    }
    const latest = this.viewOf(await this.latest(), false);
    const view = await this.append(
      latest,
      { settings: target.settings, copy: target.copy },
      dto,
      adminId,
      version,
    );
    return view;
  }

  private async latest(): Promise<StoredRow | null> {
    const row = await this.model.findOne().sort({ version: -1 }).lean<StoredRow>().exec();
    return row;
  }

  private async append(
    latest: EngineSettingsView,
    next: { settings: EngineSettings; copy: CopyOverrides },
    change: { baseVersion: number; reason: string },
    adminId: string,
    restoredFrom?: number,
  ): Promise<EngineSettingsView> {
    if (latest.version !== change.baseVersion) {
      throw new ConflictException(appError('CONFLICT'));
    }
    try {
      // Cloned: the defaults are frozen, and Mongoose owns what it is handed.
      const created = await this.model.create({
        version: latest.version + 1,
        settings: structuredClone(next.settings),
        copy: structuredClone(next.copy),
        createdBy: new Types.ObjectId(adminId),
        reason: change.reason,
        ...(restoredFrom !== undefined ? { restoredFrom } : {}),
      });
      return this.viewOf(created.toObject() as StoredRow, false);
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new ConflictException(appError('CONFLICT'));
      }
      throw error;
    }
  }

  private viewOfNullable(row: StoredRow | null): EngineSettingsView | null {
    return row === null ? null : this.viewOf(row, false);
  }

  private viewOf(row: StoredRow | null, report: boolean): EngineSettingsView {
    if (row === null) {
      return DEFAULTS_VIEW;
    }
    const { settings, clamped } = clampSettings(row.settings);
    if (report && clamped.length > 0 && !this.reported.has(row.version)) {
      this.reported.add(row.version);
      this.sentry.captureMessage(
        'Notification engine settings were outside their bounds and were clamped',
        'warning',
        { notificationEngine: { version: row.version, clamped } },
        ['notification-engine-settings-clamped', String(row.version)],
      );
    }
    return {
      version: row.version,
      settings,
      copy: copyOf(row.copy),
      createdBy: row.createdBy instanceof Types.ObjectId ? row.createdBy.toHexString() : null,
      reason: typeof row.reason === 'string' ? row.reason : null,
      createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
      restoredFrom: typeof row.restoredFrom === 'number' ? row.restoredFrom : null,
    };
  }
}
