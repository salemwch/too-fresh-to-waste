/**
 * The order a sign-out path runs its steps in, for the suites that prove each
 * path unlinks the phone before it clears the credentials. NotificationService
 * is replaced by a fake whose `unregisterDevice` writes `device-unlink` into
 * `signOutSteps` (or hangs, or fails); the suite's own mocks write the other
 * steps (`clear` for SecureStorage.clearAll, ...). The real
 * `unlinkDeviceForSignOut` runs between them, with its budget.
 *
 *     jest.mock('@/services/NotificationService', () =>
 *       jest.requireActual('@/test-utils/signOutOrder').notificationServiceModule);
 */

/** Steps in the order they ran. */
export const signOutSteps: string[] = [];

type UnlinkBehaviour = 'ok' | 'hang' | 'fail';
let behaviour: UnlinkBehaviour = 'ok';

/** How the next unlinks answer; also empties `signOutSteps`. */
export function givenUnlink(next: UnlinkBehaviour): void {
  behaviour = next;
  signOutSteps.length = 0;
}

/**
 * The module as a suite mocks it.
 * @public read through `jest.requireActual`, which knip cannot follow.
 */
export const notificationServiceModule = {
  notificationService: {
    unregisterDevice: jest.fn((): Promise<void> => {
      signOutSteps.push('device-unlink');
      if (behaviour === 'hang') return new Promise<void>(() => undefined);
      if (behaviour === 'fail') return Promise.reject(new Error('unlink failed'));
      return Promise.resolve();
    }),
  },
};
