/**
 * OfferCover - the automatic cover of an offer with no photo (DESIGN.md
 * §13.18): the shop type's line icon, the shop name, the type in handwriting,
 * and in Arabic the type in the body face.
 *
 * Expected copy is read from the locale files, not copied here.
 */

import { EstablishmentType, establishmentTypeIcon } from '@foodwaste/shared';
import { render } from '@testing-library/react-native';
import React from 'react';
import { StyleSheet } from 'react-native';
import { Path } from 'react-native-svg';

import i18n from '@/i18n';
import { setAppDirection } from '@/i18n/direction';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';

import { ThemeProvider } from '../../../../providers';
import { colorTokens } from '../../../../tokens/colors';
import { typographyTokens } from '../../../../tokens/typography';
import { ESTABLISHMENT_TYPE_LABEL_KEY, OfferCover } from '../OfferCover';

import type { OfferCoverProps } from '../OfferCover';

const renderCover = (props: Partial<OfferCoverProps> = {}) =>
  render(
    <ThemeProvider>
      <OfferCover type={EstablishmentType.BAKERY} name='Boulangerie Amel' {...props} />
    </ThemeProvider>,
  );

const flat = (style: unknown) => StyleSheet.flatten(style as never) as Record<string, unknown>;

afterEach(async () => {
  setAppDirection('ltr');
  await i18n.changeLanguage('en');
});

describe('OfferCover', () => {
  it('draws the shop type icon in brand green, stroked 1.8 with round caps, never filled', () => {
    const view = renderCover({ type: EstablishmentType.CAFE });
    const paths = view.UNSAFE_getAllByType(Path);
    expect(paths.map(p => p.props['d'])).toEqual([
      ...establishmentTypeIcon(EstablishmentType.CAFE),
    ]);
    for (const p of paths) {
      expect(p.props).toMatchObject({
        stroke: colorTokens.base.brandGreen[500],
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        fill: 'none',
      });
    }
  });

  it('lays the cream ground under the icon, name and type', () => {
    const view = renderCover();
    expect(flat(view.getByTestId('offer-cover').props['style'])).toMatchObject({
      backgroundColor: colorTokens.base.cream[500],
      width: '100%',
      height: '100%',
    });
    expect(view.getByTestId('offer-cover-name')).toHaveTextContent('Boulangerie Amel');
    expect(view.getByTestId('offer-cover-type')).toHaveTextContent(en.establishmentTypes.bakery);
  });

  it('sets the name in Comfortaa (coverName) in primary-500, at most two lines', () => {
    const name = renderCover().getByTestId('offer-cover-name');
    expect(name.props['numberOfLines']).toBe(2);
    expect(flat(name.props['style'])).toMatchObject({
      fontSize: typographyTokens.styles.role.coverName.fontSize,
      color: colorTokens.base.primary[500],
      textAlign: 'center',
    });
  });

  it('sets the type in handwriting (coverTypeHand) in brand green in a Latin language', () => {
    const type = renderCover().getByTestId('offer-cover-type');
    expect(flat(type.props['style'])).toMatchObject({
      fontSize: typographyTokens.styles.role.coverTypeHand.fontSize,
      color: colorTokens.base.brandGreen[500],
    });
  });

  it('sets the type in the body face (coverTypeBody), never Caveat, in Arabic (RTL)', async () => {
    await i18n.changeLanguage('ar');
    setAppDirection('rtl');
    const view = renderCover({ name: 'مخبزة أمل' });
    const type = flat(view.getByTestId('offer-cover-type').props['style']);
    expect(type).toMatchObject({
      fontSize: typographyTokens.styles.role.coverTypeBody.fontSize,
      color: colorTokens.base.brandGreen[500],
    });
    expect(type['fontFamily']).not.toBe('Caveat-SemiBold');
    expect(view.getByTestId('offer-cover-type')).toHaveTextContent(ar.establishmentTypes.bakery);
    expect(view.getByTestId('offer-cover-name')).toHaveTextContent('مخبزة أمل');
    // Centred, so nothing in it mirrors.
    expect(flat(view.getByTestId('offer-cover').props['style'])).toMatchObject({
      alignItems: 'center',
    });
  });

  it('is one image named by the shop', () => {
    const cover = renderCover().getByTestId('offer-cover');
    expect(cover.props).toMatchObject({
      accessible: true,
      accessibilityRole: 'image',
      accessibilityLabel: 'Boulangerie Amel',
    });
  });

  it('is named by its type when the shop has no name, and draws no empty name line', () => {
    const view = renderCover({ name: '' });
    expect(view.getByTestId('offer-cover').props['accessibilityLabel']).toBe(
      en.establishmentTypes.bakery,
    );
    expect(view.queryByTestId('offer-cover-name')).toBeNull();
  });

  it('is hidden from the reader when decorative (inside an already labelled card)', () => {
    const cover = renderCover({ decorative: true }).getByTestId('offer-cover', {
      includeHiddenElements: true,
    });
    expect(cover.props).toMatchObject({
      accessible: false,
      accessibilityElementsHidden: true,
      importantForAccessibility: 'no-hide-descendants',
    });
    expect(cover.props['accessibilityLabel']).toBeUndefined();
  });

  it('draws the icon alone, at half its box, when compact', () => {
    const view = renderCover({ size: 'compact' });
    expect(view.queryByTestId('offer-cover-name')).toBeNull();
    expect(view.queryByTestId('offer-cover-type')).toBeNull();
    expect(view.getByTestId('offer-cover-icon').props).toMatchObject({
      width: '50%',
      height: '50%',
    });
    expect(view.getByTestId('offer-cover').props['accessibilityLabel']).toBe('Boulangerie Amel');
  });
});

describe('the shop type labels', () => {
  // Every member of the enum, at run time: a type with no label in a locale
  // would render as its raw key on the cover.
  describe.each([
    ['en', en],
    ['fr', fr],
    ['ar', ar],
  ] as const)('in %s', (_locale, bundle) => {
    it.each(Object.values(EstablishmentType))('names %s', type => {
      const key = ESTABLISHMENT_TYPE_LABEL_KEY[type];
      const [namespace, leaf] = key.split('.') as ['establishmentTypes', string];
      const label = (bundle[namespace] as Record<string, unknown>)[leaf];
      expect(typeof label).toBe('string');
      expect((label as string).length).toBeGreaterThan(0);
    });
  });
});
