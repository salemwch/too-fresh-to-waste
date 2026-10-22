/**
 * What the customer sees about an online (Konnect) payment, decided from the
 * server's answer alone.
 *
 * Konnect only ever reports a payment as `completed` or `pending`: a card that
 * was declined leaves it `pending`, so a slow answer is never a failure. The
 * app therefore never declares one on its own. It shows "not completed" only
 * when the server has closed the order (status `expired`, payment `failed`),
 * and otherwise keeps confirming.
 */

import { OrderStatus, PaymentStatus } from '@foodwaste/shared';

import type { Order } from '../types/order.types';
import type { PaymentReturn } from '@/navigation/types';

export type { PaymentReturn } from '@/navigation/types';

/**
 * - `none`        nothing to say about payment (cash, paid, or not an online order)
 * - `awaiting`    waiting for the customer to pay; the window is open
 * - `confirming`  just back from the payment page: quiet for a few seconds, then reassuring
 * - `checking`    reassuring from the start: the window passed but the order is still open
 * - `notFinished` closed the payment page before paying; time left to finish
 * - `failed`      Konnect's fail page, and the server closed the order
 * - `expired`     the server closed the order unpaid, without a fail page this session
 */
export type PaymentView =
  'none' | 'awaiting' | 'confirming' | 'checking' | 'notFinished' | 'failed' | 'expired';

export interface PaymentViewContext {
  /** The last way back from the payment page on this screen, or null. */
  returnKind: PaymentReturn | null;
  /** True once the first check after that return has answered (or failed). */
  settled: boolean;
  /** True when `paymentExpiresAt` has passed by the server's clock. */
  windowPassed: boolean;
}

/**
 * Delay before each check after the first, which runs at once: quick while an
 * answer is likely, then every 5 s. 30 a minute is the server's limit; the
 * steady state is 12.
 */
export const CHECK_BACKOFF_MS: readonly number[] = Object.freeze([
  1000, 1000, 2000, 2000, 3000, 5000,
]);

/** The delay after check number `attempt` (0 for the first). */
export function nextCheckDelay(attempt: number): number {
  const last = CHECK_BACKOFF_MS.length - 1;
  return CHECK_BACKOFF_MS[Math.min(Math.max(0, attempt), last)] ?? 5000;
}

/** After this long without an answer, the confirming notice turns reassuring. */
export const SLOW_CONFIRMATION_MS = 10 * 1000;

/** How often the reassuring messages change. */
export const MESSAGE_ROTATION_MS = 4 * 1000;

/** The server confirmed the payment: the order left PENDING_PAYMENT, paid. */
export function isPaymentConfirmed(order: Order | undefined): boolean {
  return (
    order !== undefined &&
    order.status !== OrderStatus.PENDING_PAYMENT &&
    order.paymentStatus === PaymentStatus.PAID
  );
}

/**
 * The server closed this order because its online payment never completed
 * (`UnpaidOrderService.close`: status expired, payment failed). An order that
 * was paid and then not collected is expired too, but paid: that one keeps
 * the pickup "order expired" copy.
 */
export function isUnpaidClosedOrder(order: Order | undefined): boolean {
  return (
    order !== undefined &&
    order.status === OrderStatus.EXPIRED &&
    order.paymentStatus === PaymentStatus.FAILED
  );
}

/** `paymentExpiresAt` in ms, or null when absent or unparseable. */
export function paymentDeadlineMs(order: Order | undefined): number | null {
  if (order?.paymentExpiresAt == null) return null;
  const ms = Date.parse(order.paymentExpiresAt);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Whole minutes left to pay, rounded up and at least 1 while open; null when
 * there is no deadline or it has passed.
 */
export function paymentMinutesLeft(deadlineMs: number | null, nowMs: number): number | null {
  if (deadlineMs === null || nowMs >= deadlineMs) return null;
  return Math.max(1, Math.ceil((deadlineMs - nowMs) / 60000));
}

export function getPaymentView(order: Order | undefined, ctx: PaymentViewContext): PaymentView {
  if (order === undefined) return 'none';

  if (isUnpaidClosedOrder(order)) {
    return ctx.returnKind === 'failed' ? 'failed' : 'expired';
  }

  if (order.status !== OrderStatus.PENDING_PAYMENT) return 'none';

  switch (ctx.returnKind) {
    case 'success':
    case 'failed':
      // Back from the payment page: confirming until the server answers,
      // however long that takes. Never "failed" while the order is open.
      return 'confirming';
    case 'closed':
      if (!ctx.settled) return 'confirming';
      // Still open after the first check: they may simply not have paid.
      // Once the time to pay has run out, it is the server's turn to close
      // it, and until then we are still confirming.
      return ctx.windowPassed ? 'checking' : 'notFinished';
    case null:
      return ctx.windowPassed ? 'checking' : 'awaiting';
  }
}
