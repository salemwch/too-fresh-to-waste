/**
 * AuthHeroLayout headline (DESIGN.md §19-E40).
 *
 * - Two sizes: the white statement at 7xl, the gold line a step down at 5xl.
 * - Arabic: Bebas Neue has no Arabic letters, so Arabic uses the primary family
 *   in bold (it read thin at the fallback's regular weight on a device), with
 *   1.25x line height so the marks above and below letters are not clipped.
 * - Latin keeps Bebas Neue, set solid.
 */

import { render } from '@testing-library/react-native';
import i18n from 'i18next';
import React from 'react';
import { StyleSheet, Text } from 'react-native';

import { ThemeProvider } from '@/design-system/providers';
import { typographyTokens } from '@/design-system/tokens/typography';

import { AuthHeroLayout } from '../AuthHeroLayout';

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

const XL7 = typographyTokens.fontSize['7xl'];
const XL5 = typographyTokens.fontSize['5xl'];

describe('AuthHeroLayout headline', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('sets the statement at 7xl and the gold line a step down at 5xl', () => {
    const [first, second] = lines();
    expect(first?.fontSize).toBe(XL7);
    expect(second?.fontSize).toBe(XL5);
  });

  it('keeps Bebas Neue, set solid, for Latin text', () => {
    const [first, second] = lines();
    expect(first?.fontFamily).toBe('BebasNeue-Regular');
    expect(first?.lineHeight).toBe(XL7);
    expect(second?.lineHeight).toBe(XL5);
  });

  it('draws Arabic in the primary family, bold, with room for the marks', async () => {
    await i18n.changeLanguage('ar');
    const [first, second] = lines();

    for (const line of [first, second]) {
      expect(line?.fontFamily).toBe(typographyTokens.fontFamily.primary);
      expect(line?.fontWeight).toBe(typographyTokens.fontWeight.bold);
    }
    expect(first?.lineHeight).toBe(XL7 * 1.25);
    expect(second?.fontSize).toBe(XL5);
    expect(second?.lineHeight).toBe(XL5 * 1.25);
  });
});
