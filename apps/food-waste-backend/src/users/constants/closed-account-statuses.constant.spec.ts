import { UserStatus } from '@foodwaste/shared';

import { CLOSED_ACCOUNT_STATUSES, isClosedAccountStatus } from './closed-account-statuses.constant';

/**
 * Every status named on one side, so a status added later fails here until
 * someone decides whether it closes the account.
 */
describe('CLOSED_ACCOUNT_STATUSES', () => {
  const CLOSED = [UserStatus.DELETED, UserStatus.ANONYMIZED];
  const OPEN = [UserStatus.ACTIVE, UserStatus.PENDING, UserStatus.SUSPENDED, UserStatus.BLOCKED];

  it('names every account status once, closed or not', () => {
    expect([...CLOSED, ...OPEN].sort()).toEqual(Object.values(UserStatus).sort());
  });

  it('is exactly the closed statuses', () => {
    expect([...CLOSED_ACCOUNT_STATUSES].sort()).toEqual([...CLOSED].sort());
  });

  it.each(CLOSED)('%s is closed', status => {
    expect(isClosedAccountStatus(status)).toBe(true);
  });

  it.each(OPEN)('%s is not closed: someone is still behind the account', status => {
    expect(isClosedAccountStatus(status)).toBe(false);
  });

  it.each([undefined, null, '', 'unknown'])(
    'a missing or unknown status (%p) is not closed',
    status => {
      expect(isClosedAccountStatus(status)).toBe(false);
    },
  );

  it('cannot be changed at run time', () => {
    expect(Object.isFrozen(CLOSED_ACCOUNT_STATUSES)).toBe(true);
  });
});
