/**
 * The JS side of the app's NotificationChannels module (Android). Every answer
 * it cannot trust - iOS, no module (an older build), a throw, an answer of
 * another shape - comes back as `null` (or `false` for opening the page),
 * which callers read as "cannot tell", never as "off".
 */

import { NotificationAndroidChannel } from '@foodwaste/shared';

type Wrapper = typeof import('../NotificationChannels');

const OFFERS = NotificationAndroidChannel.OFFERS;

/** The wrapper loaded against `module` on `os` (NativeModules is read once, at load). */
function withModule(
  module: Record<string, unknown> | undefined,
  os: 'android' | 'ios' = 'android',
): Wrapper {
  let wrapper: Wrapper | undefined;
  jest.isolateModules(() => {
    jest.doMock('react-native', () => ({
      NativeModules: { NotificationChannels: module },
      Platform: { OS: os },
    }));
    wrapper = jest.requireActual<Wrapper>('../NotificationChannels');
  });
  if (wrapper === undefined) throw new Error('module not loaded');
  return wrapper;
}

const answering = (answer: unknown) => ({ getChannelState: jest.fn(async () => answer) });

afterEach(() => {
  jest.dontMock('react-native');
});

describe('readChannelState', () => {
  it.each([
    [{ state: 'enabled', appEnabled: true }],
    [{ state: 'unsupported', appEnabled: true }],
    [{ state: 'disabled', reason: 'channel', appEnabled: true }],
    [{ state: 'disabled', reason: 'group', appEnabled: true }],
    [{ state: 'unknown', reason: 'missing', appEnabled: true }],
    // The channel's own state, whatever the app-wide switch says.
    [{ state: 'enabled', appEnabled: false }],
    [{ state: 'disabled', reason: 'channel', appEnabled: false }],
  ])('passes on %j as the phone says', async answer => {
    const module = answering(answer);
    const { readChannelState } = withModule(module);

    await expect(readChannelState(OFFERS)).resolves.toEqual(answer);
    expect(module.getChannelState).toHaveBeenCalledWith(OFFERS);
  });

  it('drops a null reason rather than passing it on', async () => {
    const { readChannelState } = withModule(
      answering({ state: 'enabled', reason: null, appEnabled: true }),
    );

    await expect(readChannelState(OFFERS)).resolves.toEqual({ state: 'enabled', appEnabled: true });
  });

  it('reads the map keys it names in CHANNEL_READING_KEYS (the Kotlin test checks the module writes them)', async () => {
    const { CHANNEL_READING_KEYS } = withModule(undefined);
    expect(CHANNEL_READING_KEYS).toEqual({
      state: 'state',
      reason: 'reason',
      appEnabled: 'appEnabled',
    });
  });

  it.each([
    ['there is no module (an older build)', undefined],
    ['the module has no such method', {}],
    ['the call throws', { getChannelState: jest.fn(async () => Promise.reject(new Error('x'))) }],
    ['the answer is null', answering(null)],
    ['the answer is a string', answering('enabled')],
    ['the state is unknown to the app', answering({ state: 'on', appEnabled: true })],
    ['the state is missing', answering({ reason: 'channel', appEnabled: true })],
    [
      'the reason is unknown to the app',
      answering({ state: 'disabled', reason: 'battery', appEnabled: true }),
    ],
    [
      'the reason is the app-wide switch (that is appEnabled, never a channel reason)',
      answering({ state: 'disabled', reason: 'app', appEnabled: false }),
    ],
    ['appEnabled is missing', answering({ state: 'enabled' })],
    ['appEnabled is not a boolean', answering({ state: 'enabled', appEnabled: 'true' })],
  ])('cannot tell when %s', async (_label, module) => {
    const { readChannelState } = withModule(module);

    await expect(readChannelState(OFFERS)).resolves.toBeNull();
  });

  it('cannot tell on iOS, without asking any module', async () => {
    const module = answering({ state: 'enabled', appEnabled: true });
    const { readChannelState } = withModule(module, 'ios');

    await expect(readChannelState(OFFERS)).resolves.toBeNull();
    expect(module.getChannelState).not.toHaveBeenCalled();
  });
});

describe('openChannelSettings', () => {
  it('asks the module for the channel page and says it opened', async () => {
    const openChannelSettings = jest.fn(async () => true);
    const wrapper = withModule({ openChannelSettings });

    await expect(wrapper.openChannelSettings(OFFERS)).resolves.toBe(true);
    expect(openChannelSettings).toHaveBeenCalledWith(OFFERS);
  });

  it.each([
    ['there is no module', undefined, 'android'],
    ['the module has no such method', {}, 'android'],
    ['no page could open', { openChannelSettings: jest.fn(async () => false) }, 'android'],
    ['the answer is not a boolean', { openChannelSettings: jest.fn(async () => 'yes') }, 'android'],
    [
      'the call throws',
      { openChannelSettings: jest.fn(async () => Promise.reject(new Error('x'))) },
      'android',
    ],
    ['on iOS', { openChannelSettings: jest.fn(async () => true) }, 'ios'],
  ] as const)('answers false when %s', async (_label, module, os) => {
    const wrapper = withModule(module, os);

    await expect(wrapper.openChannelSettings(OFFERS)).resolves.toBe(false);
  });
});
