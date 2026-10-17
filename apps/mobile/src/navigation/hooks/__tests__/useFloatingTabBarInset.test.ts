/**
 * Every tab-stack scroll container pads by these hooks. They must hand back the
 * bar's real height over the content, including the safe-area inset, and keep
 * a screen's own bottom padding on top of it.
 */

import { renderHook } from '@testing-library/react-native';

import { getFloatingTabBarLayout } from '../../utils/floatingTabBarLayout';
import { useFloatingTabBarContentInset, useFloatingTabBarInset } from '../useFloatingTabBarInset';

let mockBottomInset = 0;
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<Record<string, unknown>>('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: mockBottomInset, left: 0, right: 0 }),
}));

describe('useFloatingTabBarInset', () => {
  it.each([0, 24, 48])('returns the bar height over the content with a %i inset', inset => {
    mockBottomInset = inset;
    const { result } = renderHook(() => useFloatingTabBarInset());

    expect(result.current).toBe(getFloatingTabBarLayout({ bottomInset: inset }).containerHeight);
    expect(result.current).toBe(84 + inset);
  });
});

describe('useFloatingTabBarContentInset', () => {
  beforeEach(() => {
    mockBottomInset = 24;
  });

  it('pads the bottom by the bar when the screen has no padding of its own', () => {
    const { result } = renderHook(() => useFloatingTabBarContentInset());

    expect(result.current.paddingBottom).toBe(108);
  });

  it('adds the bar on top of the screen own bottom padding', () => {
    const base = { paddingBottom: 12 };
    const { result } = renderHook(() => useFloatingTabBarContentInset(base));

    expect(result.current.paddingBottom).toBe(120);
  });

  it('keeps the other sides of a padding shorthand', () => {
    const base = { padding: 16 };
    const { result } = renderHook(() => useFloatingTabBarContentInset(base));

    expect(result.current.padding).toBe(16);
    expect(result.current.paddingBottom).toBe(108);
  });
});
