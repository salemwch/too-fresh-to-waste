/**
 * The sign-out's side of browser alerts: `lib/browser-alerts` is loaded on
 * demand, then releases this browser, and the two share one time box, so
 * neither a chunk that never arrives nor a slow release holds
 * `POST /auth/logout`. The release itself is `lib/browser-alerts` (its own
 * suite); here it is a stand-in.
 */
import { RELEASE_TIMEOUT_MS, releaseBrowserAlertsOnSignOut } from '../browser-alerts-sign-out';

type AlertsModule = typeof import('../browser-alerts');

const mockRelease = jest.fn<Promise<void>, []>();
jest.mock('../browser-alerts', () => ({ releaseBrowserAlerts: () => mockRelease() }));

/** The module as the loader hands it over, with this release. */
const moduleWith = (release: () => Promise<void>) =>
  ({ releaseBrowserAlerts: release }) as unknown as AlertsModule;

const never = <T>() => new Promise<T>(() => undefined);

/** Whether the sign-out's wait is over yet. */
function track(promise: Promise<void>) {
  const state = { settled: false };
  void promise.then(() => {
    state.settled = true;
  });
  return state;
}

beforeEach(() => {
  jest.useFakeTimers();
  mockRelease.mockReset();
});

afterEach(() => {
  jest.useRealTimers();
});

it('loads the alerts module on demand and releases this browser', async () => {
  mockRelease.mockResolvedValue(undefined);

  await releaseBrowserAlertsOnSignOut();

  expect(mockRelease).toHaveBeenCalledTimes(1);
});

it('is over as soon as the release is, without waiting out the time box', async () => {
  const wait = track(releaseBrowserAlertsOnSignOut(async () => moduleWith(async () => undefined)));

  await jest.advanceTimersByTimeAsync(0);

  expect(wait.settled).toBe(true);
});

it('gives up after the time box when the module never loads (a chunk that never arrives)', async () => {
  const wait = track(releaseBrowserAlertsOnSignOut(() => never<AlertsModule>()));

  await jest.advanceTimersByTimeAsync(RELEASE_TIMEOUT_MS - 1);
  expect(wait.settled).toBe(false);
  await jest.advanceTimersByTimeAsync(1);
  expect(wait.settled).toBe(true);
});

it('gives up after the time box when the release never settles', async () => {
  const wait = track(releaseBrowserAlertsOnSignOut(async () => moduleWith(() => never<void>())));

  await jest.advanceTimersByTimeAsync(RELEASE_TIMEOUT_MS - 1);
  expect(wait.settled).toBe(false);
  await jest.advanceTimersByTimeAsync(1);
  expect(wait.settled).toBe(true);
});

it('one time box for both: a slow load leaves the release only what is left of it', async () => {
  const slowLoad = () =>
    new Promise<AlertsModule>(resolve => {
      setTimeout(() => resolve(moduleWith(() => never<void>())), RELEASE_TIMEOUT_MS - 1_000);
    });
  const wait = track(releaseBrowserAlertsOnSignOut(slowLoad));

  await jest.advanceTimersByTimeAsync(RELEASE_TIMEOUT_MS);

  expect(wait.settled).toBe(true);
});

it.each([
  ['the module cannot load', () => Promise.reject(new Error('ChunkLoadError'))],
  [
    'the release throws',
    async () => moduleWith(() => Promise.reject(new Error('IndexedDB unavailable'))),
  ],
])('never throws, and does not wait, when %s', async (_label, load) => {
  const done = releaseBrowserAlertsOnSignOut(load as () => Promise<AlertsModule>);
  const wait = track(done);

  await jest.advanceTimersByTimeAsync(0);

  expect(wait.settled).toBe(true);
  await expect(done).resolves.toBeUndefined();
});
