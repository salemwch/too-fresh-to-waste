/**
 * The active pill must mark the focused tab - in Arabic as well as English -
 * and every icon-only tab must still be named for a screen reader (DESIGN.md
 * §19-E38).
 *
 * WHY THE PILL IS ASSERTED STRUCTURALLY
 * -------------------------------------
 * An earlier version of the previous bar positioned its active disc from an
 * index that `visualTabIndex` mirrored by hand (fixed in 8c6658f4). Under RTL the platform mirrors some
 * coordinate systems and not others, and which ones depended on how the app had
 * been restarted:
 *
 *     restarted from inside the app     JS isRTL false, native layout RTL
 *     restarted cold from the launcher  JS isRTL true,  native layout RTL
 *
 * so the disc landed on the wrong tab in Arabic. Asserting "the pill is at tab
 * N" or a pixel offset would re-encode the component's arithmetic and pass
 * whichever way the mirroring went - which is how that bug survived. This
 * asserts the structural invariant instead: the pill is rendered INSIDE the
 * focused tab. A child cannot be laid out anywhere but inside its parent.
 *
 * The slide is the one place a number is involved, so it gets its own suite:
 * the starting offset must come from the tabs' laid-out positions, which is
 * what keeps it right in both directions without reading `isRTL`.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import React from 'react';
import { Animated, I18nManager, Keyboard, Platform, StyleSheet, Text } from 'react-native';

import { Icon } from '@/design-system/components/atoms';
import { ThemeProvider } from '@/design-system/providers';
import { colorTokens } from '@/design-system/tokens/colors';
import { useReducedMotion } from '@/hooks/useReducedMotion';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<Record<string, unknown>>('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 0, left: 0, right: 0 }),
}));

jest.mock('@/features/voting/components/VotingLiveDot', () => ({
  VotingLiveDot: () => {
    const { View } = jest.requireActual<typeof import('react-native')>('react-native');
    return <View testID='voting-live-dot' />;
  },
}));

/** Whether a vote is open: the dot above is a stub, the tab name reads this. */
let mockVotingLive = false;
jest.mock('@/features/voting/hooks/useIsVotingLive', () => ({
  useIsVotingLive: () => mockVotingLive,
}));

// The waiting-gifts number runs on the real hooks over the faked HTTP routes.
jest.mock('@/services/apiClient', () => ({
  ...jest.requireActual<Record<string, unknown>>('@/services/apiClient'),
  apiClient: jest.requireActual<{ fakeApiClient: unknown }>('@/test-utils/fakeDonationsApi')
    .fakeApiClient,
}));
jest.mock('@/hooks/redux', () => ({
  useAppDispatch: () => jest.fn(),
  useAppSelector: (fn: (s: unknown) => unknown) => fn({ auth: { user: { role: 'consumer' } } }),
}));

jest.mock('@/hooks/useReducedMotion', () => ({ useReducedMotion: jest.fn(() => false) }));
const mockReducedMotion = useReducedMotion as jest.MockedFunction<typeof useReducedMotion>;

import en from '@/i18n/locales/en.json';
import { resetDonationsServer } from '@/test-utils/fakeDonationsApi';

import { getFloatingTabBarLayout } from '../../utils/floatingTabBarLayout';
import { FloatingTabBar } from '../FloatingTabBar';

import type { BottomTabBarProps } from '@react-navigation/bottom-tabs';

const ROUTES = ['Home', 'Search', 'Favorites', 'Orders', 'Profile'] as const;
const PILL = 'floating-tab-bar-active-pill';
const BAND = 'floating-tab-bar-navigation-band';

const makeProps = (focusedIndex: number): BottomTabBarProps =>
  ({
    state: {
      index: focusedIndex,
      routes: ROUTES.map((name, i) => ({ key: `${name}-${i}`, name })),
    },
    descriptors: Object.fromEntries(
      ROUTES.map((name, i) => [`${name}-${i}`, { options: { title: `${name} label` } }]),
    ),
    navigation: { emit: jest.fn(() => ({ defaultPrevented: false })), navigate: jest.fn() },
    insets: { top: 44, bottom: 0, left: 0, right: 0 },
  }) as unknown as BottomTabBarProps;

let queryClient = new QueryClient();

const tree = (focusedIndex: number): React.ReactElement => (
  <QueryClientProvider client={queryClient}>
    <ThemeProvider defaultTheme='light'>
      <FloatingTabBar {...makeProps(focusedIndex)} />
    </ThemeProvider>
  </QueryClientProvider>
);

const renderBar = (focusedIndex: number): ReturnType<typeof render> => render(tree(focusedIndex));

/** `isRTL` is read synchronously; the app flips it via forceRTL and a restart. */
const withDirection = (isRTL: boolean, run: () => void): void => {
  const real = I18nManager.isRTL;
  Object.defineProperty(I18nManager, 'isRTL', { value: isRTL, configurable: true });
  try {
    run();
  } finally {
    Object.defineProperty(I18nManager, 'isRTL', { value: real, configurable: true });
  }
};

beforeEach(() => {
  mockVotingLive = false;
  mockReducedMotion.mockReturnValue(false);
  resetDonationsServer();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  queryClient.clear();
});

describe.each([
  ['LTR', false],
  ['RTL', true],
])('FloatingTabBar in %s', (_label, isRTL) => {
  it.each(ROUTES.map((name, index) => [name, index]))(
    'renders the active pill inside %s when it is focused',
    (routeName, index) => {
      withDirection(isRTL, () => {
        const { getByTestId } = renderBar(index as number);

        expect(within(getByTestId(`tab-${routeName as string}`)).getByTestId(PILL)).toBeTruthy();
      });
    },
  );

  it.each(ROUTES.map((name, index) => [name, index]))(
    'renders no pill inside any tab other than %s',
    (routeName, index) => {
      withDirection(isRTL, () => {
        const { getByTestId } = renderBar(index as number);

        const others = ROUTES.filter(name => name !== routeName);
        for (const name of others) {
          expect(within(getByTestId(`tab-${name}`)).queryByTestId(PILL)).toBeNull();
        }
      });
    },
  );

  it('renders exactly one pill, never a second stale one', () => {
    withDirection(isRTL, () => {
      expect(renderBar(2).getAllByTestId(PILL)).toHaveLength(1);
    });
  });

  it('renders all five tabs, so none can go missing', () => {
    withDirection(isRTL, () => {
      const { getByTestId } = renderBar(0);

      for (const name of ROUTES) expect(getByTestId(`tab-${name}`)).toBeTruthy();
    });
  });

  it('marks the focused tab as selected for a screen reader, and only it', () => {
    withDirection(isRTL, () => {
      const { getByTestId } = renderBar(3);

      for (const name of ROUTES) {
        const selected = (
          getByTestId(`tab-${name}`).props['accessibilityState'] as { selected?: boolean }
        ).selected;
        expect(selected).toBe(name === 'Orders');
      }
    });
  });
});

describe('FloatingTabBar - nothing behind the capsule (owner request, 2026-10-29)', () => {
  // The cream veil that faded content out under the bar is gone. What shows
  // around the capsule is the screen, so it must take its own taps.
  it('draws the capsule and the navigation-bar band only: no veil, no strip', () => {
    const bar = renderBar(0).getByTestId('floating-tab-bar');

    expect(
      bar.children.map(child => (child as { props: { testID?: string } }).props.testID),
    ).toEqual([BAND, 'floating-tab-bar-capsule']);
    expect(StyleSheet.flatten(bar.props['style'])?.backgroundColor).toBeUndefined();
  });

  it('lets touches around the capsule through to the screen', () => {
    expect(renderBar(0).getByTestId('floating-tab-bar').props['pointerEvents']).toBe('box-none');
  });
});

describe('FloatingTabBar - the system navigation bar sits on a solid ground (DESIGN.md §19-E51)', () => {
  // Owner finding 2026-11-02, 3-button navigation on the OPPO: under
  // edge-to-edge the bar is see-through and Profile scrolled behind its buttons.
  const renderWithInset = (bottom: number) =>
    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider defaultTheme='light'>
          <FloatingTabBar {...makeProps(0)} insets={{ top: 44, bottom, left: 0, right: 0 }} />
        </ThemeProvider>
      </QueryClientProvider>,
    );
  const bandOf = (bottom: number) =>
    renderWithInset(bottom).getByTestId(BAND, { includeHiddenElements: true });

  it.each([48, 24, 0])('covers exactly the %ipx bottom inset, from the screen edge', bottom => {
    const style = StyleSheet.flatten(bandOf(bottom).props['style']);

    expect(style).toMatchObject({
      position: 'absolute',
      bottom: 0,
      left: 0,
      right: 0,
      height: bottom,
    });
  });

  it('is opaque, in the app background', () => {
    const style = StyleSheet.flatten(bandOf(48).props['style']);

    expect(style?.backgroundColor).toBe(colorTokens.light.background);
    expect(style?.opacity).toBeUndefined();
  });

  it('sits under the capsule, which floats clear of it', () => {
    const { barBottom } = getFloatingTabBarLayout({ bottomInset: 48 });

    expect(barBottom).toBeGreaterThan(48);
  });

  it('takes no touches and is silent to a screen reader', () => {
    const band = bandOf(48);

    expect(band.props['pointerEvents']).toBe('none');
    expect(band.props['accessibilityElementsHidden']).toBe(true);
    expect(band.props['importantForAccessibility']).toBe('no-hide-descendants');
  });
});

describe('FloatingTabBar - icon-only tabs (owner decision, DESIGN.md §19-E38)', () => {
  it('draws no visible text in the bar', () => {
    const { getByTestId } = renderBar(1);

    expect(getByTestId('floating-tab-bar').findAllByType(Text)).toHaveLength(0);
  });

  it('still names every tab for a screen reader, with its title', () => {
    const { getByTestId } = renderBar(1);

    for (const name of ROUTES) {
      expect(getByTestId(`tab-${name}`).props['accessibilityLabel']).toBe(`${name} label`);
    }
  });

  it('draws every icon at 26 now that it stands alone', () => {
    const { getByTestId } = renderBar(0);

    for (const name of ROUTES) {
      expect(getByTestId(`tab-${name}`).findByType(Icon).props['size']).toBe(26);
    }
  });
});

describe('FloatingTabBar - the tab order itself', () => {
  /*
   * Direction is the layout engine's job (`flexDirection: 'row'`), which is not
   * observable from the test renderer - so this asserts what IS observable: the
   * routes are handed to the row in their navigator order, unreversed, in both
   * directions. Reversing them here would mirror twice on a device and put Home
   * back on the wrong side.
   */
  it.each([
    ['LTR', false],
    ['RTL', true],
  ])('keeps the routes in navigator order in %s', (_label, isRTL) => {
    withDirection(isRTL, () => {
      const { getByTestId } = renderBar(0);
      const row = getByTestId('floating-tab-bar').findAllByProps({ accessibilityRole: 'tab' });

      const names = row
        .map(node => node.props['accessibilityLabel'] as string)
        .filter((name, i, all) => all.indexOf(name) === i);

      expect(names).toEqual(ROUTES.map(name => `${name} label`));
    });
  });
});

describe('FloatingTabBar - the pill slide', () => {
  const TAB_WIDTH = 60;

  /** Reports each tab's laid-out x, the way the layout engine would. */
  const layOut = (view: ReturnType<typeof render>, xOf: (index: number) => number): void => {
    ROUTES.forEach((name, index) => {
      fireEvent(view.getByTestId(`tab-${name}`), 'layout', {
        nativeEvent: { layout: { x: xOf(index), y: 0, width: TAB_WIDTH, height: 56 } },
      });
    });
  };

  const pillOffset = (view: ReturnType<typeof render>): number => {
    const style = StyleSheet.flatten(view.getByTestId(PILL).props['style']) as {
      transform?: { translateX?: number }[];
    };
    return style.transform?.[0]?.translateX ?? Number.NaN;
  };

  /*
   * The slide runs on the native driver, which Jest does not execute, so a real
   * `Animated.timing` would never move the value here. This stand-in completes
   * the animation it is given, on the value it is given, when `start()` is
   * called. The end state is then observable: if the bar started nothing, or
   * animated a value no pill is bound to, the pill would stay displaced.
   */
  type Started = { value: Animated.Value; toValue: number; finish: () => void };
  let started: Started[] = [];
  const completeOnStart = (): jest.SpyInstance =>
    jest.spyOn(Animated, 'timing').mockImplementation((value, config) => {
      const entry: Started = {
        value: value as Animated.Value,
        toValue: config.toValue as number,
        finish: () => undefined,
      };
      return {
        start: (callback?: (result: { finished: boolean }) => void) => {
          entry.finish = () => {
            entry.value.setValue(entry.toValue);
            callback?.({ finished: true });
          };
          started.push(entry);
        },
        stop: () => undefined,
        reset: () => undefined,
      } as unknown as Animated.CompositeAnimation;
    });

  let timing: jest.SpyInstance;
  beforeEach(() => {
    started = [];
    timing = completeOnStart();
  });
  afterEach(() => timing.mockRestore());

  const LTR_X = (i: number): number => 4 + i * TAB_WIDTH;
  // In RTL the layout engine puts Home on the right, so the same move slides
  // the other way.
  const RTL_X = (i: number): number => 4 + (4 - i) * TAB_WIDTH;

  it.each([
    ['LTR', false, LTR_X, -3 * TAB_WIDTH],
    ['RTL', true, RTL_X, 3 * TAB_WIDTH],
  ])(
    'in %s starts the pill on the old tab and brings it to rest inside the new one',
    (_label, isRTL, xOf, expected) => {
      withDirection(isRTL, () => {
        const view = renderBar(0);
        layOut(view, xOf);

        view.rerender(tree(3));

        // Starts displaced onto the old tab (Home), from laid-out positions...
        expect(pillOffset(view)).toBe(expected);
        expect(started).toHaveLength(1);
        expect(timing.mock.calls[0]?.[1]).toEqual(
          expect.objectContaining({ toValue: 0, duration: 250, useNativeDriver: true }),
        );

        // ...and the animation it started is the one that moves THIS pill home.
        act(() => started[0]?.finish());
        expect(pillOffset(view)).toBe(0);
        expect(within(view.getByTestId('tab-Orders')).getByTestId(PILL)).toBeTruthy();
        view.unmount();
      });
    },
  );

  it('picks up an interrupted slide from where the pill is, not from the old tab', () => {
    const now = jest.spyOn(Date, 'now');
    now.mockReturnValue(1_000);
    const view = renderBar(0);
    layOut(view, LTR_X);

    view.rerender(tree(4)); // Home -> Profile: starts 240 to the left
    expect(pillOffset(view)).toBe(-4 * TAB_WIDTH);

    // Half-way through the curve, the user taps Search.
    now.mockReturnValue(1_125);
    view.rerender(tree(1));

    // The Profile pill was still drawn left of Profile. Starting from Profile's
    // resting place would make the pill jump right before sliding left.
    const profileX = LTR_X(4);
    const searchX = LTR_X(1);
    expect(pillOffset(view)).toBeLessThan(profileX - searchX);
    expect(pillOffset(view)).toBeGreaterThan(0);
    now.mockRestore();
    view.unmount();
  });

  it('does not start a second slide when the bar re-renders on the same tab', () => {
    const view = renderBar(0);
    layOut(view, LTR_X);
    view.rerender(tree(2));
    started = [];

    view.rerender(tree(2));

    expect(started).toHaveLength(0);
    view.unmount();
  });

  it('does not slide when the system asks for reduced motion', () => {
    mockReducedMotion.mockReturnValue(true);
    const view = renderBar(0);
    layOut(view, LTR_X);

    view.rerender(tree(4));

    expect(pillOffset(view)).toBe(0);
    expect(started).toHaveLength(0);
    view.unmount();
  });

  it('does not slide before the tabs have been laid out', () => {
    const view = renderBar(0);

    view.rerender(tree(2));

    expect(pillOffset(view)).toBe(0);
    expect(started).toHaveLength(0);
    view.unmount();
  });

  it('does not animate a pill that is not on screen (keyboard up)', () => {
    const keyboard = captureKeyboard();
    const view = renderBar(0);
    layOut(view, LTR_X);

    act(() => keyboard.show());
    view.rerender(tree(3));

    expect(started).toHaveLength(0);
    act(() => keyboard.hide());
    expect(pillOffset(view)).toBe(0);
    keyboard.restore();
    view.unmount();
  });
});

/**
 * Records the bar's Keyboard listeners so a test can fire them. Event names
 * follow the platform the way the bar picks them.
 */
const captureKeyboard = (): { show: () => void; hide: () => void; restore: () => void } => {
  const handlers: Record<string, (() => void)[]> = {};
  const spy = jest.spyOn(Keyboard, 'addListener').mockImplementation(((
    event: string,
    handler: () => void,
  ) => {
    (handlers[event] ??= []).push(handler);
    return { remove: () => undefined };
  }) as unknown as typeof Keyboard.addListener);
  const fire = (event: string) => (handlers[event] ?? []).forEach(handler => handler());
  return {
    show: () => fire(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow'),
    hide: () => fire(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide'),
    restore: () => spy.mockRestore(),
  };
};

describe('FloatingTabBar - pressing a tab', () => {
  const renderWith = (focusedIndex: number, defaultPrevented = false) => {
    const props = makeProps(focusedIndex);
    const emit = jest.fn(() => ({ defaultPrevented }));
    const navigate = jest.fn();
    Object.assign(props.navigation, { emit, navigate });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider defaultTheme='light'>
          <FloatingTabBar {...props} />
        </ThemeProvider>
      </QueryClientProvider>,
    );
    return { view, emit, navigate };
  };

  it('emits a preventable tabPress for that route, then navigates to it', () => {
    const { view, emit, navigate } = renderWith(0);

    fireEvent.press(view.getByTestId('tab-Orders'));

    expect(emit).toHaveBeenCalledWith({
      type: 'tabPress',
      target: 'Orders-3',
      canPreventDefault: true,
    });
    expect(navigate).toHaveBeenCalledWith('Orders');
  });

  it('does not navigate when a listener prevents it (the Profile pop-to-top)', () => {
    const { view, emit, navigate } = renderWith(0, true);

    fireEvent.press(view.getByTestId('tab-Profile'));

    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ target: 'Profile-4' }));
    expect(navigate).not.toHaveBeenCalled();
  });

  it('still emits tabPress on the focused tab, so its stack can pop, but does not navigate', () => {
    const { view, emit, navigate } = renderWith(2);

    fireEvent.press(view.getByTestId('tab-Favorites'));

    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'tabPress' }));
    expect(navigate).not.toHaveBeenCalled();
  });

  it('emits tabLongPress for that route on a long press', () => {
    const { view, emit } = renderWith(0);

    fireEvent(view.getByTestId('tab-Search'), 'longPress');

    expect(emit).toHaveBeenCalledWith({ type: 'tabLongPress', target: 'Search-1' });
  });
});

describe('FloatingTabBar - the keyboard', () => {
  it('hides while the keyboard is up and comes back when it goes', () => {
    const keyboard = captureKeyboard();
    const view = renderBar(0);
    expect(view.queryByTestId('floating-tab-bar')).toBeTruthy();

    act(() => keyboard.show());
    expect(view.queryByTestId('floating-tab-bar')).toBeNull();

    act(() => keyboard.hide());
    expect(view.queryByTestId('floating-tab-bar')).toBeTruthy();
    keyboard.restore();
    view.unmount();
  });
});

describe('FloatingTabBar - what carries the active state', () => {
  /*
   * The cream pill is 1.10:1 on the white capsule, so it cannot carry the state
   * on its own (DESIGN.md §19-E38). These are the two things that do.
   */
  const iconOf = (view: ReturnType<typeof render>, name: string) =>
    view.getByTestId(`tab-${name}`).findByType(Icon).props as { name: string; color: string };

  it('fills the focused glyph and leaves the others outlined', () => {
    const view = renderBar(3);

    expect(iconOf(view, 'Orders').name).toBe('receipt');
    for (const name of ROUTES.filter(n => n !== 'Orders')) {
      expect(iconOf(view, name).name).toMatch(/-outline$/);
    }
  });

  it('inks the focused tab in the primary teal and the others in onSurfaceVariant', () => {
    const view = renderBar(3);

    expect(iconOf(view, 'Orders').color).toBe(colorTokens.light.primary);
    for (const name of ROUTES.filter(n => n !== 'Orders')) {
      expect(iconOf(view, name).color).toBe(colorTokens.light.onSurfaceVariant);
    }
  });

  it('keeps the sliding pill under the other tabs, not over their icons', () => {
    const view = renderBar(1);
    const z = (name: string) =>
      (StyleSheet.flatten(view.getByTestId(`tab-${name}`).props['style']) as { zIndex?: number })
        .zIndex ?? 0;

    for (const name of ROUTES.filter(n => n !== 'Search')) {
      expect(z(name)).toBeGreaterThan(z('Search'));
    }
  });
});

describe('FloatingTabBar - the space it takes', () => {
  const styleOf = (view: ReturnType<typeof render>, testID: string) =>
    StyleSheet.flatten(view.getByTestId(testID).props['style']) as {
      height?: number;
      paddingTop?: number;
      paddingBottom?: number;
    };

  it('renders exactly the height every screen pads by', () => {
    // Screens pad by getFloatingTabBarLayout().containerHeight (through
    // useFloatingTabBarInset). If the drawn bar is taller, last rows hide.
    const view = renderBar(0);
    const container = styleOf(view, 'floating-tab-bar');
    const capsule = styleOf(view, 'floating-tab-bar-capsule');
    const expected = getFloatingTabBarLayout({ bottomInset: 0 }).containerHeight;

    expect(container.height).toBe(expected);
    expect(
      (container.paddingTop ?? 0) + (capsule.height ?? 0) + (container.paddingBottom ?? 0),
    ).toBe(expected);
  });
});

describe('FloatingTabBar - the waiting gifts on the Profile tab (owner, 2026-12-11)', () => {
  const waiting = (count: number) => ({
    count,
    amount: 0.07 * count,
    currency: 'TND',
    earliestDeadline: '2026-12-12T10:00:00.000Z',
    autoGoalCategory: 'TSHIRTS' as const,
  });

  it('puts the red number on the Profile icon only, in place of the vote dot', async () => {
    resetDonationsServer(waiting(2));
    const { findByTestId, getByTestId } = renderBar(0);

    const badge = await findByTestId('pending-gifts-badge');
    expect(within(getByTestId('tab-Profile')).getByTestId('pending-gifts-badge')).toBe(badge);
    expect(badge).toHaveTextContent('2');
    // When both apply, the number wins: one mark on the icon.
    expect(within(getByTestId('tab-Profile')).queryByTestId('voting-live-dot')).toBeNull();
  });

  it('says the waiting gifts in the Profile tab name, the only thing a screen reader reads', async () => {
    resetDonationsServer(waiting(1));
    const { getByTestId } = renderBar(0);

    await waitFor(() =>
      expect(getByTestId('tab-Profile').props['accessibilityLabel']).toBe(
        `Profile label, ${en.donations.choice.badgeA11y_one.replace('{{count}}', '1')}`,
      ),
    );
    expect(getByTestId('tab-Home').props['accessibilityLabel']).toBe('Home label');
  });

  it('keeps the vote dot, and the plain name, when nothing waits', async () => {
    const { getByTestId, queryByTestId } = renderBar(0);

    await waitFor(() =>
      expect(queryClient.getQueryState(['donations', 'me', 'pending'])?.status).toBe('success'),
    );
    expect(queryByTestId('pending-gifts-badge')).toBeNull();
    expect(within(getByTestId('tab-Profile')).getByTestId('voting-live-dot')).toBeTruthy();
    expect(getByTestId('tab-Profile').props['accessibilityLabel']).toBe('Profile label');
  });

  // The dot's own label is never read inside the tab's Pressable: the tab says it.
  it('says the live vote in the Profile tab name when nothing waits', async () => {
    mockVotingLive = true;
    const { getByTestId } = renderBar(0);

    await waitFor(() =>
      expect(queryClient.getQueryState(['donations', 'me', 'pending'])?.status).toBe('success'),
    );
    expect(getByTestId('tab-Profile').props['accessibilityLabel']).toBe(
      `Profile label, ${en.voting.a11yVotingActive}`,
    );
    expect(getByTestId('tab-Home').props['accessibilityLabel']).toBe('Home label');
  });

  it('says only the waiting gifts when a vote is live too: one mark, one phrase', async () => {
    mockVotingLive = true;
    resetDonationsServer(waiting(2));
    const { getByTestId } = renderBar(0);

    await waitFor(() =>
      expect(getByTestId('tab-Profile').props['accessibilityLabel']).toBe(
        `Profile label, ${en.donations.choice.badgeA11y_other.replace('{{count}}', '2')}`,
      ),
    );
  });
});
