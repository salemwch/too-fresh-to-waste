/**
 * useCreateOrder Hook
 * Smart order creation with automatic phone verification retry logic
 *
 * ✅ BEST PRACTICE: Implements "Intercept & Retry" pattern
 * - Catches PHONE_VERIFICATION_REQUIRED errors
 * - Triggers phone verification modal
 * - Automatically retries order creation after verification
 */

import { useState, useCallback, useRef } from 'react';

import i18n from '@/i18n';
import { Logger } from '@/utils/logger';

import { ordersService } from '../services/ordersService';
import { isPhoneVerificationRequired } from '../types/order.types';
import { createIdempotencyKey, orderAttemptSignature } from '../utils/orderIdempotency';

import type { CreateOrderDto, Order } from '../types/order.types';
import type { ServiceError } from '@/utils/serviceError';

/**
 * What the checkout says when an order is refused.
 *
 * The API answers in the request's language from its error catalog
 * (food-waste-backend common/errors/catalog), so a refusal that carries its
 * error code is shown as sent. So is a request the server never answered:
 * ordersService gives it the translated copy for its category. Anything else
 * (a reply without a code, an error thrown in the app) may be technical text
 * and gets the generic copy.
 *
 * This replaced a table of English phrases, which only ever matched English
 * replies and answered every language in English.
 */
function orderFailureMessage(error: unknown): string {
  if (error instanceof Error && error.message !== '') {
    // ordersService rejects with these fields (utils/serviceError.ts); each is
    // optional and checked before use.
    const { code, isNetworkFailure } = error as ServiceError;
    if ((typeof code === 'string' && code !== '') || isNetworkFailure === true) {
      return error.message;
    }
  }
  return i18n.t('errors.generic');
}

/**
 * Hook state
 */
interface UseCreateOrderState {
  isLoading: boolean;
  error: string | null;
  order: (Order & { payUrl?: string }) | null;
}

/**
 * Phone verification modal state
 */
interface PhoneVerificationModalState {
  isVisible: boolean;
  requiresPhoneSetup: boolean;
  requiresPhoneVerification: boolean;
  /** An order was refused for the number: saving it places that order. */
  orderWaiting: boolean;
}

/**
 * Hook options
 */
interface UseCreateOrderOptions {
  onSuccess?: (order: Order & { payUrl?: string }) => void | Promise<void>;
  onError?: (error: Error) => void | Promise<void>;
}

/**
 * Hook return type
 */
interface UseCreateOrderReturn extends UseCreateOrderState {
  createOrder: (orderData: CreateOrderDto) => Promise<(Order & { payUrl?: string }) | null>;
  resetError: () => void;
  phoneVerificationModal: PhoneVerificationModalState;
  openPhoneSetupModal: () => void;
  closePhoneVerificationModal: () => void;
  retryOrderCreation: () => Promise<(Order & { payUrl?: string }) | null>;
}

/**
 * ✅ BEST PRACTICE: Smart order creation hook with automatic retry
 *
 * @param options - Hook options with callbacks
 * @param options.onSuccess - Called after successful order creation
 * @param options.onError - Called when order creation fails
 *
 * @example
 * ```tsx
 * const {
 *   createOrder,
 *   isLoading,
 *   error,
 *   phoneVerificationModal,
 *   closePhoneVerificationModal,
 *   retryOrderCreation
 * } = useCreateOrder({
 *   onSuccess: (order) => {
 *     // Show success modal
 *     // Invalidate queries
 *   },
 *   onError: (error) => {
 *     // Show error alert
 *   }
 * });
 *
 * const handleReserve = async () => {
 *   const order = await createOrder(orderData);
 *   if (order) {
 *     navigation.navigate('OrderDetails', { orderId: order._id });
 *   }
 * };
 * ```
 */
export const useCreateOrder = (options?: UseCreateOrderOptions): UseCreateOrderReturn => {
  const [state, setState] = useState<UseCreateOrderState>({
    isLoading: false,
    error: null,
    order: null,
  });

  const [phoneVerificationModal, setPhoneVerificationModal] = useState<PhoneVerificationModalState>(
    {
      isVisible: false,
      requiresPhoneSetup: false,
      requiresPhoneVerification: false,
      orderWaiting: false,
    },
  );

  // ✅ BEST PRACTICE: Store order data for retry using useRef (doesn't trigger re-renders)
  const pendingOrderDataRef = useRef<CreateOrderDto | null>(null);

  /**
   * Reset error state
   */
  const resetError = useCallback(() => {
    setState(prev => ({ ...prev, error: null }));
  }, []);

  /**
   * Open phone setup modal proactively (e.g. at checkout entry when phone is missing)
   */
  const openPhoneSetupModal = useCallback(() => {
    setPhoneVerificationModal({
      isVisible: true,
      requiresPhoneSetup: true,
      requiresPhoneVerification: false,
      orderWaiting: false,
    });
  }, []);

  /**
   * Close phone verification modal
   */
  const closePhoneVerificationModal = useCallback(() => {
    setPhoneVerificationModal({
      isVisible: false,
      requiresPhoneSetup: false,
      requiresPhoneVerification: false,
      orderWaiting: false,
    });
  }, []);

  /**
   * The Idempotency-Key of the checkout attempt in progress. Kept across
   * retries of the same order (a timeout, a lost response, a failed online
   * payment), so the API returns the order the first try created instead of a
   * second one. Replaced when the order itself changes (orderAttemptSignature).
   */
  const attemptRef = useRef<{ key: string; signature: string } | null>(null);

  /** The request in flight, so a second trigger joins it instead of sending another. */
  const inFlightRef = useRef<Promise<(Order & { payUrl?: string }) | null> | null>(null);

  const idempotencyKeyFor = useCallback((orderData: CreateOrderDto): string => {
    const signature = orderAttemptSignature(orderData);
    if (attemptRef.current?.signature !== signature) {
      attemptRef.current = { key: createIdempotencyKey(), signature };
    }
    return attemptRef.current.key;
  }, []);

  /**
   * Core order creation logic (shared by initial call and retry)
   */
  const executeOrderCreation = useCallback(
    async (orderData: CreateOrderDto): Promise<(Order & { payUrl?: string }) | null> => {
      setState(prev => ({ ...prev, isLoading: true, error: null }));

      try {
        const order = await ordersService.createOrder(
          orderData,
          undefined,
          idempotencyKeyFor(orderData),
        );

        // Clear pending order data on success
        pendingOrderDataRef.current = null;

        // An order that is complete starts the next checkout on a new key. An
        // online order is not complete until it is paid: keeping its key means
        // a tap after a failed or dismissed payment reopens payment for this
        // order rather than placing a second one.
        if (!order.payUrl) {
          attemptRef.current = null;
        }

        // onSuccess runs while isLoading is still true so the skeleton
        // stays visible until the success modal is mounted.  Both state
        // updates flush in the same React batch — no flash of the
        // underlying checkout screen.
        if (options?.onSuccess) {
          await options.onSuccess(order);
        }

        setState({
          isLoading: false,
          error: null,
          order,
        });

        return order;
      } catch (error) {
        // ✅ CRITICAL: Check if error is phone verification required
        if (isPhoneVerificationRequired(error)) {
          const phoneError = error;

          // ✅ Store order data for retry after verification
          pendingOrderDataRef.current = orderData;

          // ✅ Open phone verification modal with appropriate state
          setPhoneVerificationModal({
            isVisible: true,
            requiresPhoneSetup: phoneError.requiresPhoneSetup,
            requiresPhoneVerification: phoneError.requiresPhoneVerification,
            orderWaiting: true,
          });

          setState({
            isLoading: false,
            error: null, // ✅ Don't set error - we're handling it with modal
            order: null,
          });

          return null; // Return null to indicate verification needed
        }

        // The API saw this key used for a different order. Should not happen
        // (the key changes with the order), but if it does, the next tap must
        // start a fresh attempt rather than hit the same refusal again.
        if ((error as { code?: unknown } | null)?.code === 'IDEMPOTENCY_KEY_REUSED') {
          attemptRef.current = null;
        }

        const errorMessage = orderFailureMessage(error);

        setState({
          isLoading: false,
          error: errorMessage,
          order: null,
        });

        // ✅ Call onError callback if provided
        if (options?.onError && error instanceof Error) {
          await options.onError(error);
        }

        throw error;
      }
    },
    [options, idempotencyKeyFor],
  );

  /**
   * Create order (initial call)
   * ✅ BEST PRACTICE: Optimistic call that handles phone verification gracefully
   */
  const createOrder = useCallback(
    async (orderData: CreateOrderDto): Promise<(Order & { payUrl?: string }) | null> => {
      // The confirm button has a press guard, but saving the number for an
      // order refused without one places it again, without that guard. Joining
      // the request in flight keeps that to one request whatever triggers it.
      if (inFlightRef.current) {
        return inFlightRef.current;
      }
      const pending = executeOrderCreation(orderData).finally(() => {
        inFlightRef.current = null;
      });
      inFlightRef.current = pending;
      return pending;
    },
    [executeOrderCreation],
  );

  /**
   * Retry order creation after phone verification
   * ✅ CRITICAL: Called automatically by PhoneVerificationModal after successful verification
   */
  const retryOrderCreation = useCallback(async (): Promise<
    (Order & { payUrl?: string }) | null
  > => {
    if (!pendingOrderDataRef.current) {
      Logger.warn('[useCreateOrder] No pending order data to retry');
      return null;
    }

    const orderData = pendingOrderDataRef.current;

    // ✅ Close modal before retry
    closePhoneVerificationModal();

    // ✅ Retry with stored order data
    return executeOrderCreation(orderData);
  }, [executeOrderCreation, closePhoneVerificationModal]);

  return {
    ...state,
    createOrder,
    resetError,
    phoneVerificationModal,
    openPhoneSetupModal,
    closePhoneVerificationModal,
    retryOrderCreation,
  };
};
