/**
 * The store on a driver's order, as the available and active lists send it:
 * `establishmentId` populated with its name, or a bare id from a route that
 * does not populate it.
 *
 * Not the shared `getEstablishmentName`: that one takes a consumer `Order` and
 * falls back to an untranslated "Restaurant". A driver screen with no name
 * shows no name row instead.
 */

import type { DriverAvailableOrder, DriverStorePay } from '../services/driver.service';

/** The store's name, or null when the order carries only its id or a blank name. */
export function getDriverStoreName(
  order: Pick<DriverAvailableOrder, 'establishmentId'>,
): string | null {
  const store = order.establishmentId;
  if (typeof store !== 'object' || store === null) return null;
  const name = typeof store.name === 'string' ? store.name.trim() : '';
  return name.length > 0 ? name : null;
}

const isAmount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

/**
 * What the driver pays the store at pickup and this order's part that goes to
 * the store's settlement, or null when the API sent none (after pickup, or an
 * older API) or sent something that is not two amounts.
 */
export function getStorePay(order: Pick<DriverAvailableOrder, 'storePay'>): DriverStorePay | null {
  const pay = order.storePay;
  if (typeof pay !== 'object' || pay === null) return null;
  if (!isAmount(pay.payStore) || !isAmount(pay.settlement)) return null;
  return pay;
}
