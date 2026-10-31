/**
 * Every headerless screen is either protected under the status bar or says why
 * it does not need to be (DESIGN.md §19-E48).
 *
 * Under edge-to-edge the status bar is transparent. A screen with a header is
 * covered by AppHeader, which paints the inset; a screen with
 * `headerShown: false` is not, and content that scrolls up runs under the
 * clock and battery icons (seen on the OPPO, offer details and checkout).
 *
 * Each stack is rendered through a navigator that records the options every
 * screen ends up with (navigator, then group, then screen - the order
 * native-stack merges them in), so a screen added later with its header hidden
 * shows up here and fails until it is listed below. Its screens never render.
 */

import { render } from '@testing-library/react-native';
import { readFileSync } from 'fs';
import { join } from 'path';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';

type Options = Record<string, unknown>;
type OptionsInput = Options | ((props: { navigation: { goBack: () => void } }) => Options);

const mockRecorded: Array<{ name: string; options: Options }> = [];

jest.mock('@react-navigation/native-stack', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const resolve = (input: OptionsInput | undefined): Options =>
    typeof input === 'function'
      ? input({ navigation: { goBack: () => undefined } })
      : (input ?? {});
  const Inherited = mockReact.createContext<Options>({});

  const Navigator = ({
    screenOptions,
    children,
  }: {
    screenOptions?: OptionsInput;
    children: React.ReactNode;
  }) => mockReact.createElement(Inherited.Provider, { value: resolve(screenOptions) }, children);

  const Group = ({
    screenOptions,
    children,
  }: {
    screenOptions?: OptionsInput;
    children: React.ReactNode;
  }) => {
    const outer = mockReact.useContext(Inherited);
    return mockReact.createElement(
      Inherited.Provider,
      { value: { ...outer, ...resolve(screenOptions) } },
      children,
    );
  };

  const Screen = ({ name, options }: { name: string; options?: OptionsInput }) => {
    const inherited = mockReact.useContext(Inherited);
    mockRecorded.push({ name, options: { ...inherited, ...resolve(options) } });
    return null;
  };

  return { createNativeStackNavigator: () => ({ Navigator, Group, Screen }) };
});

jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), debug: jest.fn(), info: jest.fn() },
}));
jest.mock('@/features/notifications/components/FavoriteBackConsentHost', () => ({
  FavoriteBackConsentHost: () => null,
}));
jest.mock('@/hooks/redux', () => ({
  useAppSelector: () => undefined,
  useAppDispatch: () => jest.fn(),
}));
jest.mock('@/features/auth/store/authSlice', () => ({ logoutAsync: jest.fn() }));
// A first install: Welcome is registered only then.
jest.mock('@/storage/onboardingStorage', () => ({
  onboardingStorage: { hasSeenWelcome: () => false },
}));

const NAV_DIR = join(__dirname, '..');
const SRC_DIR = join(NAV_DIR, '..');

/** Leaf stacks: every screen in them is a real screen. */
const STACKS = [
  { file: 'MainStack', exportName: 'MainStack' },
  { file: 'AuthStack', exportName: 'AuthStack' },
  { file: 'DriverStack', exportName: 'default' },
  { file: 'HomeStack', exportName: 'HomeStack' },
  { file: 'SearchStack', exportName: 'SearchStack' },
  { file: 'FavoritesStack', exportName: 'FavoritesStack' },
  { file: 'OrdersStack', exportName: 'OrdersStack' },
  { file: 'ProfileStack', exportName: 'ProfileStack' },
] as const;

/*
 * Navigators of navigators: each screen in them is one of the stacks above, or
 * the tab navigator. A real screen registered here directly would escape the
 * recorder, so their screen names are pinned instead.
 */
const HOSTS: Record<string, readonly string[]> = {
  'RootNavigator.tsx': ['AuthStack', 'MainStack', 'DriverStack'],
  'TabNavigator.tsx': ['Home', 'Search', 'Favorites', 'Orders', 'Profile'],
};

/*
 * Every screen and navigator module the stacks import is stubbed, read from
 * the files themselves, so a screen added later is stubbed too.
 */
const IMPORT =
  /^import (?:\{ (\w+) \}|(\w+)) from '((?:@\/features\/[^']+\/screens\/[^']+)|\.\/(?:TabNavigator|ProtectedRoute|components))';$/gmu;
const stubbed = new Set<string>();
for (const { file } of STACKS) {
  const source = readFileSync(join(NAV_DIR, `${file}.tsx`), 'utf8');
  for (const [, named, fallback, path] of source.matchAll(IMPORT)) {
    if (path === undefined || stubbed.has(path)) continue;
    stubbed.add(path);
    const resolved = path.startsWith('./') ? join(NAV_DIR, path) : path;
    const Stub = () => null;
    jest.doMock(resolved, () => ({
      __esModule: true,
      default: Stub,
      ...(named !== undefined ? { [named]: Stub } : {}),
      ...(fallback !== undefined ? { [fallback]: Stub } : {}),
      // './components' and './ProtectedRoute' export more than one name.
      LocationHeader: Stub,
      ProtectedRoute: Stub,
    }));
  }
}

type Coverage =
  | { readonly kind: 'protected'; readonly screenFile: string }
  | { readonly kind: 'exempt'; readonly reason: string };

/** Every screen whose header is hidden, and how its status bar is kept readable. */
const HEADERLESS: Record<string, Coverage> = {
  'MainStack/MainTabs': {
    kind: 'exempt',
    reason: 'The tab navigator: every tab is a stack whose screens show AppHeader.',
  },
  'MainStack/OfferDetails': {
    kind: 'protected',
    screenFile: 'features/offers/screens/OfferDetailsScreen.tsx',
  },
  'MainStack/Checkout': {
    kind: 'protected',
    screenFile: 'features/orders/screens/CheckoutScreen.tsx',
  },
  'AuthStack/Welcome': {
    kind: 'exempt',
    reason: 'A horizontal pager on the brand ground under light icons: nothing scrolls up.',
  },
  'AuthStack/Login': {
    kind: 'exempt',
    reason: 'AuthHeroLayout: the brand hero is fixed under the bar; only the sheet below scrolls.',
  },
  'AuthStack/Register': {
    kind: 'exempt',
    reason: 'AuthHeroLayout: the brand hero is fixed under the bar; only the sheet below scrolls.',
  },
  'AuthStack/ForceChangePassword': {
    kind: 'protected',
    screenFile: 'features/auth/screens/ForceChangePasswordScreen.tsx',
  },
};

const headerless = new Set<string>();
const registered = new Set<string>();

beforeAll(() => {
  for (const { file, exportName } of STACKS) {
    const Stack = jest.requireActual<Record<string, React.ComponentType>>(`../${file}`)[exportName];
    if (Stack === undefined) throw new Error(`${file} has no export ${exportName}`);
    mockRecorded.length = 0;
    render(
      <ThemeProvider>
        <Stack />
      </ThemeProvider>,
    );
    for (const { name, options } of mockRecorded) {
      registered.add(`${file}/${name}`);
      // native-stack shows the header unless told otherwise.
      if (options['headerShown'] === false) headerless.add(`${file}/${name}`);
    }
  }
});

describe('status-bar protection coverage (DESIGN.md §19-E48)', () => {
  it('records the screens of every stack', () => {
    // Proves the recorder ran: a stack that rendered nothing would pass below.
    for (const { file } of STACKS) {
      expect([...registered].some(key => key.startsWith(`${file}/`))).toBe(true);
    }
    expect(registered.has('MainStack/OrderHistory')).toBe(true);
    expect(headerless.has('MainStack/OrderHistory')).toBe(false);
  });

  it('lists exactly the screens that hide their header', () => {
    expect([...headerless].sort()).toEqual(Object.keys(HEADERLESS).sort());
  });

  it.each(
    Object.entries(HEADERLESS).flatMap(([key, coverage]) =>
      coverage.kind === 'protected' ? [[key, coverage.screenFile] as const] : [],
    ),
  )('%s draws the protection (%s)', (_key, screenFile) => {
    // Its own suite renders it and asserts the band; this keeps the two lists tied.
    const source = readFileSync(join(SRC_DIR, screenFile), 'utf8');
    expect(source).toMatch(/<StatusBarProtection\b/u);
  });

  it.each(
    Object.entries(HEADERLESS).flatMap(([key, coverage]) =>
      coverage.kind === 'exempt' ? [[key, coverage.reason] as const] : [],
    ),
  )('%s is exempt with a reason', (_key, reason) => {
    expect(reason.length).toBeGreaterThan(20);
  });

  it.each(Object.entries(HOSTS))('%s hosts only navigators', (file, names) => {
    const source = readFileSync(join(NAV_DIR, file), 'utf8');
    const screens = new Set([...source.matchAll(/<\w+\.Screen\s+name='(\w+)'/gu)].map(m => m[1]));
    expect([...screens].sort()).toEqual([...names].sort());
  });
});
