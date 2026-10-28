/**
 * AuthHeroLayout headline (DESIGN.md §3.1, §3.4, §19-E40).
 *
 * - Two sizes: the white statement in `display.large`, the gold line a step
 *   down in `display.small`. Both are Comfortaa Bold, taken by role.
 * - Arabic: the Text atom swaps Comfortaa for Noto Sans Arabic Bold (Comfortaa
 *   has no Arabic letters). No weight or line height is set by hand for it.
 * - Bebas Neue is retired: no line names it.
 *
 * Runs as Android: the bundled faces are only set there (iOS keeps the system
 * face until the files are registered), and the tokens read `Platform.OS` when
 * they load, so the platform is mocked before anything imports them.
 */

import { render } from '@testing-library/react-native';
import i18n from 'i18next';
import React from 'react';
import { StyleSheet, Text } from 'react-native';

import { ThemeProvider } from '@/design-system/providers';
import { typographyTokens } from '@/design-system/tokens/typography';
import { resetAppDirectionForTests, setAppDirection } from '@/i18n/direction';

import { AuthHeroLayout } from '../AuthHeroLayout';

jest.mock('react-native/Libraries/Utilities/Platform', () => {
  const actual = jest.requireActual<{ default?: object } & Record<string, unknown>>(
    'react-native/Libraries/Utilities/Platform',
  );
  const platform = (actual.default ?? actual) as Record<string, unknown>;
  const android = {
    ...platform,
    OS: 'android',
    select: (spec: Record<string, unknown>) => spec['android'] ?? spec['native'] ?? spec['default'],
  };
  return { __esModule: true, default: android, ...android };
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 24, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@react-navigation/native', () => ({ useFocusEffect: () => undefined }));

type Style = { fontFamily?: string; fontWeight?: string; fontSize?: number; lineHeight?: number };

const lines = (): Style[] => {
  const view = render(
    <ThemeProvider defaultTheme='light'>
      <AuthHeroLayout headlineLine1='LINE ONE' headlineLine2='LINE TWO' title='Title' testID='hero'>
        {null}
      </AuthHeroLayout>
    </ThemeProvider>,
  );
  return view
    .getByTestId('hero-headline')
    .findAllByType(Text)
    .filter(node => typeof node.props['children'] === 'string')
    .map(node => StyleSheet.flatten(node.props['style']) as Style);
};

const { display } = typographyTokens.styles;

describe('AuthHeroLayout headline', () => {
  afterEach(async () => {
    resetAppDirectionForTests();
    await i18n.changeLanguage('en');
  });

  it('runs with the Android faces, so the face assertions mean something', () => {
    expect(display.large.fontFamily).toBe('Comfortaa-Bold');
  });

  it('sets the statement in display.large and the gold line a step down in display.small', () => {
    const [first, second] = lines();
    expect(first).toMatchObject({
      fontSize: display.large.fontSize,
      lineHeight: display.large.lineHeight,
    });
    expect(second).toMatchObject({
      fontSize: display.small.fontSize,
      lineHeight: display.small.lineHeight,
    });
    expect(second?.fontSize).toBeLessThan(first?.fontSize ?? 0);
  });

  it('draws Latin in Comfortaa Bold, with no weight beside the face', () => {
    setAppDirection('ltr');
    for (const line of lines()) {
      expect(line.fontFamily).toBe('Comfortaa-Bold');
      expect(line.fontWeight).toBeUndefined();
    }
  });

  it('draws Arabic in Noto Sans Arabic Bold at the same sizes', async () => {
    await i18n.changeLanguage('ar');
    setAppDirection('rtl');
    const [first, second] = lines();

    for (const line of [first, second]) {
      expect(line?.fontFamily).toBe('NotoSansArabic-Bold');
      expect(line?.fontWeight).toBeUndefined();
    }
    expect(first?.fontSize).toBe(display.large.fontSize);
    expect(second?.fontSize).toBe(display.small.fontSize);
  });

  it('no longer names Bebas Neue', () => {
    for (const line of lines()) {
      expect(line.fontFamily).not.toMatch(/Bebas/);
    }
  });
});
