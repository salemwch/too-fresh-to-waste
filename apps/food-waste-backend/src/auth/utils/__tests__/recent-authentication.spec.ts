/**
 * The re-authentication rule at its edges, without a server: the HTTP specs
 * (signed-in-devices, mfa-settings) cover each route end to end, and these
 * pin the two cases they cannot reach cheaply - an empty stored password and
 * a sign-in exactly ten minutes old.
 */

import { BadRequestException, ForbiddenException } from '@nestjs/common';
import * as argon2 from 'argon2';

import { USER_PASSWORD_HASH_OPTIONS } from '../password-hash';
import {
  RECENT_SIGN_IN_MS,
  assertRecentAuthentication,
  type SessionSignInTimes,
} from '../recent-authentication';

const USER_ID = 'user-1';
const SESSION_ID = 'session-1';
const NOW = new Date('2026-11-11T10:00:00.000Z');

const signedInAgo = (ms: number): SessionSignInTimes => ({
  sessionAuthTime: jest.fn(async () => {
    await Promise.resolve();
    return new Date(NOW.getTime() - ms);
  }),
});

const codeOf = async (promise: Promise<void>): Promise<unknown> => {
  try {
    await promise;
    return 'passed';
  } catch (error) {
    const body = (error as BadRequestException | ForbiddenException).getResponse() as {
      code?: string;
    };
    return [(error as BadRequestException).getStatus(), body.code];
  }
};

beforeEach(() => {
  jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('assertRecentAuthentication', () => {
  it('a sign-in exactly ten minutes old is no longer recent', async () => {
    const times = signedInAgo(RECENT_SIGN_IN_MS);

    expect(
      await codeOf(assertRecentAuthentication({}, times, USER_ID, SESSION_ID, undefined)),
    ).toEqual([403, 'RECENT_SIGN_IN_REQUIRED']);
  });

  it('one millisecond younger still is', async () => {
    const times = signedInAgo(RECENT_SIGN_IN_MS - 1);

    expect(
      await codeOf(assertRecentAuthentication({}, times, USER_ID, SESSION_ID, undefined)),
    ).toBe('passed');
  });

  it('an empty stored password is no password: the recent sign-in decides, and a sent password is ignored', async () => {
    const times = signedInAgo(60_000);

    expect(
      await codeOf(
        assertRecentAuthentication({ password: '' }, times, USER_ID, SESSION_ID, 'anything'),
      ),
    ).toBe('passed');
    expect(times.sessionAuthTime).toHaveBeenCalledWith(USER_ID, SESSION_ID);
  });

  it('a stored password is checked, and the sign-in time is never read', async () => {
    const hash = await argon2.hash('Right-Pass-1', USER_PASSWORD_HASH_OPTIONS);
    const times = signedInAgo(60_000);

    expect(
      await codeOf(
        assertRecentAuthentication({ password: hash }, times, USER_ID, SESSION_ID, 'Wrong-Pass-1'),
      ),
    ).toEqual([400, 'CURRENT_PASSWORD_INCORRECT']);
    expect(
      await codeOf(
        assertRecentAuthentication({ password: hash }, times, USER_ID, SESSION_ID, 'Right-Pass-1'),
      ),
    ).toBe('passed');
    expect(times.sessionAuthTime).not.toHaveBeenCalled();
  });
});
