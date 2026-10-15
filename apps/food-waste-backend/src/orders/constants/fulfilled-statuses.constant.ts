import { OrderStatus } from '@foodwaste/shared';

/**
 * Orders where the food actually reached a person. Nothing else is "rescued".
 *
 * One definition for every public figure built on rescued bags: the impact
 * totals (`public/public.service.ts`) and the Heroes Wall city
 * (`loyalty/services/hero-wall.service.ts`). Two copies would drift, and the
 * homepage and the wall would then disagree about what counts.
 */
export const FULFILLED_STATUSES: readonly OrderStatus[] = Object.freeze([
  OrderStatus.PICKED_UP,
  OrderStatus.DELIVERED,
  OrderStatus.COMPLETED,
]);
