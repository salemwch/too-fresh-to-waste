/**
 * The launch screen shows nothing but the app background (owner, 2026-11-02,
 * DESIGN.md §19-E50): no logo, no intro, no spinner.
 *
 * What would break silently: the launcher icon put back on the Android launch
 * frame (Android 11 draws it about 1.45 times larger and crops the leaf), or
 * LaunchView drifting to another colour than that frame, which shows as a cut
 * on every start that outlasts the frame's cap, and on iOS.
 */
import { render, screen } from '@testing-library/react-native';
import { readFileSync } from 'fs';
import { join } from 'path';
import React from 'react';
import { StyleSheet } from 'react-native';

import { colorTokens } from '@/design-system/tokens/colors';

import { LaunchView } from '../LaunchView';

const RES = join(__dirname, '..', '..', '..', 'android', 'app', 'src', 'main', 'res');
const STYLES = readFileSync(join(RES, 'values', 'styles.xml'), 'utf8');
const COLOURS = readFileSync(join(RES, 'values', 'colors.xml'), 'utf8');
const LAUNCH_THEME = /<style name="Theme\.App\.Starting"[\s\S]*?<\/style>/u.exec(STYLES)?.[0] ?? '';

describe('LaunchView is the Android launch frame, and both are empty', () => {
  it('the launch frame has no icon', () => {
    expect(LAUNCH_THEME).toContain(
      '<item name="windowSplashScreenAnimatedIcon">@android:color/transparent</item>',
    );
    expect(LAUNCH_THEME).not.toMatch(/@mipmap\//u);
  });

  it('the launch frame and LaunchView are the same app background', () => {
    expect(LAUNCH_THEME).toContain(
      '<item name="windowSplashScreenBackground">@color/app_background</item>',
    );
    expect(COLOURS).toContain(
      `<color name="app_background">${colorTokens.light.background}</color>`,
    );
    render(<LaunchView />);
    const root = StyleSheet.flatten(screen.getByTestId('launch-view').props['style']);
    expect(root.backgroundColor).toBe(colorTokens.light.background);
  });

  it('draws nothing on it, and tells a screen reader the app is loading', () => {
    render(<LaunchView />);
    const root = screen.getByTestId('launch-view');
    expect(root.children).toHaveLength(0);
    expect(root.props['accessibilityRole']).toBe('progressbar');
    expect(root.props['accessibilityLabel']).toBeTruthy();
  });
});
