/**
 * The JS side of the Android launch screen: one hide, whatever calls it, and
 * nothing at all where the module does not exist (iOS, an older build).
 */

import { NativeModules } from 'react-native';

const load = () => {
  let mod!: typeof import('../LaunchScreen');
  jest.isolateModules(() => {
    mod = jest.requireActual<typeof import('../LaunchScreen')>('../LaunchScreen');
  });
  return mod;
};

afterEach(() => {
  delete (NativeModules as Record<string, unknown>)['LaunchScreen'];
});

describe('hideLaunchScreen', () => {
  it('tells the native module once, however often it is called', () => {
    const hide = jest.fn();
    (NativeModules as Record<string, unknown>)['LaunchScreen'] = { hide };
    const { hideLaunchScreen } = load();

    hideLaunchScreen();
    hideLaunchScreen();

    expect(hide).toHaveBeenCalledTimes(1);
  });

  it('does nothing without the module (iOS, a build before it)', () => {
    const { hideLaunchScreen } = load();
    expect(() => hideLaunchScreen()).not.toThrow();
  });
});
