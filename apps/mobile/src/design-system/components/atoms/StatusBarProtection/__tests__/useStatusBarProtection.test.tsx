/**
 * The protection on a real Animated.ScrollView (DESIGN.md §19-E48): the band
 * over the bar, and the status-bar icons written once per crossing of the
 * threshold, never once per scroll frame.
 *
 * Geometry as offer details: the sheet at 248, a 24 bar, so the threshold is
 * 224 (see protectionGeometry.test.ts for the curve itself).
 */

import { fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { Animated, StyleSheet, Text } from 'react-native';

import { StatusBarProtection, STATUS_BAR_PROTECTION_TEST_ID } from '../StatusBarProtection';
import { useStatusBarProtection } from '../useStatusBarProtection';

import type { StatusBarStyleSetter } from '../useStatusBarProtection';

const mockInsets = { top: 24, bottom: 0, left: 0, right: 0 };
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => mockInsets,
}));

const ICONS = { hero: 'light', content: 'dark' } as const;
const GROUND = '#FFFFFF';

interface HarnessProps {
  contentTop: number;
  navigation: StatusBarStyleSetter;
  icons?: { hero: 'light' | 'dark'; content: 'light' | 'dark' };
}

let renders = 0;
const Harness = ({ contentTop, navigation, icons = ICONS }: HarnessProps) => {
  renders += 1;
  const protection = useStatusBarProtection({ contentTop, icons, navigation });
  return (
    <>
      <Animated.ScrollView testID='scroll' {...protection.scrollHandlers}>
        <Text>content</Text>
      </Animated.ScrollView>
      <StatusBarProtection color={GROUND} opacity={protection.opacity} />
    </>
  );
};

const scrollTo = (y: number) =>
  fireEvent.scroll(screen.getByTestId('scroll'), {
    nativeEvent: {
      contentOffset: { x: 0, y },
      contentSize: { width: 390, height: 2000 },
      layoutMeasurement: { width: 390, height: 800 },
    },
  });

const bandStyle = () =>
  StyleSheet.flatten(
    screen.getByTestId(STATUS_BAR_PROTECTION_TEST_ID, { includeHiddenElements: true }).props[
      'style'
    ],
  ) as Record<string, unknown>;

const makeNavigation = () => ({ setOptions: jest.fn() });

beforeEach(() => {
  mockInsets.top = 24;
  renders = 0;
});

describe('useStatusBarProtection icons', () => {
  it('writes the hero icons once on mount', () => {
    const navigation = makeNavigation();
    render(<Harness contentTop={248} navigation={navigation} />);
    expect(navigation.setOptions.mock.calls).toEqual([[{ statusBarStyle: 'light' }]]);
  });

  it('writes the content icons once on crossing the threshold, not on each frame', () => {
    const navigation = makeNavigation();
    render(<Harness contentTop={248} navigation={navigation} />);
    navigation.setOptions.mockClear();

    [50, 150, 200, 223].forEach(scrollTo);
    expect(navigation.setOptions).not.toHaveBeenCalled();

    [224, 260, 400, 900].forEach(scrollTo);
    expect(navigation.setOptions.mock.calls).toEqual([[{ statusBarStyle: 'dark' }]]);
  });

  it('writes the hero icons back once on scrolling back above it, overscroll included', () => {
    const navigation = makeNavigation();
    render(<Harness contentTop={248} navigation={navigation} />);
    scrollTo(400);
    navigation.setOptions.mockClear();

    [223, 100, 0, -40].forEach(scrollTo);
    expect(navigation.setOptions.mock.calls).toEqual([[{ statusBarStyle: 'light' }]]);
  });

  it('does not re-render the screen while scrolling', () => {
    const navigation = makeNavigation();
    render(<Harness contentTop={248} navigation={navigation} />);
    const before = renders;
    [10, 120, 224, 500, 30].forEach(scrollTo);
    expect(renders).toBe(before);
  });

  it('re-decides at the last offset when the bar height changes', () => {
    const navigation = makeNavigation();
    const { rerender } = render(<Harness contentTop={248} navigation={navigation} />);
    scrollTo(210); // hero side with a 24 bar (threshold 224)
    navigation.setOptions.mockClear();

    mockInsets.top = 48; // threshold now 200: 210 is past it
    rerender(<Harness contentTop={248} navigation={navigation} />);
    expect(navigation.setOptions.mock.calls).toEqual([[{ statusBarStyle: 'dark' }]]);
  });

  it('re-decides when the content top moves', () => {
    const navigation = makeNavigation();
    const { rerender } = render(<Harness contentTop={0} navigation={navigation} />);
    // No hero: the content side from the start.
    expect(navigation.setOptions.mock.calls).toEqual([[{ statusBarStyle: 'dark' }]]);
    navigation.setOptions.mockClear();

    rerender(<Harness contentTop={248} navigation={navigation} />);
    expect(navigation.setOptions.mock.calls).toEqual([[{ statusBarStyle: 'light' }]]);
  });

  it('never writes again when both sides want the same icons', () => {
    const navigation = makeNavigation();
    render(
      <Harness
        contentTop={248}
        navigation={navigation}
        icons={{ hero: 'dark', content: 'dark' }}
      />,
    );
    [100, 224, 600, 0].forEach(scrollTo);
    expect(navigation.setOptions.mock.calls).toEqual([[{ statusBarStyle: 'dark' }]]);
  });
});

describe('StatusBarProtection band', () => {
  it('covers the top inset in the given ground colour, over the full width', () => {
    render(<Harness contentTop={248} navigation={makeNavigation()} />);
    expect(bandStyle()).toMatchObject({
      position: 'absolute',
      top: 0,
      start: 0,
      end: 0,
      height: 24,
      backgroundColor: GROUND,
      pointerEvents: 'none',
    });
  });

  it('is scroll-driven over a hero: clear at rest', () => {
    render(<Harness contentTop={248} navigation={makeNavigation()} />);
    // The JS-side value of the native interpolation at offset 0.
    expect(bandStyle()['opacity']).toBe(0);
  });

  it('is opaque with no hero', () => {
    render(<Harness contentTop={0} navigation={makeNavigation()} />);
    expect(bandStyle()['opacity']).toBe(1);
  });

  it('is opaque when given no opacity, and follows the inset', () => {
    mockInsets.top = 31;
    render(<StatusBarProtection color={GROUND} />);
    expect(bandStyle()).toMatchObject({ opacity: 1, height: 31, backgroundColor: GROUND });
  });

  it('is hidden from screen readers', () => {
    render(<StatusBarProtection color={GROUND} />);
    const band = screen.getByTestId(STATUS_BAR_PROTECTION_TEST_ID, { includeHiddenElements: true });
    expect(band.props['importantForAccessibility']).toBe('no-hide-descendants');
    expect(band.props['accessibilityElementsHidden']).toBe(true);
  });
});
