'use client';

import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { io, type Socket } from 'socket.io-client';
import { toast } from 'sonner';
import { z } from 'zod';
import {
  OrderStatus,
  SOCKET_CLOSE_CODES,
  WebSocketEvents,
  socketReconnectDelayMs,
} from '@foodwaste/shared';
import { performRefreshOnce } from '@/lib/api-client';
import { useAuthStore } from '@/lib/auth';
import { dashboardKeys } from './use-merchant-dashboard';
import { notificationKeys } from './use-notifications';
import { paymentKeys } from './use-payments';
import { useNotificationStore } from '@/lib/notification-store';
import type { MerchantOrder } from '@/types/dashboard';

// ─── Zod schemas for incoming WebSocket payloads ──────────────────────────────
// Every status the backend can send, from the shared enum. The list used to be
// restated here and lacked driver_assigned / out_for_delivery / delivered, so
// those live updates failed validation and were dropped. The template-literal
// type keeps the parsed value the string union `MerchantOrder['status']` is.
const orderStatusValues = Object.values(OrderStatus) as [`${OrderStatus}`, ...`${OrderStatus}`[]];

export const orderStatusPayloadSchema = z.object({
  event: z.string().optional(),
  data: z.object({
    orderId: z.string().min(1),
    status: z.enum(orderStatusValues),
    previousStatus: z.enum(orderStatusValues).optional(),
    customerId: z.string().optional(),
    merchantId: z.string().optional(),
    establishmentId: z.string().optional(),
    message: z.string().optional(),
  }),
  timestamp: z.string().optional(),
});

// Food price only - a merchant never sees delivery money. The backend
// (`OrdersService.notifyMerchantNewOrder`) sends `pricing.subtotal`, never
// `pricing.total` (food + delivery). `subtotal` is optional on the object
// itself, for deploy skew with a backend that has not shipped the field yet -
// this schema must not require a field the backend deliberately never sends,
// or every `order:new` event fails validation silently - see
// task-15-brief.md correction 3.
const newOrderPricingSchema = z.object({ subtotal: z.number().optional() }).optional();

// Exported for `__tests__/use-merchant-orders-socket-schema.test.ts`, which
// feeds the real (already-stripped) backend payload shape through this exact
// schema - not a re-declared copy - per task-15-brief.md correction 3.
export const newOrderPayloadSchema = z.object({
  event: z.string().optional(),
  data: z
    .object({
      orderId: z.string().min(1),
      orderNumber: z.string(),
      customerName: z.string().optional(),
      pricing: newOrderPricingSchema,
    })
    .optional(),
  // Fallback — direct fields when payload arrives unwrapped
  orderId: z.string().optional(),
  orderNumber: z.string().optional(),
  customerName: z.string().optional(),
  pricing: newOrderPricingSchema,
});

/**
 * In proxy mode (NEXT_PUBLIC_API_URL = /api/v1), cookies are bound to the
 * Vercel domain. Socket.IO must connect to the SAME origin so cookies are
 * sent. Vercel rewrites /socket.io/* to the backend.
 *
 * In direct mode or local dev, connect to the backend directly.
 */
const isProxyMode =
  typeof window !== 'undefined' && (process.env['NEXT_PUBLIC_API_URL'] ?? '').startsWith('/');

const BACKEND_WS_URL = isProxyMode
  ? undefined // same origin — browser connects to Vercel, which proxies /socket.io/* to backend
  : (process.env['NEXT_PUBLIC_WS_URL'] ?? 'http://localhost:3000');

/** The `unauthorized` / `error` event the server sends before it closes a socket. */
export const closeNoticeSchema = z.object({ code: z.string() });

/**
 * Connects to the NestJS WebSocket gateway and listens for order events.
 *
 * - `order:status_updated` → patches TanStack Query cache in place. Ready for
 *   when the backend sends it: `order.gateway.ts` has no caller yet, so today a
 *   status moves on screen by the 60-second poll in `useMerchantOrders`.
 * - `order:new`            → invalidates the orders list, adds an entry to the
 *                            notification store (badge + dropdown), and fires a
 *                            Sonner toast.
 *
 * Auth flow:
 * 1. The handshake carries the access-token cookie (`withCredentials`); the
 *    server authenticates the socket against the account and its session and
 *    registers it for `sendToUser()` on connection.
 * 2. On connect, emit `join_room` for the merchant dashboard.
 * 3. If the server closes the socket, recover (see recoverAfterServerClose).
 *
 * Mount this hook in the merchant layout so the socket persists across page
 * navigations and the header notification bell stays in sync.
 */
export function useMerchantOrdersSocket() {
  const queryClient = useQueryClient();
  const socketRef = useRef<Socket | null>(null);
  const isAuthenticated = useAuthStore(s => s.isAuthenticated);
  // The toast's words, in the page's language. Read through a ref so a
  // language change does not reconnect the socket.
  const t = useTranslations('dashboard.newOrderToast');
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);

  useEffect(() => {
    if (!isAuthenticated) return;

    // In proxy mode, connect to same origin so cookies flow naturally.
    // Vercel rewrites handle /socket.io/* → backend for HTTP polling.
    // Vercel does NOT support WebSocket upgrade, so force polling-only in proxy mode.
    const socket = BACKEND_WS_URL
      ? io(BACKEND_WS_URL, {
          withCredentials: true,
          transports: ['polling', 'websocket'],
          reconnection: true,
          reconnectionAttempts: Infinity,
          reconnectionDelay: 2000,
          reconnectionDelayMax: 30000,
        })
      : io({
          withCredentials: true,
          transports: ['polling'],
          reconnection: true,
          reconnectionAttempts: Infinity,
          reconnectionDelay: 2000,
          reconnectionDelayMax: 30000,
        });

    socketRef.current = socket;

    // Socket.IO retries a dropped transport by itself, but a disconnect the
    // server initiated is final unless the client reconnects. The server
    // closes a socket when its account or session no longer authenticates, or
    // when it never authenticated (for example a handshake caught by a
    // database outage), and says which just before. Without this the order
    // feed stayed dead until the page was reloaded.
    let disposed = false;
    let attempt = 0;
    let closeCode: string | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    const recoverAfterServerClose = async () => {
      try {
        // A current access cookie for the next handshake. A rejected or
        // suspended session ends the session here (endSession), and the effect,
        // keyed on isAuthenticated, then disconnects.
        await performRefreshOnce();
      } catch {
        if (!disposed && useAuthStore.getState().isAuthenticated) {
          scheduleRecovery(false); // network or server error: try again later
        }
        return;
      }
      if (!disposed) {
        socket.connect();
      }
    };

    function scheduleRecovery(immediately: boolean) {
      if (retryTimer !== undefined) {
        clearTimeout(retryTimer);
      }
      const delay = immediately ? 0 : socketReconnectDelayMs(attempt);
      attempt += 1;
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        void recoverAfterServerClose();
      }, delay);
    }

    const rememberCloseCode = (raw: unknown) => {
      const parsed = closeNoticeSchema.safeParse(raw);
      if (parsed.success) {
        closeCode = parsed.data.code;
      }
    };
    socket.on(WebSocketEvents.UNAUTHORIZED, rememberCloseCode);
    socket.on(WebSocketEvents.ERROR, rememberCloseCode);

    socket.on('disconnect', (reason: string) => {
      if (disposed || reason !== 'io server disconnect') {
        return;
      }
      // After SESSION_REVOKED the refresh settles it at once: it signs the
      // user out, or, if the session is in fact fine, reconnects.
      scheduleRecovery(closeCode === SOCKET_CLOSE_CODES.SESSION_REVOKED);
      closeCode = undefined;
    });

    const joinRoom = () => {
      socket.emit(WebSocketEvents.JOIN_ROOM, { room: 'merchant_dashboard' });
    };

    // The backoff restarts only once the server has accepted the session. A
    // connection it refuses also fires 'connect', and resetting there would
    // retry a refused handshake at the shortest delay forever.
    socket.on('authenticated', () => {
      attempt = 0;
    });

    socket.on('connect', joinRoom);

    socket.on(WebSocketEvents.ORDER_STATUS_UPDATED, (raw: unknown) => {
      const parsed = orderStatusPayloadSchema.safeParse(raw);
      if (!parsed.success) {
        if (process.env.NODE_ENV === 'development') {
          console.warn('[WS] Invalid order:status_updated payload:', parsed.error.issues);
        }
        return;
      }
      const { orderId, status } = parsed.data.data;

      // Patch the order in every merchant-orders cache page.
      queryClient.setQueriesData<{ orders: MerchantOrder[]; meta: unknown }>(
        { queryKey: dashboardKeys.all, exact: false },
        old => {
          if (!old?.orders) return old;
          return {
            ...old,
            orders: old.orders.map(o => (o._id === orderId ? { ...o, status } : o)),
          };
        },
      );

      void queryClient.invalidateQueries({
        queryKey: [...dashboardKeys.all, 'order', orderId],
      });

      // A status change moves money: the status that just landed may be the
      // one that creates, settles or reverses a commission decision (see
      // `COMMISSION_COMPLETED_STATUSES` on the backend). Every figure derived
      // from that - the Dashboard's earnings summary/chart and KPI cards, and
      // the Payments stats/rows - must refresh rather than go stale until the
      // merchant happens to refocus the tab. The exact period/establishment
      // in each query key is unknown here, so these invalidate by prefix
      // (TanStack's default partial match), catching every period/scope at
      // once rather than guessing which one is active.
      void queryClient.invalidateQueries({
        queryKey: [...dashboardKeys.all, 'sales-summary'],
      });
      void queryClient.invalidateQueries({
        queryKey: [...dashboardKeys.all, 'sales-chart'],
      });
      void queryClient.invalidateQueries({
        queryKey: [...dashboardKeys.all, 'order-stats'],
      });
      void queryClient.invalidateQueries({
        queryKey: [...dashboardKeys.all, 'business-metrics'],
      });
      void queryClient.invalidateQueries({
        queryKey: [...dashboardKeys.all, 'wins'],
      });
      void queryClient.invalidateQueries({
        queryKey: [...paymentKeys.all, 'stats'],
      });
      void queryClient.invalidateQueries({
        queryKey: [...paymentKeys.all, 'rows'],
      });
    });

    socket.on(WebSocketEvents.ORDER_NEW, (raw: unknown) => {
      const parsed = newOrderPayloadSchema.safeParse(raw);
      if (!parsed.success) {
        if (process.env.NODE_ENV === 'development') {
          console.warn('[WS] Invalid order:new payload:', parsed.error.issues);
        }
        return;
      }
      const data = parsed.data.data ?? parsed.data;
      const orderId = data.orderId ?? '';
      const orderNumber = data.orderNumber ?? '';
      const customerName = data.customerName ?? 'Customer';
      // Food price only - never the customer's total (food + delivery).
      // `null`, not `0`, when the field is absent - a `0` here would render
      // as a fabricated "0.000 TND" price on the notification bell.
      const foodPrice = data.pricing?.subtotal ?? null;

      // 1. Refresh the active orders list in TanStack Query cache.
      void queryClient.invalidateQueries({
        queryKey: dashboardKeys.merchantOrders(),
      });

      // 2. The header bell reads the server's inbox: read its count and list again.
      void queryClient.invalidateQueries({ queryKey: notificationKeys.all });

      // 3. Add to the in-app order store (the sidebar's and the Orders page's new-order marks).
      if (orderId) {
        useNotificationStore.getState().addNewOrder({
          id: orderId,
          orderNumber,
          customerName,
          foodPrice,
          createdAt: new Date().toISOString(),
        });
      }

      // 4. Show a Sonner toast visible from any merchant page.
      const say = tRef.current;
      toast.success(
        orderNumber === '' ? say('titleNoNumber') : say('title', { number: orderNumber }),
        { description: say('description'), duration: 6000 },
      );
    });

    socket.on('connect_error', err => {
      if (process.env.NODE_ENV === 'development') {
        console.warn('[MerchantOrdersSocket] connect_error:', err.message);
      }
    });

    return () => {
      disposed = true;
      if (retryTimer !== undefined) {
        clearTimeout(retryTimer);
      }
      socket.disconnect();
      socketRef.current = null;
    };
  }, [isAuthenticated, queryClient]);
}
