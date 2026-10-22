import { UserStatus } from '@foodwaste/shared';
import { BeforeApplicationShutdown, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectModel } from '@nestjs/mongoose';
import { isEmail } from 'class-validator';
import { Model, Types } from 'mongoose';

import { SentryService } from '../common/services/sentry.service';
import { SupabaseStorageService } from '../common/services/supabase-storage.service';
import { EmailService } from '../email/email.service';
import { Establishment } from '../establishments/schemas/establishment.schema';
import { Order } from '../orders/schemas/order.schema';
import { RefundRequest } from '../payments/schemas/refund-request.schema';
import { User } from '../users/schemas/user.schema';

import { REFUND_CASE_OPENED, type RefundCaseOpenedEvent } from './order-issues.events';
import { OrderIssue } from './schemas/order-issue.schema';
import {
  buildSupportEmail,
  type SupportEmailCase,
  type SupportEmailOrderFacts,
  type SupportEmailParty,
} from './support-email.template';

/**
 * A failed send is retried after 5 minutes, then 10, 20, 40... capped at 6
 * hours, and never given up: every case is a customer waiting for a refund or
 * an answer, so an outage of hours or days only delays the email. The delay
 * after attempt n is min(BASE * 2^(n-1), MAX).
 */
export const SUPPORT_EMAIL_RETRY_BASE_MS = 5 * 60 * 1000;
export const SUPPORT_EMAIL_RETRY_MAX_MS = 6 * 60 * 60 * 1000;

/**
 * From this failed attempt on, the case raises its one alert (stamped as
 * `supportEmailAlertedAt`, so it goes out once even when the 3rd try died
 * mid-send or its bookkeeping failed, and a case the previous version stopped
 * at 5 alerts on its next failure): with the delays above, about 15 to 20
 * minutes after the first try. The alert goes to Sentry, not by email,
 * because email is what is failing.
 */
export const SUPPORT_EMAIL_ALERT_AT_ATTEMPT = 3;

/** The wait before the next try, once `attempts` tries have failed. */
export function supportEmailRetryDelayMs(attempts: number): number {
  const exponent = Math.max(0, attempts - 1);
  // 2^7 * 5 min already passes the cap; clamping the exponent keeps it finite.
  const delay = SUPPORT_EMAIL_RETRY_BASE_MS * 2 ** Math.min(exponent, 16);
  return Math.min(delay, SUPPORT_EMAIL_RETRY_MAX_MS);
}

/**
 * A claimed send that has not finished after this long is presumed dead (the
 * process restarted mid-send) and may be claimed again: the claim sets
 * `supportEmailNextAttemptAt` this far ahead, and a failure replaces it with
 * the retry delay. Longer than one send
 * (SUPPORT_EMAIL_SEND_TIMEOUT_MS) and longer than a whole sweep tick
 * (SUPPORT_EMAIL_SWEEP_BUDGET_MS plus one send), shorter than the 5-minute
 * sweep interval.
 */
export const SUPPORT_EMAIL_LEASE_MS = 4 * 60 * 1000;

/**
 * One send - signed photo link, then EmailService with its own three attempts
 * (10 s axios timeout each, 1 s and 2 s backoff, about 33 s at worst) - is
 * abandoned after this and counted as a failed attempt. If it did go out after
 * all, the next attempt carries the same idempotency key and is not sent twice.
 */
export const SUPPORT_EMAIL_SEND_TIMEOUT_MS = 60 * 1000;

/**
 * A sweep stops claiming new items once it has run this long, so with one send
 * still in flight a tick ends within budget + send timeout = 3 minutes: inside
 * the 4-minute lease (no item is claimed twice by overlapping ticks) and the
 * 5-minute cron lock. What is left waits for the next tick.
 */
export const SUPPORT_EMAIL_SWEEP_BUDGET_MS = 2 * 60 * 1000;

/**
 * The day the outbox fields shipped. During the deploy the previous version
 * can still open refund cases, and it writes no `supportEmailAttempts`, so a
 * case created from this instant with the field missing is still due. Cases
 * from before it are history and are never mailed retroactively (no flood of
 * old cases on deploy). A fixed constant, not "now minus X": the cut-off must
 * not move.
 */
export const SUPPORT_OUTBOX_LAUNCH = new Date('2026-10-21T00:00:00.000Z');

/** Signed photo links in the email stay valid this long. */
const PHOTO_LINK_SECONDS = 7 * 24 * 60 * 60;

/**
 * Refund cases support must process by hand. `anomalous_payment` cases are not
 * mailed: today they reach support only as a warning log and on the admin
 * order detail, with no notification (an open gap, see the spec). Admin cancels and admin refunds write `merchant_cancel` too, and reach
 * support through the sweep (they emit no event).
 */
export const MAILED_REFUND_REASONS: readonly string[] = ['consumer_cancel', 'merchant_cancel'];

/** An account in these states has no one behind it to answer. */
const UNREACHABLE_STATUSES: ReadonlySet<string> = new Set<string>([
  UserStatus.DELETED,
  UserStatus.ANONYMIZED,
]);

const SWEEP_BATCH = 50;

type OutboxModel = Model<OrderIssue> | Model<RefundRequest>;

/** Names the outbox in logs and in the provider idempotency key (hyphens only). */
type OutboxKind = 'order-issues' | 'refund-requests';

interface OrderForEmail {
  _id: Types.ObjectId;
  orderNumber: string;
  status: string;
  deliveryMode?: string;
  paymentProvider?: string;
  paymentStatus?: string;
  paymentDetails?: { method?: string };
  pricing?: { subtotal?: number; deliveryFee?: number; total?: number };
  createdAt?: Date;
  paidAt?: Date;
  pickedUpAt?: Date;
  deliveredAt?: Date;
  completedAt?: Date;
  expiresAt?: Date;
  cancellationReason?: string;
  pickupDetails?: { actualPickupTime?: Date };
  items?: Array<{
    offerTitle?: string;
    quantity?: number;
    unitPrice?: number;
    totalPrice?: number;
  }>;
  establishmentId: Types.ObjectId;
  customerId: Types.ObjectId;
}

interface EmailFacts {
  order: SupportEmailOrderFacts;
  store: SupportEmailParty;
  consumer: SupportEmailParty;
  /** The consumer's address when someone is there to answer, else null (no Reply-To). */
  consumerReplyTo: string | null;
}

const ORDER_EMAIL_FIELDS =
  'orderNumber status deliveryMode paymentProvider paymentStatus paymentDetails.method ' +
  'pricing.subtotal pricing.deliveryFee pricing.total createdAt paidAt pickedUpAt deliveredAt ' +
  'completedAt expiresAt cancellationReason pickupDetails.actualPickupTime items.offerTitle ' +
  'items.quantity items.unitPrice items.totalPrice establishmentId customerId';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Thrown inside a send so the failure is counted and logged with its reason. */
class SupportEmailNotSendable extends Error {}

/**
 * The support outbox: one email per issue report and per consumer_cancel or
 * merchant_cancel refund case, sent after the document committed.
 *
 * Durable. The document is the outbox entry: `supportEmailSentAt` null means
 * not sent. Each try first claims the document (attempts + 1, lease stamp) in
 * one conditional update, so the immediate send and the sweep, on any worker,
 * never send the same email at the same time; a send that fails leaves
 * `supportEmailSentAt` null and schedules the next try with a growing delay
 * (supportEmailRetryDelayMs), with no last try, and alerts Sentry once from
 * SUPPORT_EMAIL_ALERT_AT_ATTEMPT on. A case that can never be mailed (its
 * report or order no longer exists) is set aside with the reason
 * (`supportEmailNotSendable`) and alerted once, instead of being retried
 * forever. Each case has a stable provider
 * idempotency key, so a send that went out but could not be marked sent is
 * not mailed again by the retry.
 *
 * Never throws out of a send: one case failing (database, storage, provider)
 * is logged with its id and the others carry on.
 */
@Injectable()
export class SupportCaseMailerService implements BeforeApplicationShutdown {
  private readonly logger = new Logger(SupportCaseMailerService.name);
  /** Sends started from a request, so a shutdown lets them finish. */
  private readonly pending = new Set<Promise<void>>();
  /** Instance fields so a test can shrink them; production uses the constants. */
  private readonly sendTimeoutMs: number = SUPPORT_EMAIL_SEND_TIMEOUT_MS;
  private readonly sweepBudgetMs: number = SUPPORT_EMAIL_SWEEP_BUDGET_MS;

  constructor(
    @InjectModel(OrderIssue.name) private readonly issueModel: Model<OrderIssue>,
    @InjectModel(RefundRequest.name) private readonly refundModel: Model<RefundRequest>,
    @InjectModel(Order.name) private readonly orderModel: Model<Order>,
    @InjectModel(Establishment.name) private readonly establishmentModel: Model<Establishment>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    private readonly emailService: EmailService,
    private readonly storage: SupabaseStorageService,
    private readonly configService: ConfigService,
    private readonly sentry: SentryService,
  ) {}

  // ── Entry points ─────────────────────────────────────────────────────────

  /** Starts the email for a report without making the caller wait. */
  dispatchIssueReport(issueId: Types.ObjectId): void {
    this.track(this.sendIssueReport(issueId));
  }

  /** After a cancellation committed: email the refund cases it opened. */
  @OnEvent(REFUND_CASE_OPENED)
  onRefundCaseOpened(event: RefundCaseOpenedEvent): void {
    if (!Types.ObjectId.isValid(event.orderId)) {
      return;
    }
    this.track(this.sendRefundCasesForOrder(new Types.ObjectId(event.orderId)));
  }

  async beforeApplicationShutdown(): Promise<void> {
    await Promise.allSettled([...this.pending]);
  }

  /**
   * One sweep: the reports and refund cases whose email is due, oldest first,
   * until SWEEP_BATCH each or the time budget runs out. Returns how many went
   * out. `at` shifts the clock (tests run "later" sweeps); every claim still
   * takes its own reading of that clock, not the tick's start.
   */
  async sendDue(at?: Date): Promise<number> {
    const offsetMs = at ? at.getTime() - Date.now() : 0;
    const clock = (): Date => new Date(Date.now() + offsetMs);
    const startedAt = Date.now();
    const withinBudget = (): boolean => Date.now() - startedAt < this.sweepBudgetMs;

    let sent = 0;
    const issues = await this.issueModel
      .find(this.dueFilter(clock()))
      .sort({ createdAt: 1 })
      .limit(SWEEP_BATCH)
      .select('_id')
      .lean();
    for (const issue of issues) {
      if (!withinBudget()) {
        return sent;
      }
      if (await this.sendIssueReport(issue._id, clock())) {
        sent++;
      }
    }
    if (!withinBudget()) {
      return sent;
    }
    const cases = await this.refundModel
      .find({ ...this.dueFilter(clock()), reason: { $in: MAILED_REFUND_REASONS } })
      .sort({ createdAt: 1 })
      .limit(SWEEP_BATCH)
      .select('_id')
      .lean();
    for (const refundCase of cases) {
      if (!withinBudget()) {
        return sent;
      }
      if (await this.sendRefundCase(refundCase._id, clock())) {
        sent++;
      }
    }
    return sent;
  }

  // ── Issue reports ────────────────────────────────────────────────────────

  /** Claims and sends one report's email. True only when it went out on this call. */
  async sendIssueReport(issueId: Types.ObjectId, now: Date = new Date()): Promise<boolean> {
    const sent = await this.process(this.issueModel, 'order-issues', issueId, now, {}, async () => {
      const issue = await this.issueModel.findById(issueId).lean();
      if (!issue) {
        throw new SupportEmailNotSendable('the report no longer exists');
      }
      const facts = await this.loadOrderFacts(issue.orderId);

      let photoUrl: string | null = null;
      let photoPathWithoutLink: string | null = null;
      if (issue.photoPath) {
        try {
          photoUrl = await this.storage.getPrivateSignedUrl(issue.photoPath, PHOTO_LINK_SECONDS);
        } catch (error) {
          // The report still goes out; support can find the photo by its path.
          this.logger.warn(
            `Issue report ${issueId.toString()}: no signed photo link (${messageOf(error)}), sending without it`,
          );
          photoPathWithoutLink = issue.photoPath;
        }
      }

      const supportCase: SupportEmailCase = {
        kind: 'issue',
        id: issueId.toString(),
        reason: issue.reason,
        description: issue.description ?? null,
        photoUrl,
        photoPathWithoutLink,
        reportedAt: issue.createdAt ?? null,
      };
      const delivered = await this.deliver(supportCase, facts, 'order-issues');
      return delivered;
    });
    return sent;
  }

  // ── Refund cases ─────────────────────────────────────────────────────────

  private async sendRefundCasesForOrder(orderId: Types.ObjectId): Promise<void> {
    const cases = await this.refundModel
      .find({ orderId, reason: { $in: MAILED_REFUND_REASONS }, supportEmailSentAt: null })
      .select('_id')
      .lean();
    for (const refundCase of cases) {
      await this.sendRefundCase(refundCase._id);
    }
  }

  /** Claims and sends one refund case's email. True only when it went out on this call. */
  async sendRefundCase(caseId: Types.ObjectId, now: Date = new Date()): Promise<boolean> {
    const sent = await this.process(
      this.refundModel,
      'refund-requests',
      caseId,
      now,
      { reason: { $in: MAILED_REFUND_REASONS } },
      async () => {
        const refundCase = await this.refundModel.findById(caseId).lean();
        if (!refundCase) {
          throw new SupportEmailNotSendable('the refund case no longer exists');
        }
        const facts = await this.loadOrderFacts(refundCase.orderId);
        const supportCase: SupportEmailCase = {
          kind: 'refund',
          id: caseId.toString(),
          reason: refundCase.reason,
          amount: refundCase.amount,
          providerReference: refundCase.providerReference ?? null,
          openedAt: (refundCase as { createdAt?: Date }).createdAt ?? null,
        };
        const delivered = await this.deliver(supportCase, facts, 'refund-requests');
        return delivered;
      },
    );
    return sent;
  }

  // ── Outbox mechanics ─────────────────────────────────────────────────────

  /**
   * Claim, send under a timeout, then record the outcome. Every step that can
   * fail is caught here, so one case never stops the caller's loop.
   */
  private async process(
    model: OutboxModel,
    kind: OutboxKind,
    id: Types.ObjectId,
    now: Date,
    extraClaim: Record<string, unknown>,
    send: () => Promise<boolean>,
  ): Promise<boolean> {
    const label = `Support email ${kind}/${id.toString()}`;
    try {
      if (!(await this.claim(model, id, now, extraClaim))) {
        return false;
      }
    } catch (error) {
      this.logger.error(
        `${label}: could not be claimed, left for the next sweep: ${messageOf(error)}`,
      );
      return false;
    }

    let delivered: boolean;
    try {
      delivered = await this.withTimeout(send(), this.sendTimeoutMs);
    } catch (error) {
      if (error instanceof SupportEmailNotSendable) {
        await this.setAside(model, kind, id, label, error.message);
      } else {
        await this.recordFailure(model, kind, id, label, error);
      }
      return false;
    }
    if (!delivered) {
      await this.recordFailure(model, kind, id, label);
      return false;
    }

    try {
      await (model as Model<OrderIssue>).updateOne(
        { _id: id },
        { $set: { supportEmailSentAt: new Date() } },
      );
    } catch (error) {
      // It went out. A retry after the lease is answered by the provider from
      // its idempotency record instead of mailing support a second time.
      this.logger.error(
        `${label}: sent, but not marked sent (${messageOf(error)}); a retry is deduplicated by its idempotency key`,
      );
    }
    return true;
  }

  /**
   * Not sent, and its next try is due: `supportEmailNextAttemptAt` (the
   * claim's lease or the retry delay) has passed. A case last claimed by the
   * previous version has no next-attempt stamp; its last claim then holds it
   * for the lease. A case with no `supportEmailAttempts` at all was written by
   * a version without the outbox: due only when it is newer than
   * SUPPORT_OUTBOX_LAUNCH.
   *
   * Served by the `{ supportEmailSentAt: 1, createdAt: 1 }` index on both
   * collections (equality on the first key, sort on the second).
   */
  private dueFilter(now: Date): Record<string, unknown> {
    return {
      supportEmailSentAt: null,
      supportEmailNotSendable: null,
      $and: [
        {
          $or: [
            { supportEmailAttempts: { $exists: true } },
            { createdAt: { $gte: SUPPORT_OUTBOX_LAUNCH } },
          ],
        },
        {
          $or: [
            { supportEmailNextAttemptAt: { $lte: now } },
            {
              supportEmailNextAttemptAt: null,
              $or: [
                { supportEmailLastAttemptAt: null },
                {
                  supportEmailLastAttemptAt: {
                    $lte: new Date(now.getTime() - SUPPORT_EMAIL_LEASE_MS),
                  },
                },
              ],
            },
          ],
        },
      ],
    };
  }

  /** Takes this try, or reports that someone else holds it, sent it, or it is not due yet. */
  private async claim(
    model: OutboxModel,
    id: Types.ObjectId,
    now: Date,
    extra: Record<string, unknown>,
  ): Promise<boolean> {
    const claimed = await (model as Model<OrderIssue>)
      .findOneAndUpdate(
        { _id: id, ...this.dueFilter(now), ...extra },
        {
          $inc: { supportEmailAttempts: 1 },
          $set: {
            supportEmailLastAttemptAt: now,
            supportEmailNextAttemptAt: new Date(now.getTime() + SUPPORT_EMAIL_LEASE_MS),
          },
        },
        { projection: { _id: 1 } },
      )
      .lean();
    return claimed !== null;
  }

  /**
   * The try is already counted by the claim: schedule the next one from the
   * claim's time, and alert once when the case looks stuck. Never throws; if
   * the schedule cannot be written, the claim's lease still brings it back.
   */
  private async recordFailure(
    model: OutboxModel,
    kind: OutboxKind,
    id: Types.ObjectId,
    label: string,
    error?: unknown,
  ): Promise<void> {
    const detail = error === undefined ? '' : `: ${messageOf(error)}`;
    let attempts: number;
    try {
      const doc = await (model as Model<OrderIssue>)
        .findById(id)
        .select('supportEmailAttempts supportEmailLastAttemptAt')
        .lean();
      attempts = doc?.supportEmailAttempts ?? 0;
      const claimedAt = doc?.supportEmailLastAttemptAt ?? new Date();
      const nextAt = new Date(claimedAt.getTime() + supportEmailRetryDelayMs(attempts));
      await (model as Model<OrderIssue>).updateOne(
        { _id: id, supportEmailSentAt: null },
        { $set: { supportEmailNextAttemptAt: nextAt } },
      );
      this.logger.warn(
        `${label}: not sent (attempt ${attempts}), next try at ${nextAt.toISOString()}${detail}`,
      );
    } catch (writeError) {
      this.logger.error(
        `${label}: not sent${detail}; the retry could not be scheduled, the lease brings it back: ${messageOf(writeError)}`,
      );
      return;
    }

    if (attempts >= SUPPORT_EMAIL_ALERT_AT_ATTEMPT && (await this.firstAlert(model, id, label))) {
      const message = `Support email not sent after ${attempts} attempts: ${kind}/${id.toString()}. It keeps retrying; check the email provider and SUPPORT_EMAIL.`;
      this.logger.error(`${message}${detail}`);
      // One fingerprint for the whole outbox, so an outage is one Sentry issue.
      this.sentry.captureMessage(
        message,
        'error',
        { supportOutbox: { kind, id: id.toString(), attempts, reason: detail } },
        ['support-email-outbox-stuck'],
      );
    }
  }

  /**
   * True for the one caller that stamps the case's alert. If the stamp cannot
   * be written, alert anyway: a second alert is better than none.
   */
  private async firstAlert(
    model: OutboxModel,
    id: Types.ObjectId,
    label: string,
  ): Promise<boolean> {
    try {
      const stamped = await (model as Model<OrderIssue>).updateOne(
        { _id: id, supportEmailAlertedAt: null },
        { $set: { supportEmailAlertedAt: new Date() } },
      );
      return stamped.modifiedCount === 1;
    } catch (error) {
      this.logger.error(`${label}: alert stamp not written, alerting anyway: ${messageOf(error)}`);
      return true;
    }
  }

  /**
   * The case can never be mailed: its report, refund case or order is gone.
   * Retrying would only repeat the same failure, and the stuck-outbox alert
   * would point at the email provider, which is not the cause. Set aside with
   * the reason and alert once, under its own fingerprint.
   */
  private async setAside(
    model: OutboxModel,
    kind: OutboxKind,
    id: Types.ObjectId,
    label: string,
    reason: string,
  ): Promise<void> {
    try {
      await (model as Model<OrderIssue>).updateOne(
        { _id: id, supportEmailSentAt: null },
        { $set: { supportEmailNotSendable: reason, supportEmailNextAttemptAt: null } },
      );
    } catch (error) {
      this.logger.error(
        `${label}: cannot be mailed (${reason}) and could not be set aside; retried after the lease: ${messageOf(error)}`,
      );
      return;
    }
    const message = `Support email cannot be sent and was set aside: ${kind}/${id.toString()} (${reason}). Support has not been told about this case.`;
    this.logger.error(message);
    this.sentry.captureMessage(
      message,
      'error',
      { supportOutbox: { kind, id: id.toString(), reason } },
      ['support-email-not-sendable'],
    );
  }

  /** Rejects after `ms`; the abandoned work keeps running and its outcome is ignored. */
  private async withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
    });
    try {
      const result = await Promise.race([work, timeout]);
      return result;
    } finally {
      clearTimeout(timer);
    }
  }

  private track(work: Promise<unknown>): void {
    const tracked: Promise<void> = work
      .then(() => undefined)
      .catch((error: unknown) => {
        this.logger.error(`Support email failed: ${messageOf(error)}`);
      })
      .finally(() => this.pending.delete(tracked));
    this.pending.add(tracked);
  }

  // ── Content ──────────────────────────────────────────────────────────────

  private async deliver(
    supportCase: SupportEmailCase,
    facts: EmailFacts,
    kind: OutboxKind,
  ): Promise<boolean> {
    const email = buildSupportEmail({
      supportCase,
      order: facts.order,
      store: facts.store,
      consumer: facts.consumer,
      consumerReplyTo: facts.consumerReplyTo,
    });
    const to = this.configService.get<string>('SUPPORT_EMAIL', 'support@toofreshtowaste.com');
    const sent = await this.emailService.sendEmail({
      to,
      subject: email.subject,
      html: email.html,
      text: email.text,
      idempotencyKey: `support-case-${kind}-${supportCase.id}`,
      ...(facts.consumerReplyTo ? { replyTo: facts.consumerReplyTo } : {}),
    });
    return sent;
  }

  private async loadOrderFacts(orderId: Types.ObjectId): Promise<EmailFacts> {
    const order = (await this.orderModel
      .findById(orderId)
      .select(ORDER_EMAIL_FIELDS)
      .lean()) as OrderForEmail | null;
    if (!order) {
      throw new SupportEmailNotSendable(`order ${orderId.toString()} not found`);
    }
    const [store, consumer] = await Promise.all([
      this.establishmentModel
        .findById(order.establishmentId)
        .select('name address email phoneNumber')
        .lean(),
      this.userModel
        .findById(order.customerId)
        .select('firstName lastName email phoneNumber status')
        .lean(),
    ]);

    const address = store?.address
      ? [store.address.street, store.address.postalCode, store.address.city, store.address.country]
          .filter(part => typeof part === 'string' && part.trim() !== '')
          .join(', ')
      : null;
    const consumerName = consumer
      ? `${consumer.firstName ?? ''} ${consumer.lastName ?? ''}`.trim()
      : '';
    // A reply must reach a person: not a deleted or anonymised account (its
    // address is a placeholder, or the owner asked to be forgotten), and a
    // syntactically valid address.
    const accountClosed = consumer !== null && UNREACHABLE_STATUSES.has(String(consumer.status));
    const consumerEmail =
      consumer !== null &&
      !accountClosed &&
      typeof consumer.email === 'string' &&
      isEmail(consumer.email)
        ? consumer.email
        : null;

    return {
      order: {
        id: order._id.toString(),
        orderNumber: order.orderNumber,
        status: order.status,
        deliveryMode: order.deliveryMode ?? 'pickup',
        paymentProvider: order.paymentProvider ?? null,
        paymentStatus: order.paymentStatus ?? null,
        paymentMethod: order.paymentDetails?.method ?? null,
        subtotal: order.pricing?.subtotal ?? null,
        deliveryFee: order.pricing?.deliveryFee ?? null,
        total: order.pricing?.total ?? null,
        createdAt: order.createdAt ?? null,
        paidAt: order.paidAt ?? null,
        receivedAt:
          order.pickedUpAt ??
          order.deliveredAt ??
          order.pickupDetails?.actualPickupTime ??
          order.completedAt ??
          null,
        expiresAt: order.expiresAt ?? null,
        cancellationReason: order.cancellationReason ?? null,
        items: (order.items ?? []).map(item => ({
          title: item.offerTitle ?? '-',
          quantity: item.quantity ?? 0,
          ...(item.unitPrice !== undefined ? { unitPrice: item.unitPrice } : {}),
          ...(item.totalPrice !== undefined ? { totalPrice: item.totalPrice } : {}),
        })),
      },
      store: {
        name: store?.name ?? '(store not found)',
        email: store?.email ?? null,
        phone: store?.phoneNumber ?? null,
        address,
      },
      consumer: {
        name: consumerName || '(account not found)',
        email: consumerEmail,
        phone: accountClosed ? null : (consumer?.phoneNumber ?? null),
      },
      consumerReplyTo: consumerEmail,
    };
  }
}
