import { randomUUID } from 'node:crypto';

import { NotificationAndroidChannel } from '@foodwaste/shared';
import { InjectQueue } from '@nestjs/bull';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Queue } from 'bull';
import { Model, Types } from 'mongoose';

import { FeatureFlag, isFeatureEnabled } from '../../app-config/feature-flags';
import { NOTIFICATION_DEVICE_TOKENS_MAX } from '../../common/constants/document-limits.constant';
import type { AppLocale } from '../../common/i18n/request-locale';
import { SentryService } from '../../common/services/sentry.service';
import { isDuplicateKeyError } from '../../common/utils/mongo.utils';
import {
  type ConsentReadable,
  favoriteBackConsentOf,
  offersPushOf,
} from '../consent/favorite-back-consent';
import {
  ENGINE_SEND_JOB,
  ENGINE_SEND_JOB_OPTIONS,
  type EngineSendJob,
  engineSendJobId,
  NOTIFICATION_QUEUE,
} from '../notifications.constants';
import {
  NotificationPreference,
  NotificationPreferenceDocument,
} from '../schemas/notification-preference.schema';
import { NotificationSend, NotificationSendDocument } from '../schemas/notification-send.schema';
import { PushNotificationService } from '../services/push-notification.service';
import type { NotificationPayload } from '../types/notification.types';
import {
  DEVICE_PLATFORMS,
  type DeviceDispatchResult,
  hashToken,
  latestUnique,
} from '../utils/push-device-result.util';

import {
  CLAIMABLE_STATUSES,
  DISPATCH_LEASE_MS,
  type DispatchVerdict,
  dispatchVerdictOf,
  ERROR_TEXT_MAX,
  type FailReason,
  KEY_RELEASING_STATUSES,
  MAX_CLAIMS,
  MAX_DISPATCHES,
  mayHaveShownBy,
  RETRY_DELAYS_MS,
  SEND_LEASE_MS,
  type SendDevicePlatform,
  type SendDeviceRecord,
  sendKeyOf,
  type SkipReason,
  SWEEP_BATCH,
  tunisDayOf,
  type UnknownReason,
} from './ledger/send-ledger';
import { FavoriteBackFactsLoader } from './messages/favorite-back/favorite-back-facts.loader';
import type { FavoriteBackFacts } from './messages/favorite-back/favorite-back.facts';
import { favoriteBackMessage } from './messages/favorite-back/favorite-back.message';
import { FavoriteBackRecipientCheck } from './messages/favorite-back/favorite-back-recipient.check';
import {
  composeFavoriteBack,
  type RenderedNotification,
} from './messages/favorite-back/favorite-back.render';
import { PromotionalCapService } from './promotional-cap.service';
import { quietHoursRelease } from './quiet-hours';
import { EngineSettingsService } from './settings/engine-settings.service';

export interface PlanInput {
  userId: string;
  offerId: string;
  /** When it may go; its Tunis day is the send key's. */
  dueAt: Date;
  episodeId?: string;
  wave?: number;
}

export type PlanResult =
  { planned: true; sendId: string } | { planned: false; reason: 'duplicate' };

export type EndOutcome =
  | { status: 'sent' }
  | { status: 'skipped'; reason: SkipReason }
  | { status: 'failed'; reason: FailReason }
  | { status: 'unknown'; reason: UnknownReason };

export type ProcessOutcome =
  | EndOutcome
  | { status: 'held'; until: Date }
  | { status: 'retry_wait'; at: Date }
  | { status: 'not_claimed' }
  | { status: 'lease_lost' }
  | { status: 'check_failed' };

/** The row as a claim returns it. */
interface SendRow {
  _id: Types.ObjectId;
  type: string;
  userId: Types.ObjectId;
  offerId: Types.ObjectId;
  attempt: number;
  dispatchCount: number;
  capDay?: string;
  retryTokenHashes?: string[];
  mayHaveShown?: boolean;
}

/** The preference document fields a send reads, lean; anything may be missing or malformed. */
interface PreferenceRead extends ConsentReadable {
  globalPushEnabled?: unknown;
  deviceTokens?: unknown;
  deviceState?: unknown;
}

/** Everything a dispatch needs, decided by reads before anything is written. */
interface ReadySend {
  facts: FavoriteBackFacts;
  rendered: RenderedNotification;
  copySource: 'admin' | 'default';
  copyVersion: number;
  locale: AppLocale;
  maxPerDay: number;
  skip: ReadonlySet<string>;
  /** Each device's platform by token hash, from the device state read for the checks. */
  platforms: ReadonlyMap<string, SendDevicePlatform>;
}

type Verdict =
  | { kind: 'ready'; send: ReadySend }
  | { kind: 'held'; until: Date }
  | { kind: 'end'; outcome: EndOutcome };

interface EndWrite {
  record?: Record<string, unknown>;
  devices?: readonly SendDeviceRecord[];
  /** The cap day this send holds a place in, given back when it ends unsent. */
  capDay?: string | undefined;
}

const skipped = (reason: SkipReason): Verdict => ({
  kind: 'end',
  outcome: { status: 'skipped', reason },
});
const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

/** A device state's hash when its OS refuses notifications. A non-null object read field by field is safe as a record of unknowns. */
const deniedHashOf = (state: unknown): string[] => {
  if (typeof state !== 'object' || state === null) {
    return [];
  }
  const { tokenHash, osPermission } = state as Record<string, unknown>;
  return osPermission === 'denied' && typeof tokenHash === 'string' ? [tokenHash] : [];
};

/** Each device state's platform by token hash; a value outside DEVICE_PLATFORMS is not trusted. */
function platformsOf(prefs: PreferenceRead): Map<string, SendDevicePlatform> {
  const platforms = new Map<string, SendDevicePlatform>();
  for (const state of Array.isArray(prefs.deviceState) ? prefs.deviceState : []) {
    if (typeof state === 'object' && state !== null) {
      const { tokenHash, platform } = state as Record<string, unknown>;
      const known = DEVICE_PLATFORMS.find(value => value === platform);
      if (typeof tokenHash === 'string' && known !== undefined) {
        platforms.set(tokenHash, known);
      }
    }
  }
  return platforms;
}

type Targets = { kind: 'ok'; skip: ReadonlySet<string> } | { kind: 'none' } | { kind: 'denied' };

/**
 * The devices this send goes to: the person's devices as `dispatch` selects
 * them (the latest NOTIFICATION_DEVICE_TOKENS_MAX, once each), minus those
 * whose OS refuses notifications, and on a retry only those whose last
 * answer was "not now". The engine tells the cases apart before dispatch:
 * `none`, nothing to try (`failed: no_device`); `denied`, devices that all
 * refuse (`skipped: os_denied`, a choice, not a fault). `skip` is every other
 * device, handed to `dispatch` as `skipTokenHashes`.
 */
function targetsOf(prefs: PreferenceRead, retrying: readonly string[] | undefined): Targets {
  const tokens = Array.isArray(prefs.deviceTokens) ? prefs.deviceTokens.filter(isText) : [];
  const hashes = latestUnique(tokens).slice(-NOTIFICATION_DEVICE_TOKENS_MAX).map(hashToken);
  if (hashes.length === 0) {
    return { kind: 'none' };
  }
  const denied = new Set(
    Array.isArray(prefs.deviceState) ? prefs.deviceState.flatMap(deniedHashOf) : [],
  );
  const allowed = hashes.filter(hash => !denied.has(hash));
  if (allowed.length === 0) {
    return { kind: 'denied' };
  }
  const targets =
    retrying === undefined ? allowed : allowed.filter(hash => retrying.includes(hash));
  if (targets.length === 0) {
    return { kind: 'none' };
  }
  return { kind: 'ok', skip: new Set(hashes.filter(hash => !targets.includes(hash))) };
}

function endOf(verdict: Exclude<DispatchVerdict, 'transient'>): EndOutcome {
  switch (verdict) {
    case 'sent':
      return { status: 'sent' };
    case 'ambiguous':
      return { status: 'unknown', reason: 'ambiguous' };
    case 'no_device':
      return { status: 'failed', reason: 'no_device' };
    case 'rejected':
      return { status: 'failed', reason: 'rejected' };
  }
}

/**
 * Runs `notification_sends` rows from claim to result, at most one dispatch
 * per device per send (spec "Send state machine"). `process` is the Bull job
 * (Task 8), `sweep` the five-minute catch-up, `plan` what plan 1C's waves call.
 */
@Injectable()
export class NotificationEngine {
  private readonly logger = new Logger(NotificationEngine.name);

  constructor(
    @InjectModel(NotificationSend.name)
    private readonly sendModel: Model<NotificationSendDocument>,
    @InjectModel(NotificationPreference.name)
    private readonly preferencesModel: Model<NotificationPreferenceDocument>,
    @InjectQueue(NOTIFICATION_QUEUE) private readonly queue: Queue<EngineSendJob>,
    private readonly facts: FavoriteBackFactsLoader,
    private readonly recipients: FavoriteBackRecipientCheck,
    private readonly engineSettings: EngineSettingsService,
    private readonly cap: PromotionalCapService,
    private readonly push: PushNotificationService,
    private readonly config: ConfigService,
    private readonly sentry: SentryService,
  ) {}

  /** One planned send. A second for the same person, offer and Tunis day is refused by the key. */
  async plan(input: PlanInput, now: Date = new Date()): Promise<PlanResult> {
    let sendId: string;
    try {
      const created = await this.sendModel.create({
        type: favoriteBackMessage.type,
        userId: new Types.ObjectId(input.userId),
        offerId: new Types.ObjectId(input.offerId),
        sendKey: sendKeyOf(favoriteBackMessage.type, input.userId, input.offerId, input.dueAt),
        holdsKey: true,
        status: 'planned',
        dueAt: input.dueAt,
        nextAttemptAt: input.dueAt,
        ...(input.episodeId !== undefined
          ? { episodeId: new Types.ObjectId(input.episodeId) }
          : {}),
        ...(input.wave !== undefined ? { wave: input.wave } : {}),
      });
      sendId = String(created._id);
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        return { planned: false, reason: 'duplicate' };
      }
      throw error;
    }
    await this.enqueue(sendId, input.dueAt, now);
    return { planned: true, sendId };
  }

  async process(sendId: string, now: Date = new Date()): Promise<ProcessOutcome> {
    const owner = randomUUID();
    const row = await this.claim(sendId, owner, now);
    if (row === null) {
      return { status: 'not_claimed' };
    }
    if (row.attempt > MAX_CLAIMS) {
      const outcome = await this.end(
        row,
        owner,
        'processing',
        { status: 'failed', reason: 'claims_exhausted' },
        { capDay: row.capDay },
      );
      return outcome;
    }
    let verdict: Verdict;
    try {
      verdict = await this.check(row, now);
    } catch (error) {
      // A read failed: nothing was sent or written. The lease runs out and the sweep claims the row again.
      this.logger.error(`Send ${sendId}: a check could not be read: ${errorText(error)}`);
      this.sentry.captureException(error instanceof Error ? error : new Error(errorText(error)), {
        notificationEngine: { sendId },
      });
      return { status: 'check_failed' };
    }
    if (verdict.kind === 'held') {
      const outcome = await this.hold(row, owner, verdict.until, now);
      return outcome;
    }
    if (verdict.kind === 'end') {
      const outcome = await this.end(row, owner, 'processing', verdict.outcome, {
        capDay: row.capDay,
      });
      return outcome;
    }
    const outcome = await this.dispatch(row, owner, verdict.send, now);
    return outcome;
  }

  /**
   * The catch-up, every five minutes (Task 8): a row a crash left in
   * `dispatching` past its lease is `unknown` (FCM may have shown it; never
   * re-sent); every other due row is queued again under its due-time job id,
   * so a job still waiting is not doubled.
   */
  async sweep(now: Date = new Date()): Promise<{ unknown: number; queued: number }> {
    const lapsed = await this.sendModel
      .updateMany(
        { status: 'dispatching', nextAttemptAt: { $lte: now } },
        {
          $set: { status: 'unknown', reason: 'lease_expired' },
          $unset: { nextAttemptAt: '', leaseOwner: '' },
        },
      )
      .exec();
    const due = await this.sendModel
      .find({ status: { $in: CLAIMABLE_STATUSES }, nextAttemptAt: { $lte: now } })
      .sort({ nextAttemptAt: 1 })
      .limit(SWEEP_BATCH)
      .select('_id nextAttemptAt')
      .lean<{ _id: Types.ObjectId; nextAttemptAt: Date }[]>()
      .exec();
    let queued = 0;
    for (const row of due) {
      if (await this.enqueue(row._id.toHexString(), row.nextAttemptAt, now)) {
        queued += 1;
      }
    }
    return { unknown: lapsed.modifiedCount, queued };
  }

  private async claim(sendId: string, owner: string, now: Date): Promise<SendRow | null> {
    if (!Types.ObjectId.isValid(sendId)) {
      return null;
    }
    const row = await this.sendModel
      .findOneAndUpdate(
        {
          _id: new Types.ObjectId(sendId),
          status: { $in: CLAIMABLE_STATUSES },
          nextAttemptAt: { $lte: now },
        },
        {
          $set: {
            status: 'processing',
            leaseOwner: owner,
            nextAttemptAt: new Date(now.getTime() + SEND_LEASE_MS),
          },
          $inc: { attempt: 1 },
        },
        { new: true },
      )
      .select('type userId offerId attempt dispatchCount capDay retryTokenHashes mayHaveShown')
      .lean<SendRow>()
      .exec();
    return row;
  }

  /** The pre-send checks, in the order of the Global Constraints. Reads only. */
  private async check(row: SendRow, now: Date): Promise<Verdict> {
    const view = await this.engineSettings.current();
    const { settings } = view;
    if (
      !isFeatureEnabled(this.config, FeatureFlag.FAVORITE_BACK) ||
      !settings.types.favorite_back.enabled
    ) {
      return skipped('type_disabled');
    }
    const userId = row.userId.toHexString();
    const read = await this.facts.load(row.offerId.toHexString(), now);
    if (!read.ok) {
      return skipped(read.reason);
    }
    const { facts } = read;
    if (
      facts.pickupUntil.getTime() - now.getTime() <
      settings.minMinutesBeforePickupEnds * 60_000
    ) {
      return skipped('pickup_ending');
    }
    const recipient = await this.recipients.check(userId, facts);
    if (!recipient.ok) {
      return skipped(recipient.reason);
    }
    const prefs = await this.preferencesModel
      .findOne({ userId: row.userId })
      .select('consents channels globalPushEnabled deviceTokens deviceState')
      .lean<PreferenceRead>()
      .exec();
    if (favoriteBackConsentOf(prefs).status !== 'granted') {
      return skipped('no_consent');
    }
    if (prefs?.globalPushEnabled !== true) {
      return skipped('push_disabled');
    }
    if (offersPushOf(prefs.channels) === false) {
      return skipped('category_off');
    }
    const until = quietHoursRelease(now, settings.quietHours);
    if (until !== null) {
      return { kind: 'held', until };
    }
    const targets = targetsOf(prefs, row.retryTokenHashes);
    if (targets.kind === 'none') {
      return { kind: 'end', outcome: { status: 'failed', reason: 'no_device' } };
    }
    if (targets.kind === 'denied') {
      return skipped('os_denied');
    }
    const composed = composeFavoriteBack(
      facts,
      { locale: recipient.locale, now, scarcityMaxLeft: settings.scarcityMaxLeft },
      view.copy.favorite_back,
    );
    if (!composed.ok) {
      this.sentry.captureMessage(
        'The default push wording failed the guard; nothing was sent',
        'error',
        {
          notificationEngine: {
            sendId: row._id.toHexString(),
            locale: recipient.locale,
            rules: composed.failures.map(f => f.rule),
          },
        },
        ['notification-engine-default-copy'],
      );
      return skipped('invalid_copy');
    }
    if (composed.rejected.length > 0) {
      this.sentry.captureMessage(
        'The admin push wording failed the guard at send; the default was used',
        'warning',
        {
          notificationEngine: {
            copyVersion: view.version,
            locale: recipient.locale,
            rejected: composed.rejected.map(r => ({
              slot: r.slot,
              rules: r.failures.map(f => f.rule),
            })),
          },
        },
        ['notification-engine-admin-copy', String(view.version)],
      );
    }
    return {
      kind: 'ready',
      send: {
        facts,
        rendered: composed.rendered,
        copySource: composed.copySource,
        copyVersion: view.version,
        locale: recipient.locale,
        maxPerDay: settings.maxPromotionalPerDay,
        skip: targets.skip,
        platforms: platformsOf(prefs),
      },
    };
  }

  private async hold(row: SendRow, owner: string, until: Date, now: Date): Promise<ProcessOutcome> {
    const result = await this.sendModel
      .updateOne(
        { _id: row._id, status: 'processing', leaseOwner: owner },
        {
          $set: { status: 'held', nextAttemptAt: until, heldUntil: until },
          $unset: { leaseOwner: '' },
        },
      )
      .exec();
    if (result.modifiedCount !== 1) {
      return { status: 'lease_lost' };
    }
    await this.enqueue(row._id.toHexString(), until, now);
    return { status: 'held', until };
  }

  /** The cap place, the point of no return, the dispatch, its result. */
  private async dispatch(
    row: SendRow,
    owner: string,
    ready: ReadySend,
    now: Date,
  ): Promise<ProcessOutcome> {
    const sendId = row._id.toHexString();
    let capDay = row.capDay;
    let reservedNow = false;
    if (capDay === undefined) {
      const day = tunisDayOf(now);
      if (!(await this.cap.reserve(row.userId, day, ready.maxPerDay))) {
        const outcome = await this.end(row, owner, 'processing', {
          status: 'skipped',
          reason: 'cap_reached',
        });
        return outcome;
      }
      capDay = day;
      reservedNow = true;
    }
    const dispatchCount = row.dispatchCount + 1;
    const moved = await this.sendModel
      .updateOne(
        { _id: row._id, status: 'processing', leaseOwner: owner },
        {
          $set: {
            status: 'dispatching',
            nextAttemptAt: new Date(now.getTime() + DISPATCH_LEASE_MS),
            dispatchedAt: now,
            dispatchCount,
            copyVersion: ready.copyVersion,
            copySource: ready.copySource,
            locale: ready.locale,
            capDay,
          },
        },
      )
      .exec();
    if (moved.modifiedCount !== 1) {
      if (reservedNow) {
        await this.cap.release(row.userId, capDay);
      }
      return { status: 'lease_lost' };
    }
    const link = favoriteBackMessage.deepLink(ready.facts);
    const payload: NotificationPayload = {
      title: ready.rendered.title,
      body: ready.rendered.body,
      data: { ...link.params, trigger: link.trigger, sendId },
    };
    let devices: DeviceDispatchResult[];
    try {
      devices = await this.push.dispatch({ userId: row.userId.toHexString() }, payload, {
        tag: sendId,
        channelId: NotificationAndroidChannel.OFFERS,
        skipTokenHashes: ready.skip,
      });
    } catch (error) {
      // dispatch rejects only before its first send: nothing went out.
      this.logger.warn(`Send ${sendId}: not dispatched: ${errorText(error)}`);
      const outcome = await this.retryOrFail(
        row,
        owner,
        dispatchCount,
        now,
        capDay,
        [],
        row.retryTokenHashes,
      );
      return outcome;
    }
    const records: SendDeviceRecord[] = devices.map(device => ({
      ...device,
      ...(device.errorMessage !== undefined
        ? { errorMessage: device.errorMessage.slice(0, ERROR_TEXT_MAX) }
        : {}),
      platform: ready.platforms.get(device.tokenHash) ?? 'unknown',
      attempt: dispatchCount,
    }));
    const verdict = dispatchVerdictOf(devices);
    if (verdict === 'transient') {
      const retrying = devices
        .filter(device => device.result === 'transient')
        .map(device => device.tokenHash);
      const outcome = await this.retryOrFail(
        row,
        owner,
        dispatchCount,
        now,
        capDay,
        records,
        retrying,
      );
      return outcome;
    }
    const outcome = await this.end(row, owner, 'dispatching', endOf(verdict), {
      devices: records,
      capDay,
      record: verdict === 'sent' ? { sentAt: now } : {},
    });
    return outcome;
  }

  private async retryOrFail(
    row: SendRow,
    owner: string,
    dispatchCount: number,
    now: Date,
    capDay: string,
    devices: readonly SendDeviceRecord[],
    retrying: readonly string[] | undefined,
  ): Promise<ProcessOutcome> {
    if (dispatchCount >= MAX_DISPATCHES) {
      const outcome = await this.end(
        row,
        owner,
        'dispatching',
        { status: 'failed', reason: 'transient_exhausted' },
        {
          devices,
          capDay,
          ...(retrying !== undefined ? { record: { retryTokenHashes: [...retrying] } } : {}),
        },
      );
      return outcome;
    }
    // Defined: dispatchCount < MAX_DISPATCHES = RETRY_DELAYS_MS.length + 1.
    const at = new Date(now.getTime() + (RETRY_DELAYS_MS[dispatchCount - 1] ?? 0));
    const result = await this.sendModel
      .updateOne(
        { _id: row._id, status: 'dispatching', leaseOwner: owner },
        {
          $set: {
            status: 'retry_wait',
            nextAttemptAt: at,
            ...(retrying !== undefined ? { retryTokenHashes: [...retrying] } : {}),
            ...(mayHaveShownBy(devices) ? { mayHaveShown: true } : {}),
          },
          $unset: { leaseOwner: '' },
          ...(devices.length > 0 ? { $push: { devices: { $each: [...devices] } } } : {}),
        },
      )
      .exec();
    if (result.modifiedCount !== 1) {
      return { status: 'lease_lost' };
    }
    await this.enqueue(row._id.toHexString(), at, now);
    return { status: 'retry_wait', at };
  }

  /**
   * A terminal status from the one this worker holds. Skipped and failed give
   * the key and the cap place back, except for a send that may have shown on a
   * device (now or on an earlier dispatch): anything but `sent` ends it
   * `unknown: ambiguous`, which keeps both, so that day never tells the device
   * again. The row has no field for the reason it would have ended with; it is logged.
   */
  private async end(
    row: SendRow,
    owner: string,
    from: 'processing' | 'dispatching',
    reached: EndOutcome,
    write: EndWrite = {},
  ): Promise<ProcessOutcome> {
    const devices = write.devices ?? [];
    const shown = row.mayHaveShown === true || mayHaveShownBy(devices);
    const outcome: EndOutcome =
      shown && KEY_RELEASING_STATUSES.includes(reached.status)
        ? { status: 'unknown', reason: 'ambiguous' }
        : reached;
    if (outcome !== reached && 'reason' in reached) {
      this.logger.warn(
        `Send ${row._id.toHexString()}: would end ${reached.status} (${reached.reason}) but may have shown; kept as unknown`,
      );
    }
    const releases = KEY_RELEASING_STATUSES.includes(outcome.status);
    const result = await this.sendModel
      .updateOne(
        { _id: row._id, status: from, leaseOwner: owner },
        {
          $set: {
            ...write.record,
            status: outcome.status,
            ...('reason' in outcome ? { reason: outcome.reason } : {}),
            ...(releases ? { holdsKey: false } : {}),
            ...(shown ? { mayHaveShown: true } : {}),
          },
          $unset: { nextAttemptAt: '', leaseOwner: '' },
          ...(devices.length > 0 ? { $push: { devices: { $each: [...devices] } } } : {}),
        },
      )
      .exec();
    if (result.modifiedCount !== 1) {
      return { status: 'lease_lost' };
    }
    if (releases && write.capDay !== undefined) {
      await this.cap.release(row.userId, write.capDay);
    }
    return outcome;
  }

  /** Queues the row's job for `dueAt`. A failure is logged, not thrown: the row is in MongoDB and the sweep queues it. */
  private async enqueue(sendId: string, dueAt: Date, now: Date): Promise<boolean> {
    try {
      await this.queue.add(
        ENGINE_SEND_JOB,
        { sendId },
        {
          ...ENGINE_SEND_JOB_OPTIONS,
          jobId: engineSendJobId(sendId, dueAt),
          delay: Math.max(0, dueAt.getTime() - now.getTime()),
        },
      );
      return true;
    } catch (error) {
      this.logger.error(`Send ${sendId}: job not queued, the sweep will: ${errorText(error)}`);
      return false;
    }
  }
}
