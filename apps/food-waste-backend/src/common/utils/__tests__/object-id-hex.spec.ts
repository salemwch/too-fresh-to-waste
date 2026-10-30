import { Types } from 'mongoose';

import { isObjectIdHex, objectIdHexOf } from '../mongo.utils';

describe('objectIdHexOf', () => {
  const id = new Types.ObjectId().toHexString();

  it('reads an id in any case as the lowercase hex an ObjectId prints', () => {
    expect(objectIdHexOf(id.toUpperCase())).toBe(id);
    expect(objectIdHexOf(id)).toBe(id);
  });

  it.each([
    ['12 characters (raw bytes to the driver)', 'twelve-bytes'],
    ['23 hex characters', 'a'.repeat(23)],
    ['25 hex characters', 'a'.repeat(25)],
    ['24 characters, one not hex', `${'a'.repeat(23)}g`],
    ['a space around it', ` ${'a'.repeat(24)}`],
    ['nothing', ''],
  ])('refuses %s', (_label, value) => {
    expect(objectIdHexOf(value)).toBeNull();
  });
});

describe('isObjectIdHex', () => {
  const id = new Types.ObjectId().toHexString();

  it('accepts 24 hex characters in either case', () => {
    expect(isObjectIdHex(id)).toBe(true);
    expect(isObjectIdHex(id.toUpperCase())).toBe(true);
  });

  it.each([
    ['12 characters (raw bytes to the driver)', 'twelve-bytes'],
    ['24 characters, one not hex', `${'a'.repeat(23)}g`],
    ['a newline after it', 'a'.repeat(24).concat(String.fromCharCode(10))],
    ['an ObjectId, not its text', new Types.ObjectId()],
    ['a number', 123],
    ['undefined', undefined],
    ['null', null],
  ])('refuses %s', (_label, value) => {
    expect(isObjectIdHex(value)).toBe(false);
  });
});
