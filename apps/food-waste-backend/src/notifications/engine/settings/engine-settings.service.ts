import {
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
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
  type CopyOverride,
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

/** The stored favourite-back wording as written, before any parsing; undefined when there is none. */
const storedFavoriteBack = (raw: unknown): unknown =>
  typeof raw === 'object' && raw !== null
    ? (raw as Record<string, unknown>)['favorite_back']
    : undefined;

const copyOf = (raw: unknown): CopyOverrides => {
  const stored = storedFavoriteBack(raw);
  return stored === undefined ? {} : { favorite_back: parseCopyOverride(stored).override };
};

/**
 * The save-time check on a favourite-back wording, shared by a wording save
 * and a rollback: a malformed slot, then the guard over the slots and the
 * worst cases. Throws the 400 field list; returns the parsed override.
 */
function checkedFavoriteBackCopy(raw: unknown): CopyOverride {
  const { override, errors } = parseCopyOverride(raw);
  if (errors.length > 0) {
    throw fieldErrorsException(errors);
  }
  const violations = validateFavoriteBackCopy(override);
  if (violations.length > 0) {
    throw fieldErrorsException(violations);
  }
  return override;
}

/**
 * A read of the settings store, or NOTIFICATION_SETTINGS_UNAVAILABLE (503)
 * when the store cannot be read: every route that reads it (the reads, the
 * saves, the rollback, the history) answers the same translated error, and
 * the engine's check fails closed on it.
 */
async function readable<T>(read: Promise<T>): Promise<T> {
  try {
    const result = await read;
    return result;
  } catch (error) {
    throw new ServiceUnavailableException(appError('NOTIFICATION_SETTINGS_UNAVAILABLE'), {
      cause: error,
    });
  }
}

/**
 * The engine's settings and the admin's wording, one appended version per
 * save. `current()` is what every send and the admin pages read: the code
 * defaults (version 0) when nothing was ever saved. A store that cannot be
 * read is not "nothing saved": it fails closed (owner, 2026-10-30), so no
 * send goes out under defaults the admin may have changed.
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

  /**
   * Throws NOTIFICATION_SETTINGS_UNAVAILABLE (503) when the store cannot be
   * read: the engine's check catches it (nothing sent, the row left for the
   * sweep, Sentry told), and an admin route answers it translated.
   */
  async current(): Promise<EngineSettingsView> {
    const row = await readable(this.latest());
    return this.viewOf(row, true);
  }

  async history(limit: number): Promise<EngineSettingsView[]> {
    const rows = await readable(
      this.model.find().sort({ version: -1 }).limit(limit).lean<StoredRow[]>().exec(),
    );
    return rows.map(row => this.viewOf(row, false));
  }

  async saveSettings(dto: UpdateEngineSettingsDto, adminId: string): Promise<EngineSettingsView> {
    const quiet = quietHoursProblem(dto.settings.quietHours);
    if (quiet !== null) {
      const problem: FieldError = { field: 'settings.quietHours', ...quiet };
      throw fieldErrorsException([problem]);
    }
    const latest = this.viewOf(await readable(this.latest()), false);
    const settings: EngineSettings = {
      types: {
        favorite_back: { enabled: dto.settings.types.favorite_back.enabled },
        // Left out by an admin page built before this switch existed: kept as it is.
        price_reduced: {
          enabled:
            dto.settings.types.price_reduced?.enabled ??
            latest.settings.types.price_reduced.enabled,
        },
      },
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
    const override = checkedFavoriteBackCopy(dto.copy);
    const latest = this.viewOf(await readable(this.latest()), false);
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
    const row =
      version === 0
        ? null
        : await readable(this.model.findOne({ version }).lean<StoredRow>().exec());
    if (version !== 0 && row === null) {
      throw new NotFoundException(appError('CONFIG_VERSION_NOT_FOUND', { version }));
    }
    const target = this.viewOf(row, false);
    // The old wording goes live again: it passes today's save check, or nothing is written.
    const stored = storedFavoriteBack(row?.copy);
    if (stored !== undefined) {
      checkedFavoriteBackCopy(stored);
    }
    const latest = this.viewOf(await readable(this.latest()), false);
    const view = await this.append(
      latest,
      { settings: target.settings, copy: target.copy },
      dto,
      adminId,
      version,
    );
    return view;
  }

  /** The newest stored version; callers read it through `readable`. */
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
