import { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { ORDER_CANCELLATION_CODES, type OrderCancellationCode } from '@foodwaste/shared';

/**
 * The label key of each platform cancellation code, under
 * `dashboard.orderCancellation` (a namespace both the admin and the merchant
 * route groups load, through `dashboard`). `satisfies Record<...>` makes a code
 * added to the shared list fail type-check here until it has a label.
 */
export const ORDER_CANCELLATION_LABEL_KEYS = {
  TRIAL_EXPIRED: 'trialExpired',
  SUBSCRIPTION_EXPIRED: 'subscriptionExpired',
  STORE_SUSPENDED: 'storeSuspended',
} as const satisfies Record<OrderCancellationCode, string>;

/**
 * True for one of the shared codes. An order from an API newer than this build
 * can carry a code the web does not know yet: it gets no label rather than a
 * raw key.
 */
export function isOrderCancellationCode(value: unknown): value is OrderCancellationCode {
  return (
    typeof value === 'string' && (ORDER_CANCELLATION_CODES as readonly string[]).includes(value)
  );
}

/**
 * Returns the translated reason for an order's `cancellationCode`, or null when
 * the order has none (or one this build does not know).
 */
export function useOrderCancellationLabel(): (code: unknown) => string | null {
  const t = useTranslations('dashboard.orderCancellation');
  return useCallback(
    (code: unknown) =>
      isOrderCancellationCode(code) ? t(ORDER_CANCELLATION_LABEL_KEYS[code]) : null,
    [t],
  );
}
