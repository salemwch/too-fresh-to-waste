/**
 * The store on a driver's order, and what to pay it, as the screens read
 * them. A name that is missing or blank is null (no row), never '' or
 * 'undefined'; the store payment is shown only when both amounts are finite
 * and not negative.
 */

import type { DriverStorePay } from '../../services/driver.service';
import { getDriverStoreName, getStorePay } from '../storeInfo';

describe('getDriverStoreName', () => {
  it.each([
    ['a populated store', { _id: 's-1', name: 'Boulangerie du Lac' }, 'Boulangerie du Lac'],
    ['a name with spaces around it', { _id: 's-1', name: '  Chez Ali  ' }, 'Chez Ali'],
    ['a bare id', 's-1', null],
    ['no name', { _id: 's-1' }, null],
    ['an empty name', { _id: 's-1', name: '' }, null],
    ['a blank name', { _id: 's-1', name: '   ' }, null],
    ['a name that is not text', { _id: 's-1', name: 42 as unknown as string }, null],
    ['null from the API', null as unknown as string, null],
  ])('%s', (_label, establishmentId, expected) => {
    expect(getDriverStoreName({ establishmentId })).toBe(expected);
  });
});

describe('getStorePay', () => {
  const pay = (payStore: unknown, settlement: unknown): DriverStorePay =>
    ({ payStore, settlement, locked: true }) as DriverStorePay;

  it.each([
    ['part to the settlement', pay(9, 1)],
    ['nothing to pay (all to the settlement)', pay(0, 4.5)],
    ['nothing to settle', pay(10, 0)],
  ])('%s: shown as sent', (_label, storePay) => {
    expect(getStorePay({ storePay })).toBe(storePay);
  });

  it.each([
    ['absent', undefined],
    ['null', null as unknown as DriverStorePay],
    ['a NaN amount', pay(Number.NaN, 0)],
    ['an infinite settlement', pay(1, Number.POSITIVE_INFINITY)],
    ['a negative amount', pay(-1, 0)],
    ['a string amount', pay('9', 1)],
    ['a missing settlement', pay(9, undefined)],
  ])('%s: none', (_label, storePay) => {
    expect(getStorePay(storePay === undefined ? {} : { storePay })).toBeNull();
  });
});
