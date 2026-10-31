/**
 * The order a sign-out path runs its steps in, for the suites that prove each
 * path clears the session first and leaves the phone's unlink to the
 * background. NotificationService is replaced by a fake whose `signOutDevice`
 * records the access token the path handed it (`capturedAccessTokens`) and
 * writes `device-unlink` into `signOutSteps` when its work starts (once the
 * path released it), then answers as `givenUnlink` says (or hangs until
 * `finishHungUnlink`). The suite's own mocks write the other steps (`clear`
 * for SecureStorage.clearAll, ...). The real `beginDeviceSignOut` runs between
 * them.
 *
 *     jest.mock('@/services/NotificationService', () =>
 *       jest.requireActual('@/test-utils/signOutOrder').notificationServiceModule);
 */

/** Steps in the order they ran. */
export const signOutSteps: string[] = [];

/** The access token each sign-out was handed when it began, in order. */
export const capturedAccessTokens: (string | null)[] = [];

type UnlinkBehaviour = 'ok' | 'hang' | 'fail';
let behaviour: UnlinkBehaviour = 'ok';
let finishHung: () => void = () => undefined;

/** How the next unlinks answer; also empties `signOutSteps` and `capturedAccessTokens`. */
export function givenUnlink(next: UnlinkBehaviour): void {
  behaviour = next;
  signOutSteps.length = 0;
  capturedAccessTokens.length = 0;
  finishHung = () => undefined;
}

/** A hung unlink finishes now (writes `device-unlink-done`). */
export function finishHungUnlink(): void {
  finishHung();
}

function unlinkWork(): Promise<void> {
  signOutSteps.push('device-unlink');
  if (behaviour === 'hang') {
    return new Promise<void>(resolve => {
      finishHung = () => {
        signOutSteps.push('device-unlink-done');
        resolve();
      };
    });
  }
  if (behaviour === 'fail') return Promise.reject(new Error('unlink failed'));
  return Promise.resolve();
}

/**
 * The module as a suite mocks it.
 * @public read through `jest.requireActual`, which knip cannot follow.
 */
export const notificationServiceModule = {
  notificationService: {
    signOutDevice: jest.fn((accessToken: string | null, ready: Promise<void>): Promise<void> => {
      capturedAccessTokens.push(accessToken);
      return ready.then(unlinkWork);
    }),
  },
};
