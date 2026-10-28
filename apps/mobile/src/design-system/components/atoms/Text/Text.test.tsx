/**
 * Text Component - Tests
 */

import { render } from '@testing-library/react-native';
import React from 'react';
import type { ReactTestInstance } from 'react-test-renderer';
import { StyleSheet } from 'react-native';

import { resetAppDirectionForTests, setAppDirection } from '@/i18n/direction';

import { ThemeProvider } from '../../../providers';
import { typographyTokens } from '../../../tokens/typography';

import { Text } from './Text';

import type { TextProps } from './Text.types';
import type { TypographyVariant } from '../../../types';

describe('Text', () => {
  const renderWithTheme = (component: React.ReactElement) =>
    render(<ThemeProvider>{component}</ThemeProvider>);
  // The query result is a ReactTestInstance; typing it as such (rather than a
  // hand-written { props: Record<string, unknown> }) lets flatten accept the style.
  const getFlattenedStyle = (element: ReactTestInstance) =>
    StyleSheet.flatten(element.props['style']);

  it('renders correctly with default props', () => {
    const { getByText } = renderWithTheme(<Text>Hello World</Text>);
    expect(getByText('Hello World')).toBeTruthy();
  });

  it('renders with different variants', () => {
    const variants = [
      'display.large',
      'display.medium',
      'display.small',
      'headline.large',
      'headline.medium',
      'headline.small',
      'title.large',
      'title.medium',
      'title.small',
      'body.large',
      'body.medium',
      'body.small',
      'label.large',
      'label.medium',
      'label.small',
    ];

    variants.forEach(variant => {
      const { getByText } = renderWithTheme(
        <Text variant={variant as TypographyVariant}>{variant}</Text>,
      );
      expect(getByText(variant)).toBeTruthy();
    });
  });

  it('applies color prop correctly', () => {
    const { getByText } = renderWithTheme(<Text color='#FF0000'>Red Text</Text>);
    const textElement = getByText('Red Text');
    expect(getFlattenedStyle(textElement)).toMatchObject(
      expect.objectContaining({ color: '#FF0000' }),
    );
  });

  it('applies text alignment', () => {
    const alignments: Array<'left' | 'center' | 'right' | 'justify'> = [
      'left',
      'center',
      'right',
      'justify',
    ];

    alignments.forEach(align => {
      const { getByText } = renderWithTheme(<Text align={align}>{align} aligned</Text>);
      expect(getByText(`${align} aligned`)).toBeTruthy();
    });
  });

  it('applies text decoration', () => {
    const decorations: Array<'none' | 'underline' | 'line-through'> = [
      'none',
      'underline',
      'line-through',
    ];

    decorations.forEach(decoration => {
      const { getByText } = renderWithTheme(<Text decoration={decoration}>{decoration}</Text>);
      expect(getByText(decoration)).toBeTruthy();
    });
  });

  it('applies text transform', () => {
    const transforms: Array<'none' | 'uppercase' | 'lowercase' | 'capitalize'> = [
      'none',
      'uppercase',
      'lowercase',
      'capitalize',
    ];

    transforms.forEach(transform => {
      const { getByText } = renderWithTheme(<Text transform={transform}>Test Text</Text>);
      expect(getByText('Test Text')).toBeTruthy();
    });
  });

  it('applies font weight', () => {
    const weights: NonNullable<TextProps['weight']>[] = [
      'thin',
      'light',
      'regular',
      'medium',
      'semibold',
      'bold',
      'extrabold',
      'black',
    ];

    weights.forEach(weight => {
      const { getByText } = renderWithTheme(<Text weight={weight}>{weight} weight</Text>);
      expect(getByText(`${weight} weight`)).toBeTruthy();
    });
  });

  it('applies italic style', () => {
    const { getByText } = renderWithTheme(<Text italic>Italic Text</Text>);
    const textElement = getByText('Italic Text');
    expect(getFlattenedStyle(textElement)).toMatchObject(
      expect.objectContaining({ fontStyle: 'italic' }),
    );
  });

  it('takes its size and line height from the variant alone', () => {
    const { getByText } = renderWithTheme(<Text variant='cardTitle'>Boulangerie</Text>);
    const { fontSize, lineHeight } = typographyTokens.styles.role.cardTitle;
    expect(getFlattenedStyle(getByText('Boulangerie'))).toMatchObject({ fontSize, lineHeight });
  });

  it('applies custom letter spacing', () => {
    const { getByText } = renderWithTheme(<Text letterSpacing={2}>Custom Spacing</Text>);
    const textElement = getByText('Custom Spacing');
    expect(getFlattenedStyle(textElement)).toMatchObject(
      expect.objectContaining({ letterSpacing: 2 }),
    );
  });

  it('handles numberOfLines prop', () => {
    const { getByText } = renderWithTheme(
      <Text numberOfLines={2}>
        This is a very long text that should be truncated after two lines of content
      </Text>,
    );
    const textElement = getByText(
      'This is a very long text that should be truncated after two lines of content',
    );
    expect(textElement.props['numberOfLines']).toBe(2);
  });

  it('handles ellipsizeMode prop', () => {
    const modes: Array<'head' | 'middle' | 'tail' | 'clip'> = ['head', 'middle', 'tail', 'clip'];

    modes.forEach(mode => {
      const { getByText } = renderWithTheme(
        <Text ellipsizeMode={mode} numberOfLines={1}>
          Long text
        </Text>,
      );
      const textElement = getByText('Long text');
      expect(textElement.props['ellipsizeMode']).toBe(mode);
    });
  });

  it('handles selectable prop', () => {
    const { getByText } = renderWithTheme(<Text selectable>Selectable Text</Text>);
    const textElement = getByText('Selectable Text');
    expect(textElement.props['selectable']).toBe(true);
  });

  it('applies custom style', () => {
    const customStyle = { backgroundColor: 'yellow' };
    const { getByText } = renderWithTheme(<Text style={customStyle}>Styled Text</Text>);
    expect(getByText('Styled Text')).toBeTruthy();
  });

  it('handles accessibility props', () => {
    const { getByLabelText } = renderWithTheme(
      <Text
        accessibilityLabel='Custom label'
        accessibilityHint='This is a hint'
        accessibilityRole='header'
      >
        Accessible Text
      </Text>,
    );
    expect(getByLabelText('Custom label')).toBeTruthy();
  });

  it('uses text content as accessibility label by default', () => {
    const { getByLabelText } = renderWithTheme(<Text>Default Label</Text>);
    expect(getByLabelText('Default Label')).toBeTruthy();
  });

  it('renders children correctly', () => {
    const { getByText } = renderWithTheme(
      <Text>
        Hello <Text weight='bold'>World</Text>
      </Text>,
    );
    expect(getByText(/Hello/)).toBeTruthy();
    expect(getByText('World')).toBeTruthy();
  });
  describe('roles', () => {
    it.each([
      'screenTitle',
      'sectionTitle',
      'cardTitle',
      'button',
      'price',
      'priceLarge',
      'priceOriginal',
      'number',
      'stat',
    ] as const)('sets the %s role from the tokens', role => {
      const { getByText } = renderWithTheme(<Text variant={role}>{role}</Text>);
      expect(getFlattenedStyle(getByText(role))).toMatchObject(typographyTokens.styles.role[role]);
    });
  });

  it('keeps the badge uppercase unless a transform is asked for', () => {
    const { getByText } = renderWithTheme(<Text variant='badge'>new</Text>);
    expect(getFlattenedStyle(getByText('new'))['textTransform']).toBe('uppercase');
  });

  describe('weight', () => {
    // The test platform is iOS, where the faces are not registered and the
    // weight stays a fontWeight on the system face (see typographyFaces.test).
    it.each([
      ['semibold', '600'],
      ['extrabold', '700'],
      ['light', '400'],
    ] as const)('takes the nearest bundled weight for %s', (weight, value) => {
      const { getByText } = renderWithTheme(<Text weight={weight}>{weight}</Text>);
      expect(getFlattenedStyle(getByText(weight))['fontWeight']).toBe(value);
    });
  });

  describe('Arabic', () => {
    afterEach(() => {
      resetAppDirectionForTests();
    });

    it('takes the Arabic face of the same weight when the app is in Arabic', () => {
      setAppDirection('rtl');
      const { getByText } = renderWithTheme(
        <Text style={{ fontFamily: 'Inter-SemiBold' }}>Boulangerie</Text>,
      );
      expect(getFlattenedStyle(getByText('Boulangerie'))['fontFamily']).toBe(
        'NotoSansArabic-SemiBold',
      );
    });

    it('takes the Arabic face for Arabic text in the English app', () => {
      setAppDirection('ltr');
      const { getByText } = renderWithTheme(
        <Text style={{ fontFamily: 'Comfortaa-Bold' }}>مخبزة البحيرة</Text>,
      );
      expect(getFlattenedStyle(getByText('مخبزة البحيرة'))['fontFamily']).toBe(
        'NotoSansArabic-Bold',
      );
    });

    it('keeps the Latin face for Latin text in the English app', () => {
      setAppDirection('ltr');
      const { getByText } = renderWithTheme(
        <Text style={{ fontFamily: 'Inter-SemiBold' }}>Boulangerie</Text>,
      );
      expect(getFlattenedStyle(getByText('Boulangerie'))['fontFamily']).toBe('Inter-SemiBold');
    });

    it('takes the tracking off a label in Arabic, so the letters stay joined', () => {
      setAppDirection('rtl');
      const { getByText } = renderWithTheme(<Text variant='label.small'>جديد</Text>);
      expect(getFlattenedStyle(getByText('جديد'))['letterSpacing']).toBe(0);
    });

    it('keeps the label tracking for Latin text in the English app', () => {
      setAppDirection('ltr');
      const { getByText } = renderWithTheme(<Text variant='label.small'>NEW</Text>);
      expect(getFlattenedStyle(getByText('NEW'))['letterSpacing']).toBe(
        typographyTokens.letterSpacing.wider,
      );
    });

    it('leaves a face that is not bundled alone', () => {
      setAppDirection('rtl');
      const { getByText } = renderWithTheme(<Text style={{ fontFamily: 'monospace' }}>A1B2</Text>);
      expect(getFlattenedStyle(getByText('A1B2'))['fontFamily']).toBe('monospace');
    });
  });
});
