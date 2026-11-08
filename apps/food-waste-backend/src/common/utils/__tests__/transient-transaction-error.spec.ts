import { mongo } from 'mongoose';

import { isTransientTransactionError } from '../mongo.utils';

describe('isTransientTransactionError', () => {
  it('is true for a driver error labelled TransientTransactionError (a write conflict)', () => {
    const error = new mongo.MongoServerError({
      message: 'WriteConflict',
      code: 112,
      errorLabels: ['TransientTransactionError'],
    });
    expect(isTransientTransactionError(error)).toBe(true);
  });

  it('is false for a driver error with another label only', () => {
    const error = new mongo.MongoServerError({
      message: 'commit outcome unknown',
      errorLabels: ['UnknownTransactionCommitResult'],
    });
    expect(isTransientTransactionError(error)).toBe(false);
  });

  it('is false for a duplicate key error, which carries no label', () => {
    const error = new mongo.MongoServerError({ message: 'E11000', code: 11000 });
    expect(isTransientTransactionError(error)).toBe(false);
  });

  it.each([
    ['a plain Error', new Error('boom')],
    ['null', null],
    ['undefined', undefined],
    ['a string', 'TransientTransactionError'],
    ['hasErrorLabel that is not a function', { hasErrorLabel: true }],
    ['hasErrorLabel answering a truthy non-boolean', { hasErrorLabel: () => 'yes' }],
  ])('is false for %s', (_label, value) => {
    expect(isTransientTransactionError(value)).toBe(false);
  });
});
