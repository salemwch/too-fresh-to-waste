/**
 * The receipt the checkout screen quotes, before the order exists.
 *
 * Mirrors what the backend stores on the order once it is created
 * (`order.service.ts` item loop + `calculateOrderPricing`):
 *
 *   discountAmount = (originalPrice - discountedPrice) * quantity
 *   subtotal       = discountedPrice * quantity
 *   total          = subtotal + deliveryFee
 *
 * each rounded to 3 decimals (TND is divided into millimes), so the lines shown
 * here are the lines `OrderPricingCard` shows after purchase.
 *
 * The discount lines are omitted rather than shown as zero or negative when
 * the offer carries no real reduction - an original price that is missing, or
 * not above the discounted one. `OrderPricingCard` applies the same rule.
 */

import { calculateDeliveryFee } from '@foodwaste/shared';

const round = (value: number): number => parseFloat(value.toFixed(3));

/** A missing or unparseable amount counts as 0 rather than rendering "NaN". */
const amount = (value: number | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;

export interface CheckoutPricingInput {
  /** Per-unit price before the discount. Missing on malformed offers. */
  originalUnitPrice: number | undefined;
  /** Per-unit price the customer pays. */
  discountedUnitPrice: number | undefined;
  quantity: number;
  /** Already resolved for the selected fulfilment: 0 for pickup. */
  deliveryFee: number;
}

export interface CheckoutPricing {
  /** `originalUnitPrice * quantity`. Only meaningful when `hasDiscount`. */
  originalTotal: number;
  /** Positive amount taken off. 0 when there is no discount. */
  discount: number;
  subtotal: number;
  deliveryFee: number;
  total: number;
  hasDiscount: boolean;
}

export function computeCheckoutPricing(input: CheckoutPricingInput): CheckoutPricing {
  const quantity = Number.isFinite(input.quantity) && input.quantity > 0 ? input.quantity : 0;
  const subtotal = round(amount(input.discountedUnitPrice) * quantity);
  const originalTotal = round(amount(input.originalUnitPrice) * quantity);
  const rawDiscount = round(originalTotal - subtotal);
  const hasDiscount = rawDiscount > 0;
  const deliveryFee = round(amount(input.deliveryFee));

  return {
    originalTotal,
    discount: hasDiscount ? rawDiscount : 0,
    subtotal,
    deliveryFee,
    total: round(subtotal + deliveryFee),
    hasDiscount,
  };
}

/**
 * The delivery fee checkout may quote, or `null` while it cannot know it.
 *
 * The backend prices every delivery from the shop's coordinates and the
 * delivery point (`order.service.ts`, `calculateDeliveryFee`), so a fee is
 * only quoted once that distance exists. Until then the screen says
 * "Calculating…" and the order cannot be confirmed (DESIGN.md §16) - never the
 * cheapest band, never zero, either of which the backend would not charge.
 * Pickup has no fee at all.
 */
export function quoteDeliveryFee(
  deliveryMode: 'pickup' | 'delivery',
  distanceKm: number | null,
): number | null {
  if (deliveryMode === 'pickup') return 0;
  if (distanceKm === null || !Number.isFinite(distanceKm)) return null;
  return calculateDeliveryFee(distanceKm);
}
