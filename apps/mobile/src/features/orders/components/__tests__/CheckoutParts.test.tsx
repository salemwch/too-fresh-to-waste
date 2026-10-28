/**
 * Checkout's drawn parts (DESIGN.md §19-E34 revised, §19-E44): the art is
 * decoration a screen reader skips, the scooter faces the reading direction,
 * and a payment row pops only when the user can actually choose it.
 */

import { render as rtlRender, screen } from '@testing-library/react-native';
import React from 'react';
import { Animated, StyleSheet } from 'react-native';

import { ThemeProvider } from '@/design-system/providers';

import { CheckoutArt } from '../CheckoutArt';
import { CheckoutChoiceTile } from '../CheckoutChoiceTile';
import { CheckoutPaymentRow } from '../CheckoutPaymentRow';

import type { ReactTestInstance } from 'react-test-renderer';

const render = (ui: React.ReactElement) => rtlRender(ui, { wrapper: ThemeProvider });

/** Hidden from screen readers, so the default queries skip it. */
const HIDDEN = { includeHiddenElements: true } as const;

/** The scaleX on the nearest view above the drawing that transforms it. */
const scaleXAbove = (artTestID: string): number | undefined => {
  let node: ReactTestInstance | null = screen.getByTestId(artTestID, HIDDEN).parent;
  while (node !== null) {
    const transform = StyleSheet.flatten(node.props['style'])?.transform as
      ReadonlyArray<Record<string, unknown>> | undefined;
    if (transform !== undefined) {
      return transform.find(t => 'scaleX' in t)?.['scaleX'] as number | undefined;
    }
    node = node.parent;
  }
  return undefined;
};

const tile = (rtl: boolean) => (
  <CheckoutChoiceTile
    testID='tile'
    art='scooter'
    label='Delivery'
    detail='To your door'
    selected={false}
    onPress={jest.fn()}
    accessibilityHint='hint'
    reduceMotion={false}
    rtl={rtl}
  />
);

describe('CheckoutArt', () => {
  it('is hidden from screen readers on both platforms', () => {
    render(<CheckoutArt name='bag' size={44} />);

    const art = screen.getByTestId('checkout-art-bag', HIDDEN);
    // The default query, as a screen reader sees it: not there.
    expect(screen.queryByTestId('checkout-art-bag')).toBeNull();
    expect(art.props['accessibilityElementsHidden']).toBe(true);
    expect(art.props['importantForAccessibility']).toBe('no-hide-descendants');
  });
});

describe('CheckoutChoiceTile', () => {
  it('drives the scooter right in a left-to-right layout', () => {
    render(tile(false));
    expect(scaleXAbove('checkout-art-scooter')).toBe(1);
  });

  it('turns the scooter round in Arabic, so it drives the reading direction', () => {
    render(tile(true));
    expect(scaleXAbove('checkout-art-scooter')).toBe(-1);
  });
});

describe('CheckoutPaymentRow', () => {
  let parallel: jest.SpyInstance;

  beforeEach(() => {
    parallel = jest
      .spyOn(Animated, 'parallel')
      .mockImplementation(() => ({ start: jest.fn(), stop: jest.fn(), reset: jest.fn() }));
  });

  afterEach(() => {
    parallel.mockRestore();
  });

  const row = (selected: boolean, onPress?: () => void) => (
    <CheckoutPaymentRow
      testID='row'
      art='cash'
      title='Cash at pickup'
      detail='You pay the shop directly'
      selected={selected}
      accessibilityHint='hint'
      reduceMotion={false}
      {...(onPress ? { onPress } : {})}
    />
  );

  it('pops when the user chooses it', () => {
    const onPress = jest.fn();
    const { rerender } = render(row(false, onPress));
    rerender(row(true, onPress));
    expect(parallel).toHaveBeenCalledTimes(1);
  });

  it('does not pop when it becomes the only way to pay, which nobody chose', () => {
    // Online payment withdrawn by the server: cash is now chosen, untapped.
    const { rerender } = render(row(false, jest.fn()));
    rerender(row(true));
    expect(parallel).not.toHaveBeenCalled();
  });
});
