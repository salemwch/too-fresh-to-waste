import { goalChoiceErrorKey, isAlreadyGiven } from '../choiceError';

import type { ServiceError } from '@/utils/serviceError';

const error = (fields: Partial<ServiceError>): ServiceError =>
  Object.assign(new Error('failed'), fields);

describe('goal choice errors', () => {
  it.each([
    ['the backend code on a 409', { code: 'DONATION_NOTHING_PENDING', httpStatus: 409 }],
    ['a 409 whose body lost its code (a proxy, an old build of the API)', { httpStatus: 409 }],
    ['the code alone', { code: 'DONATION_NOTHING_PENDING' }],
  ])('already given: %s', (_name, fields) => {
    expect(isAlreadyGiven(error(fields))).toBe(true);
    expect(goalChoiceErrorKey(error(fields))).toBe('donations.choice.errorAlreadyGiven');
  });

  it('no reply at all is a connection problem', () => {
    expect(goalChoiceErrorKey(error({ isNetworkFailure: true }))).toBe(
      'donations.choice.errorNetwork',
    );
  });

  it.each([
    ['a 500', { httpStatus: 500 }],
    ['a 400 (not a goal)', { httpStatus: 400, code: 'VALIDATION_ERROR' }],
    ['a 403 (not a consumer)', { httpStatus: 403 }],
  ])('anything else could not be sent: %s', (_name, fields) => {
    expect(isAlreadyGiven(error(fields))).toBe(false);
    expect(goalChoiceErrorKey(error(fields))).toBe('donations.choice.errorGeneric');
  });

  it('no error is not "already given"', () => {
    expect(isAlreadyGiven(null)).toBe(false);
    expect(isAlreadyGiven(undefined)).toBe(false);
  });
});
