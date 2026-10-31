/**
 * Force change password has no header and no hero (DESIGN.md §19-E48): the
 * form starts below the status bar and an opaque band in the screen's own
 * surface covers whatever scrolls up under the icons, in either theme.
 */

import { render, screen } from '@testing-library/react-native';
import React from 'react';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import { ThemeProvider } from '@/design-system/providers';
import { colorTokens } from '@/design-system/tokens/colors';

import ForceChangePasswordScreen from '../ForceChangePasswordScreen';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 24, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), debug: jest.fn(), info: jest.fn() },
}));
jest.mock('@/hooks/redux', () => ({ useAppDispatch: () => jest.fn() }));
jest.mock('@/services/apiClient', () => ({ apiClient: { post: jest.fn() } }));
jest.mock('@/services/SecureStorage', () => ({ SecureStorage: {} }));
jest.mock('@/utils/backgroundStorage', () => ({ backgroundStorage: {} }));
jest.mock('@/features/auth/store/authSlice', () => ({ setFlowState: jest.fn() }));

const flat = (style: unknown) =>
  StyleSheet.flatten(style as StyleProp<ViewStyle>) as Record<string, unknown>;
const band = () =>
  flat(screen.getByTestId('status-bar-protection', { includeHiddenElements: true }).props['style']);

describe.each([
  ['light', colorTokens.light.surface],
  ['dark', colorTokens.dark.surface],
] as const)('ForceChangePasswordScreen status bar, %s theme', (mode, surface) => {
  beforeEach(() => {
    render(
      <ThemeProvider defaultTheme={mode}>
        <ForceChangePasswordScreen />
      </ThemeProvider>,
    );
  });

  it('draws an opaque band over the bar in the screen surface', () => {
    expect(band()).toMatchObject({ height: 24, opacity: 1, backgroundColor: surface });
  });

  it('paints the screen in that same surface, so the band reads as part of it', () => {
    expect(
      flat(screen.getByTestId('force-change-password').props['style'])['backgroundColor'],
    ).toBe(surface);
  });

  it('starts the form below the bar', () => {
    const scroll = screen.getByTestId('force-change-password-scroll');
    expect(flat(scroll.props['contentContainerStyle'])['paddingTop']).toBe(24 + 24);
  });
});
