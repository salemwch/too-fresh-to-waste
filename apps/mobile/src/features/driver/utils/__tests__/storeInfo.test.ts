/**
 * The store on a driver's order, and the pay estimate, as the screens read
 * them. A name that is missing or blank is null (no row), never '' or
 * 'undefined'; an estimate is shown only when it is a finite number.
 */

import { getDriverStoreName, getPayStoreEstimate } from '../storeInfo';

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

describe('getPayStoreEstimate', () => {
  it.each([
    ['a figure', 9.72, 9.72],
    ['zero (nothing to pay)', 0, 0],
    ['absent', undefined, null],
    ['NaN', Number.NaN, null],
    ['Infinity', Number.POSITIVE_INFINITY, null],
    ['a string', '9.72' as unknown as number, null],
  ])('%s', (_label, payMerchantEstimate, expected) => {
    const order = payMerchantEstimate === undefined ? {} : { payMerchantEstimate };
    expect(getPayStoreEstimate(order)).toBe(expected);
  });
});
