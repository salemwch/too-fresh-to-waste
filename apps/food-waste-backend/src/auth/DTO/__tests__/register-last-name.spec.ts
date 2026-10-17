/**
 * RegisterDto.lastName - optional for every role (2026-10-17).
 *
 * Mobile sign-up asks for the first name only, to shorten sign-up. The DTO
 * used to require a last name for every non-merchant role, so the app's
 * request would have been rejected. A last name that IS sent is still checked:
 * the change makes it optional, not unvalidated.
 *
 * See .claude/work/signup-first-name-only.md.
 */

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { UserRole } from '@foodwaste/shared';
import { RegisterDto } from '../register.dto';

const base = {
  email: 'salma@example.com',
  password: 'Fresh2026food!',
  firstName: 'Salma',
};

const lastNameErrors = async (payload: object): Promise<string[]> => {
  const errors = await validate(plainToInstance(RegisterDto, payload));
  return errors
    .filter(e => e.property === 'lastName')
    .flatMap(e => Object.keys(e.constraints ?? {}));
};

describe('RegisterDto lastName', () => {
  it.each([
    ['a consumer', UserRole.CONSUMER],
    ['a merchant', UserRole.MERCHANT],
    ['no role (defaults to consumer)', undefined],
  ])('accepts %s with no last name', async (_label, role) => {
    const payload = role === undefined ? base : { ...base, role };
    expect(await lastNameErrors(payload)).toEqual([]);
  });

  it('accepts a consumer with a valid last name', async () => {
    expect(await lastNameErrors({ ...base, role: UserRole.CONSUMER, lastName: 'Ben Ali' })).toEqual(
      [],
    );
  });

  it.each([
    ['too short', 'B', 'minLength'],
    ['too long', 'B'.repeat(51), 'maxLength'],
    ['not a string', 42, 'isString'],
  ])('still rejects a last name that is %s', async (_label, lastName, constraint) => {
    expect(await lastNameErrors({ ...base, role: UserRole.CONSUMER, lastName })).toContain(
      constraint,
    );
  });
});
