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
import { isDuplicateKeyError, objectIdHexOf } from '../../common/utils/mongo.utils';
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
import {
  NotificationStatsService,
  type StatField,
  type StatsKeyFields,
  statsKeyOf,
} from '../outcomes/notification-stats.service';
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
  DISPATCH_TIMEOUT_MS,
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
  type SendStatus,
  type SkipReason,
  SWEEP_BATCH,
  SWEEP_BUDGET_MS,
  tunisDayOf,
  type UnknownReason,
} from './ledger/send-ledger';
import { FavoriteBackFactsLoader } from './messages/favorite-back/favorite-back-facts.loader';
import type { FavoriteBackFacts } from './messages/favorite-back/favorite-back.facts';
import { favoriteBackMessage } from './messages/favorite-back/favorite-back.message';
import { checkFavoriteBackOffer } from './messages/favorite-back/favorite-back.offer-check';
import { FavoriteBackRecipientCheck } from './messages/favorite-back/favorite-back-recipient.check';
import {
  composeFavoriteBack,
  type RenderedNotification,
} from './messages/favorite-back/favorite-back.render';
import { PromotionalCapService } from './promotional-cap.service';
import { quietHoursRelease } from './quiet-hours';
import { EngineSettingsService } from './settings/engine-settings.service';

export interface PlanInput {
  /** ObjectId hex, any case; anything else is refused (`invalid_id`). */
  userId: string;
  offerId: string;
  /** When it may go; its Tunis day is the send key's. */
  dueAt: Date;
  episodeId?: string;
  wave?: number;
}

export type PlanResult =
  { planned: true; sendId: string } | { planned: false; reason: 'duplicate' | 'invalid_id' };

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
  /** The devices to send to, by token hash: handed to `dispatch` as its allow-list. */
  targets: ReadonlySet<string>;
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

type Targets = { kind: 'ok'; send: ReadonlySet<string> } | { kind: 'none' } | { kind: 'denied' };

/**
 * The devices this send goes to: the person's devices as `dispatch` selects
 * them (the latest NOTIFICATION_DEVICE_TOKENS_MAX, once each), minus those
 * whose OS refuses notifications, and on a retry only those whose last
 * answer was "not now". The engine tells the cases apart before dispatch:
 * `none`, nothing to try (`failed: no_device`); `denied`, devices that all
 * refuse (`skipped: os_denied`, a choice, not a fault). `send` is handed to
 * `dispatch` as `onlyTokenHashes`, so a device registered after this read
 * is not sent to.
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
  return { kind: 'ok', send: new Set(targets) };
}

/** The counter an end moves: `sent`, or its status and reason. */
function statFieldOf(outcome: EndOutcome): StatField {
  switch (outcome.status) {
    case 'sent':
      return 'sent';
    case 'skipped':
      return `skipped.${outcome.reason}`;
    case 'failed':
      return `failed.${outcome.reason}`;
    case 'unknown':
      return `unknown.${outcome.reason}`;
  }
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
 * Runs `notification_sends` rows from claim to result (spec "Send state
 * machine"). A device that may have shown the push is never sent it again; a
 * device whose answer was "not now" (`transient`) is retried, so it can be
 * dispatched up to MAX_DISPATCHES times. `process` is the Bull job (Task 8),
 * `sweep` the five-minute catch-up, `plan` what plan 1C's waves call.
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
    private readonly stats: NotificationStatsService,
  ) {}

  /** One planned send. A second for the same person, offer and Tunis day is refused by the key. */
  async plan(input: PlanInput, now: Date = new Date()): Promise<PlanResult> {
    // One spelling per id before the key is built: "ABC.." and "abc.." are one person.
    const userId = objectIdHexOf(input.userId);
    const offerId = objectIdHexOf(input.offerId);
    const episodeId = input.episodeId === undefined ? undefined : objectIdHexOf(input.episodeId);
    if (userId === null || offerId === null || episodeId === null) {
      return { planned: false, reason: 'invalid_id' };
    }
    let sendId: string;
    try {
      const created = await this.sendModel.create({
        type: favoriteBackMessage.type,
        userId: new Types.ObjectId(userId),
        offerId: new Types.ObjectId(offerId),
        sendKey: sendKeyOf(favoriteBackMessage.type, userId, offerId, input.dueAt),
        holdsKey: true,
        status: 'planned',
        dueAt: input.dueAt,
        nextAttemptAt: input.dueAt,
        ...(episodeId !== undefined ? { episodeId: new Types.ObjectId(episodeId) } : {}),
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
    const started = Date.now();
    // `now` moved on by the time this call has run: the checks can take a while.
    const clock = () => new Date(now.getTime() + Math.max(0, Date.now() - started));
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
        now,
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
      const outcome = await this.end(row, owner, 'processing', verdict.outcome, now);
      return outcome;
    }
    const outcome = await this.dispatch(row, owner, verdict.send, now, clock);
    return outcome;
  }

  /**
   * The catch-up, every five minutes (Task 8): a row a crash left in
   * `dispatching` past its lease ends `unknown: lease_expired` (FCM may have
   * shown it; never re-sent), keeping the key and the cap place whether or not
   * `mayHaveShown` was set; every other due row is queued again under its
   * due-time job id, so a job still waiting is not doubled. Due rows are read
   * oldest first, SWEEP_BATCH a page, until none is left or `budgetMs` is
   * spent (checked between pages, so at least one page always goes); what a
   * spent budget leaves is the next tick's oldest.
   */
  async sweep(
    now: Date = new Date(),
    budgetMs: number = SWEEP_BUDGET_MS,
  ): Promise<{ unknown: number; queued: number }> {
    const started = Date.now();
    const unknown = await this.endLapsed(now);
    let queued = 0;
    let after: { _id: Types.ObjectId; nextAttemptAt: Date } | undefined;
    do {
      const page = await this.dueAfter(after, now);
      for (const row of page) {
        if (await this.enqueue(row._id.toHexString(), row.nextAttemptAt, now)) {
          queued += 1;
        }
      }
      after = page.length === SWEEP_BATCH ? page[page.length - 1] : undefined;
    } while (after !== undefined && Date.now() - started < budgetMs);
    return { unknown, queued };
  }

  /**
   * Every `dispatching` row whose lease ran out ends `unknown: lease_expired`,
   * one conditional write each (a worker finishing it meanwhile wins), each
   * end counted once on the Tunis day of `now`. A crash leaves only a few.
   */
  private async endLapsed(now: Date): Promise<number> {
    const lapsedFilter = { status: 'dispatching', nextAttemptAt: { $lte: now } };
    const lapsed = await this.sendModel
      .find(lapsedFilter)
      .select('_id')
      .lean<{ _id: Types.ObjectId }[]>()
      .exec();
    let ended = 0;
    for (const { _id } of lapsed) {
      const row = await this.sendModel
        .findOneAndUpdate(
          { _id, ...lapsedFilter },
          {
            $set: { status: 'unknown', reason: 'lease_expired' },
            $unset: { nextAttemptAt: '', leaseOwner: '' },
          },
          { new: true },
        )
        .select('type copyVersion locale')
        .lean<StatsKeyFields>()
        .exec();
      if (row !== null) {
        ended += 1;
        await this.stats.increment(statsKeyOf(row, now), 'unknown.lease_expired');
      }
    }
    return ended;
  }

  /** One page of due rows, by (nextAttemptAt, _id), strictly after `after`: rows due at the same instant are neither skipped nor read twice. */
  private async dueAfter(
    after: { _id: Types.ObjectId; nextAttemptAt: Date } | undefined,
    now: Date,
  ): Promise<{ _id: Types.ObjectId; nextAttemptAt: Date }[]> {
    const page = await this.sendModel
      .find({
        status: { $in: CLAIMABLE_STATUSES },
        nextAttemptAt: { $lte: now },
        ...(after !== undefined
          ? {
              $or: [
                { nextAttemptAt: { $gt: after.nextAttemptAt } },
                { nextAttemptAt: after.nextAttemptAt, _id: { $gt: after._id } },
              ],
            }
          : {}),
      })
      .sort({ nextAttemptAt: 1, _id: 1 })
      .limit(SWEEP_BATCH)
      .select('_id nextAttemptAt')
      .lean<{ _id: Types.ObjectId; nextAttemptAt: Date }[]>()
      .exec();
    return page;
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
      .select('type userId offerId attempt dispatchCount retryTokenHashes mayHaveShown')
      .lean<SendRow>()
      .exec();
    return row;
  }

  /**
   * The pre-send checks, in the order of the Global Constraints. Reads only.
   * Settings that cannot be read throw (fail closed): `process` reports it and
   * leaves the row for the sweep, as for any read here that throws.
   */
  private async check(row: SendRow, now: Date): Promise<Verdict> {
    const view = await this.engineSettings.current();
    const { settings } = view;
    const userId = row.userId.toHexString();
    const offer = await checkFavoriteBackOffer({
      featureOn: isFeatureEnabled(this.config, FeatureFlag.FAVORITE_BACK),
      settings,
      now,
      facts: async () => {
        const read = await this.facts.load(row.offerId.toHexString(), now);
        return read;
      },
    });
    if (!offer.ok) {
      return skipped(offer.reason);
    }
    const { facts } = offer;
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
        targets: targets.send,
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

  /**
   * The cap place, the point of no return, the dispatch, its result.
   *
   * The place belongs to the send, not to this worker, and is taken only while
   * the row is still this worker's. Every dispatch takes it
   * for the Tunis day it goes out on: taking it again for the same send and
   * day is a no-op, and a new day starts a new list, so a retry or a hold that
   * crosses midnight counts on the day it may be shown, or ends `cap_reached`
   * when that day is full. Only after the take does the lease-checked move to
   * `dispatching` write `capDay`, so a row with a `capDay` held a place that
   * day. A worker whose move misses has lost the row: it gives the place back
   * only when the row has meanwhile ended `skipped` or `failed`, whose own
   * release may have run before this take; a row still running keeps it, and
   * its owner sends on it or its end gives it back. A crash at any point
   * leaves at most the row's own place, which the same paths settle.
   */
  private async dispatch(
    row: SendRow,
    owner: string,
    ready: ReadySend,
    now: Date,
    clock: () => Date,
  ): Promise<ProcessOutcome> {
    const sendId = row._id.toHexString();
    // A worker that lost the row during the checks takes nothing.
    if (
      (await this.sendModel.exists({ _id: row._id, status: 'processing', leaseOwner: owner })) ===
      null
    ) {
      return { status: 'lease_lost' };
    }
    const capDay = tunisDayOf(clock());
    if (!(await this.cap.reserve(row.userId, row._id, capDay, ready.maxPerDay))) {
      const outcome = await this.end(
        row,
        owner,
        'processing',
        { status: 'skipped', reason: 'cap_reached' },
        now,
      );
      return outcome;
    }
    const dispatchCount = row.dispatchCount + 1;
    // The dispatch lease counts from this write, however long the checks took.
    const movedAt = clock();
    const moved = await this.sendModel
      .updateOne(
        { _id: row._id, status: 'processing', leaseOwner: owner },
        {
          $set: {
            status: 'dispatching',
            nextAttemptAt: new Date(movedAt.getTime() + DISPATCH_LEASE_MS),
            dispatchedAt: movedAt,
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
      await this.giveBackIfEnded(row);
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
        onlyTokenHashes: ready.targets,
        timeoutMs: DISPATCH_TIMEOUT_MS,
      });
    } catch (error) {
      // dispatch rejects only before its first send: nothing went out.
      this.logger.warn(`Send ${sendId}: not dispatched: ${errorText(error)}`);
      const outcome = await this.retryOrFail(
        row,
        owner,
        dispatchCount,
        now,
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
      const outcome = await this.retryOrFail(row, owner, dispatchCount, now, records, retrying);
      return outcome;
    }
    const outcome = await this.end(row, owner, 'dispatching', endOf(verdict), now, {
      devices: records,
      record: verdict === 'sent' ? { sentAt: now } : {},
    });
    return outcome;
  }

  private async retryOrFail(
    row: SendRow,
    owner: string,
    dispatchCount: number,
    now: Date,
    devices: readonly SendDeviceRecord[],
    retrying: readonly string[] | undefined,
  ): Promise<ProcessOutcome> {
    if (dispatchCount >= MAX_DISPATCHES) {
      const outcome = await this.end(
        row,
        owner,
        'dispatching',
        { status: 'failed', reason: 'transient_exhausted' },
        now,
        {
          devices,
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
   * the key and the cap place back (and drop `capDay`: the row holds none), except for a send that may have shown on a
   * device (now or on an earlier dispatch): anything but `sent` ends it
   * `unknown: ambiguous`, which keeps both, so that day never tells the device
   * again. The row has no field for the reason it would have ended with; it is
   * logged. (A lapsed dispatch is ended by `sweep`, as `unknown: lease_expired`.)
   * The end is counted once, after the write that made it, on the Tunis day of
   * `now` (a sent row's `sentAt`): `sent`, or its reason (plan 1C stats).
   */
  private async end(
    row: SendRow,
    owner: string,
    from: 'processing' | 'dispatching',
    reached: EndOutcome,
    now: Date,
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
    const ended = await this.sendModel
      .findOneAndUpdate(
        { _id: row._id, status: from, leaseOwner: owner },
        {
          $set: {
            ...write.record,
            status: outcome.status,
            ...('reason' in outcome ? { reason: outcome.reason } : {}),
            ...(releases ? { holdsKey: false } : {}),
            ...(shown ? { mayHaveShown: true } : {}),
          },
          $unset: { nextAttemptAt: '', leaseOwner: '', ...(releases ? { capDay: '' } : {}) },
          ...(devices.length > 0 ? { $push: { devices: { $each: [...devices] } } } : {}),
        },
        { new: true },
      )
      .select('type copyVersion locale')
      .lean<StatsKeyFields>()
      .exec();
    if (ended === null) {
      return { status: 'lease_lost' };
    }
    await this.stats.increment(statsKeyOf(ended, now), statFieldOf(outcome));
    // Whatever place this send holds goes back: none, if it never took one (a
    // crash between the take and the move leaves one with no `capDay` yet).
    if (releases) {
      await this.cap.release(row.userId, row._id);
    }
    return outcome;
  }

  /**
   * After a move to `dispatching` that missed, the place this worker took goes
   * back when the row has meanwhile ended `skipped` or `failed`: that end's
   * own release may have run before the take. A row still running, or ended
   * `sent` or `unknown` on that place, keeps it (fail closed).
   */
  private async giveBackIfEnded(row: SendRow): Promise<void> {
    const current = await this.sendModel
      .findById(row._id)
      .select('status')
      .lean<{ status: SendStatus }>()
      .exec();
    if (current !== null && KEY_RELEASING_STATUSES.includes(current.status)) {
      await this.cap.release(row.userId, row._id);
    }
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
