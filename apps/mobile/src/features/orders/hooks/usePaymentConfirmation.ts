/**
 * usePaymentConfirmation - confirms an online (Konnect) payment with the
 * server, for as long as the order waits for it.
 *
 * Konnect runs inside the app, in a WebView (KonnectPaymentSheet). When the
 * customer comes back from it - its success page, its fail page, or closing
 * it - the screen calls `onReturn`, and this hook asks the server to check
 * the payment with Konnect (POST /orders/:id/payment/check):
 *
 * - at once, then after 1 s, 1 s, 2 s, 2 s, 3 s, and every 5 s after that;
 * - only while the order is PENDING_PAYMENT, the screen is focused and the
 *   app is in the foreground; it stops the moment the status changes;
 * - one request at a time;
 * - every answer goes into the order-detail query cache, so each screen
 *   reading that order updates at once;
 * - a network error or a 429 keeps checking. Only "not your order / no such
 *   order / bad id" stop it: asking again cannot change those.
 *
 * After Konnect's fail page every check carries `outcome: 'failed'`: if Konnect
 * confirms the payment did not complete, the server closes the order and puts
 * the food back on sale. A completed payment is confirmed instead, whatever
 * the page said.
 *
 * With no return yet, a PENDING_PAYMENT order is checked the same way while the
 * screen shows it: a payment completed while the app was closed is found
 * without waiting for Konnect's webhook.
 *
 * This replaces usePaymentPolling, which refetched GET /orders/:id every 3 s
 * and stopped at `paymentExpiresAt` by the phone's clock. Running both would
 * double the requests, and the GET cannot ask Konnect.
 */

import { useIsFocused } from '@react-navigation/native';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { offerDetailQueryKey } from '@/features/offers/hooks/offerQueryRoots';
import { Logger } from '@/utils/logger';

import { ordersService } from '../services/ordersService';
import { OrderStatus } from '../types/order.types';
import { myOrdersQueryKey, orderDetailQueryKey } from '../utils/orderQueryKeys';
import { nextCheckDelay } from '../utils/paymentConfirmation';
import { refreshOfferStock } from '../utils/refreshOfferStock';

import type { PaymentCheckOutcome } from '../services/ordersService';
import type { Order } from '../types/order.types';
import type { PaymentReturn } from '../utils/paymentConfirmation';

/** Answers that asking again cannot change. */
const FINAL_HTTP_STATUSES: ReadonlySet<number> = new Set([400, 403, 404]);

export interface PaymentSession {
  /** How the customer came back from the payment page; null before any return. */
  kind: PaymentReturn | null;
  /** Changes with every return, so a notice can restart its own timers. */
  id: number;
  /** `Date.now()` at the return, for "still confirming after 10 s". */
  startedAt: number;
  /** True once the first check of this session has answered or failed. */
  settled: boolean;
}

export interface UsePaymentConfirmationResult {
  session: PaymentSession;
  /** Call when the customer comes back from the payment page. */
  onReturn: (kind: PaymentReturn) => void;
}

interface UsePaymentConfirmationArgs {
  orderId: string;
  /** The order from the cache; undefined while it loads. */
  order: Order | undefined;
  /** Set when the screen was opened straight from the payment page. */
  initialReturn?: PaymentReturn | undefined;
}

function finalHttpStatus(error: unknown): boolean {
  const status = (error as { httpStatus?: unknown } | null)?.httpStatus;
  return typeof status === 'number' && FINAL_HTTP_STATUSES.has(status);
}

function isAppActive(): boolean {
  const state = AppState.currentState as string | null | undefined;
  return state !== 'background' && state !== 'inactive';
}

export function usePaymentConfirmation({
  orderId,
  order,
  initialReturn,
}: UsePaymentConfirmationArgs): UsePaymentConfirmationResult {
  const queryClient = useQueryClient();
  const isFocused = useIsFocused();
  const [appActive, setAppActive] = useState(isAppActive);

  const [session, setSession] = useState<PaymentSession>(() => ({
    kind: initialReturn ?? null,
    id: 0,
    startedAt: Date.now(),
    settled: false,
  }));

  /** The request in flight, shared by every run of the loop: one at a time. */
  const inFlight = useRef<Promise<unknown> | null>(null);
  /** A final answer (403/404/400) stops checking for this order. */
  const [stopped, setStopped] = useState(false);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', next => {
      setAppActive(next === 'active');
    });
    return () => subscription.remove();
  }, []);

  const onReturn = useCallback((kind: PaymentReturn) => {
    setSession(prev => ({ kind, id: prev.id + 1, startedAt: Date.now(), settled: false }));
    setStopped(false);
  }, []);

  // While the order loads, a return is reason enough to check: the answer can
  // arrive before GET /orders/:id does, and a confirmed payment shows at once.
  const isPending =
    order === undefined ? session.kind !== null : order.status === OrderStatus.PENDING_PAYMENT;
  const shouldCheck = isPending && isFocused && appActive && !stopped;
  const outcome: PaymentCheckOutcome | undefined = session.kind === 'failed' ? 'failed' : undefined;
  const sessionId = session.id;

  /**
   * Writes one answer into the cache. Never moves an order back to
   * PENDING_PAYMENT: a check that started before another source (the GET, a
   * socket event) saw it confirmed must not undo that.
   */
  const writeOrder = useCallback(
    async (next: Order) => {
      const key = orderDetailQueryKey(orderId);
      const current = queryClient.getQueryData<Order>(key);
      if (
        current !== undefined &&
        current.status !== OrderStatus.PENDING_PAYMENT &&
        next.status === OrderStatus.PENDING_PAYMENT
      ) {
        return;
      }
      // A GET still in flight read the order before this check: cancel it so
      // its older answer cannot land on top of this one.
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData<Order>(key, next);

      if (next.status !== OrderStatus.PENDING_PAYMENT && current?.status !== next.status) {
        // The list badge changes, and stock either sold or went back on sale.
        void queryClient.invalidateQueries({ queryKey: myOrdersQueryKey });
        for (const item of next.items ?? []) {
          const offerId = typeof item.offerId === 'string' ? item.offerId : item.offerId._id;
          if (offerId)
            void queryClient.invalidateQueries({ queryKey: offerDetailQueryKey(offerId) });
        }
        // After the details: it leaves their fetches running, not doubled.
        refreshOfferStock(queryClient);
      }
    },
    [orderId, queryClient],
  );

  useEffect(() => {
    if (!shouldCheck) return undefined;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;
    let settledThisSession = false;

    const markSettled = () => {
      if (settledThisSession) return;
      settledThisSession = true;
      setSession(prev =>
        prev.id === sessionId && !prev.settled ? { ...prev, settled: true } : prev,
      );
    };

    const run = async (): Promise<void> => {
      // A request from an earlier run (before a blur, a return, a background)
      // is still out: wait for it rather than send a second one.
      const previous = inFlight.current;
      if (previous !== null) {
        await previous.catch(() => undefined);
        if (cancelled) return;
      }

      let final = false;
      const request = ordersService.checkPayment(orderId, outcome);
      inFlight.current = request;
      try {
        const next = await request;
        await writeOrder(next);
      } catch (error) {
        final = finalHttpStatus(error);
        // Slow, offline, rate-limited: keep checking, say nothing alarming.
        Logger.warn('[usePaymentConfirmation] Payment check failed', {
          orderId,
          final,
          message: error instanceof Error ? error.message : String(error),
        });
      } finally {
        if (inFlight.current === request) inFlight.current = null;
      }

      if (cancelled) return;
      markSettled();
      if (final) {
        setStopped(true);
        return;
      }
      timer = setTimeout(() => {
        void run();
      }, nextCheckDelay(attempt));
      attempt += 1;
    };

    void run();

    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [shouldCheck, sessionId, orderId, outcome, writeOrder]);

  return { session, onReturn };
}
