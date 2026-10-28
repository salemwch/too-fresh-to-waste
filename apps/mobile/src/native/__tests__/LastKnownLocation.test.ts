/**
 * The JS side of the app's own Android module. Every answer it cannot trust -
 * no module (iOS, an older build), a throw, an answer of another shape - comes
 * back as `null`, which callers read as "cannot tell", never as "off" or
 * "granted".
 */

type Wrapper = typeof import('../LastKnownLocation');

/** The wrapper loaded against `module` (it reads NativeModules once, at load). */
function withModule(module: Record<string, unknown> | undefined): Wrapper {
  let wrapper: Wrapper | undefined;
  jest.isolateModules(() => {
    // The wrapper reads only NativeModules from react-native.
    jest.doMock('react-native', () => ({ NativeModules: { LastKnownLocation: module } }));
    wrapper = jest.requireActual<Wrapper>('../LastKnownLocation');
  });
  if (wrapper === undefined) throw new Error('module not loaded');
  return wrapper;
}

afterEach(() => {
  jest.dontMock('react-native');
});

describe('isLocationEnabled', () => {
  it.each([true, false])('answers %s as the phone says', async enabled => {
    const { isLocationEnabled } = withModule({ isLocationEnabled: jest.fn(async () => enabled) });

    await expect(isLocationEnabled()).resolves.toBe(enabled);
  });

  it.each([
    ['there is no module (iOS)', undefined],
    ['the module has no such method (an older build)', {}],
    ['the call throws', { isLocationEnabled: jest.fn(async () => Promise.reject(new Error('x'))) }],
    ['the answer is not a boolean', { isLocationEnabled: jest.fn(async () => 'off') }],
  ])('cannot tell when %s', async (_label, module) => {
    const { isLocationEnabled } = withModule(module);

    await expect(isLocationEnabled()).resolves.toBeNull();
  });
});

describe('requestPreciseLocation', () => {
  it('passes on both answers', async () => {
    const answer = { fine: 'blocked', coarse: 'granted' };
    const { requestPreciseLocation } = withModule({
      requestPreciseLocation: jest.fn(async () => answer),
    });

    await expect(requestPreciseLocation()).resolves.toEqual(answer);
  });

  it.each([
    ['there is no module (iOS)', undefined],
    ['the module has no such method (an older build)', {}],
    ['there is no activity to ask from', { requestPreciseLocation: jest.fn(async () => null) }],
    [
      'the call throws',
      { requestPreciseLocation: jest.fn(async () => Promise.reject(new Error('x'))) },
    ],
    ['the answer is not an object', { requestPreciseLocation: jest.fn(async () => 'granted') }],
    [
      'an answer is missing',
      { requestPreciseLocation: jest.fn(async () => ({ fine: 'granted' })) },
    ],
    [
      'an answer is spelled another way',
      { requestPreciseLocation: jest.fn(async () => ({ fine: 'GRANTED', coarse: 'granted' })) },
    ],
  ])('cannot ask when %s', async (_label, module) => {
    const { requestPreciseLocation } = withModule(module);

    await expect(requestPreciseLocation()).resolves.toBeNull();
  });
});
