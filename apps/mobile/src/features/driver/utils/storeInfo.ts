/**
 * The store on a driver's order, as the available and active lists send it:
 * `establishmentId` populated with its name, or a bare id from a route that
 * does not populate it.
 *
 * Not the shared `getEstablishmentName`: that one takes a consumer `Order` and
 * falls back to an untranslated "Restaurant". A driver screen with no name
 * shows no name row instead.
 */

import type { DriverAvailableOrder } from '../services/driver.service';

/** The store's name, or null when the order carries only its id or a blank name. */
export function getDriverStoreName(
  order: Pick<DriverAvailableOrder, 'establishmentId'>,
): string | null {
  const store = order.establishmentId;
  if (typeof store !== 'object' || store === null) return null;
  const name = typeof store.name === 'string' ? store.name.trim() : '';
  return name.length > 0 ? name : null;
}

/**
 * What the driver will roughly pay the store at pickup, or null when the API
 * sent none (after pickup, or an older API). Only a finite number is shown.
 */
export function getPayStoreEstimate(
  order: Pick<DriverAvailableOrder, 'payMerchantEstimate'>,
): number | null {
  const estimate = order.payMerchantEstimate;
  return typeof estimate === 'number' && Number.isFinite(estimate) ? estimate : null;
}
