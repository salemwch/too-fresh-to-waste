/**
 * The channel that tells this browser's other tabs the session changed.
 *
 * Driven through a real BroadcastChannel (Node's, the same spec the browser
 * implements): a message reaches every other instance on the channel name
 * and never the instance that sent it. "Another tab" is a second instance.
 *
 * What must hold: only our exact message shapes get through (a value from the
 * channel can never be one this app does not define), the sender never hears
 * itself (or tabs would echo forever), and the end of a session announces
 * itself unless it came from another tab.
 */
import { BroadcastChannel as NodeBroadcastChannel } from 'node:worker_threads';

import { useAuthStore } from '../auth';
import {
  announceSession,
  onSessionSignal,
  readSessionSignal,
  resetSessionChannelForTests,
  type SessionSignal,
} from '../session-channel';

const CHANNEL = 'tftw:session';

const flush = () => new Promise(resolve => setTimeout(resolve, 20));

let otherTab: NodeBroadcastChannel;
let heardByOtherTab: unknown[];

beforeEach(() => {
  resetSessionChannelForTests();
  Object.assign(globalThis, { BroadcastChannel: NodeBroadcastChannel });
  otherTab = new NodeBroadcastChannel(CHANNEL);
  heardByOtherTab = [];
  otherTab.onmessage = (event: unknown) => {
    heardByOtherTab.push((event as MessageEvent).data);
  };
});

afterEach(() => {
  otherTab.close();
  resetSessionChannelForTests();
});

describe('readSessionSignal', () => {
  it.each<[unknown, SessionSignal]>([
    [{ type: 'started' }, { type: 'started' }],
    [{ type: 'refreshed' }, { type: 'refreshed' }],
    [
      { type: 'ended', reason: 'expired' },
      { type: 'ended', reason: 'expired' },
    ],
    [
      { type: 'ended', reason: 'suspended' },
      { type: 'ended', reason: 'suspended' },
    ],
    [
      { type: 'ended', reason: 'signed-out' },
      { type: 'ended', reason: 'signed-out' },
    ],
  ])('accepts %j', (data, signal) => {
    expect(readSessionSignal(data)).toEqual(signal);
  });

  it.each([
    null,
    undefined,
    'ended',
    42,
    [],
    {},
    { type: 'ended' },
    { type: 'ended', reason: 'hacked' },
    { type: 'ended', reason: '__proto__' },
    { type: 'ENDED', reason: 'expired' },
    { type: 'login', token: 'eyJ...' },
  ])('ignores %j: nothing outside our list gets through', data => {
    expect(readSessionSignal(data)).toBeNull();
  });

  it('keeps nothing extra a sender added', () => {
    expect(readSessionSignal({ type: 'started', token: 'secret' })).toEqual({ type: 'started' });
  });
});

describe('between tabs', () => {
  it('tells the other tabs, and never hears itself', async () => {
    const heardHere: SessionSignal[] = [];
    const stop = onSessionSignal(signal => heardHere.push(signal));

    announceSession({ type: 'ended', reason: 'signed-out' });
    await flush();

    expect(heardByOtherTab).toEqual([{ type: 'ended', reason: 'signed-out' }]);
    expect(heardHere).toEqual([]);
    stop();
  });

  it('hears another tab, and only our messages', async () => {
    const heardHere: SessionSignal[] = [];
    const stop = onSessionSignal(signal => heardHere.push(signal));

    otherTab.postMessage({ type: 'nonsense' });
    otherTab.postMessage({ type: 'ended', reason: 'suspended' });
    await flush();

    expect(heardHere).toEqual([{ type: 'ended', reason: 'suspended' }]);
    stop();
  });

  it('stops hearing once unsubscribed', async () => {
    const heardHere: SessionSignal[] = [];
    const stop = onSessionSignal(signal => heardHere.push(signal));
    stop();

    otherTab.postMessage({ type: 'started' });
    await flush();

    expect(heardHere).toEqual([]);
  });

  it('a session that ends here is announced; one ended by another tab is not', async () => {
    useAuthStore.getState().endSession('expired');
    await flush();
    expect(heardByOtherTab).toEqual([{ type: 'ended', reason: 'expired' }]);

    useAuthStore.getState().endSession('signed-out', { fromAnotherTab: true });
    await flush();
    expect(heardByOtherTab).toHaveLength(1);
  });
});

it('does nothing, and breaks nothing, where the browser has no BroadcastChannel', () => {
  resetSessionChannelForTests();
  Reflect.deleteProperty(globalThis, 'BroadcastChannel');

  expect(() => announceSession({ type: 'started' })).not.toThrow();
  const stop = onSessionSignal(() => undefined);
  expect(() => stop()).not.toThrow();
});
