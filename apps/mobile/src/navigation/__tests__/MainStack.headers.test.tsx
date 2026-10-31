/**
 * Offer details and checkout draw their own round back / close button over
 * their hero (DESIGN.md §19-E43, §19-E44), so the navigator's header must stay
 * hidden on both. Each sits in a group whose screenOptions turn the header on,
 * and a group's options lose to the screen's own - so the screen's
 * `headerShown: false` is the only thing keeping a second bar off the top.
 *
 * The navigator is replaced by one that records what each screen asks for;
 * the screens themselves never render.
 */

import { render } from '@testing-library/react-native';
import { readFileSync } from 'fs';
import { join } from 'path';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';

import type { MainStack as MainStackType } from '../MainStack';

type Options = Record<string, unknown>;
type OptionsInput = Options | ((props: { navigation: { goBack: () => void } }) => Options);

const mockScreens: Record<string, Options> = {};

jest.mock('@react-navigation/native-stack', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const resolve = (input: OptionsInput | undefined): Options =>
    typeof input === 'function'
      ? input({ navigation: { goBack: () => undefined } })
      : (input ?? {});
  const GroupContext = mockReact.createContext<Options>({});

  const Group = ({
    screenOptions,
    children,
  }: {
    screenOptions?: OptionsInput;
    children: React.ReactNode;
  }) => mockReact.createElement(GroupContext.Provider, { value: resolve(screenOptions) }, children);

  const Screen = ({ name, options }: { name: string; options?: OptionsInput }) => {
    const group = mockReact.useContext(GroupContext);
    mockScreens[name] = { ...group, ...resolve(options) };
    return null;
  };

  const Navigator = ({ children }: { children: React.ReactNode }) =>
    mockReact.createElement(mockReact.Fragment, null, children);

  return { createNativeStackNavigator: () => ({ Navigator, Group, Screen }) };
});

// The real logger loads Sentry, whose cleanup interval keeps Jest alive.
jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), debug: jest.fn(), info: jest.fn() },
}));

// The consent sheet's host sits beside the navigator; it reads React Query and
// is covered by its own suite.
jest.mock('@/features/notifications/components/FavoriteBackConsentHost', () => ({
  FavoriteBackConsentHost: () => null,
}));

/*
 * Every screen MainStack imports is stubbed, read from the file itself, so a
 * screen added later is stubbed too: they are only ever passed as `component`.
 */
const SCREEN_IMPORT =
  /^import \{ (\w+) \} from '((?:@\/features\/[^']+\/screens|\.)(?:\/[^']+)?)';$/gmu;
const source = readFileSync(join(__dirname, '..', 'MainStack.tsx'), 'utf8');
const stubbed: string[] = [];
for (const [, name, path] of source.matchAll(SCREEN_IMPORT)) {
  if (name === undefined || path === undefined || path === './headerConfig') continue;
  const resolved = path.startsWith('./') ? join(__dirname, '..', path) : path;
  jest.doMock(resolved, () => ({ [name]: () => null }));
  stubbed.push(name);
}

describe('MainStack headers', () => {
  beforeAll(() => {
    const { MainStack } = jest.requireActual<{ MainStack: typeof MainStackType }>('../MainStack');
    render(
      <ThemeProvider>
        <MainStack />
      </ThemeProvider>,
    );
  });

  it('stubs the screens, so none of them loads here', () => {
    expect(stubbed).toEqual(expect.arrayContaining(['OfferDetailsScreen', 'CheckoutScreen']));
  });

  it.each(['OfferDetails', 'Checkout'])('hides the navigator header on %s', name => {
    expect(mockScreens[name]).toBeDefined();
    expect(mockScreens[name]?.['headerShown']).toBe(false);
  });

  it('still shows it on a screen that has no button of its own', () => {
    // Proves the recorder sees a group's header turned on.
    expect(mockScreens['OrderHistory']?.['headerShown']).toBe(true);
  });
});
