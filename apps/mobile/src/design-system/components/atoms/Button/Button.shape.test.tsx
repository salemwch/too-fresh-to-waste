/**
 * Button / MorphingButton `shape` (DESIGN.md §19-E40).
 *
 * 'pill' rounds both ends fully on the auth sheet. The default must stay the
 * system radius everywhere else, so a pill cannot leak into other screens.
 */

import { render } from '@testing-library/react-native';
import React from 'react';
import { StyleSheet } from 'react-native';

import { ThemeProvider } from '../../../providers';
import { spacingTokens } from '../../../tokens/spacing';
import { MorphingButton } from '../../molecules/MorphingButton/MorphingButton';
import { Button } from './Button';

const radiusOf = (style: unknown): unknown =>
  (StyleSheet.flatten(style as never) as { borderRadius?: number } | undefined)?.borderRadius;

/** Every borderRadius painted inside the element with this testID. */
const radiiUnder = (view: ReturnType<typeof render>, testID: string): unknown[] => {
  const root = view.getByTestId(testID);
  return [root, ...root.findAll(() => true)]
    .map(node => radiusOf(node.props['style']))
    .filter(r => r !== undefined);
};

const wrap = (node: React.ReactElement) => render(<ThemeProvider>{node}</ThemeProvider>);

describe('Button shape', () => {
  it('rounds both ends fully with shape="pill"', () => {
    const view = wrap(
      <Button shape='pill' testID='b'>
        Sign Up
      </Button>,
    );
    expect(radiiUnder(view, 'b')).toContain(spacingTokens.radius.full);
  });

  it('keeps the system radius by default', () => {
    const view = wrap(<Button testID='b'>Sign Up</Button>);
    const radii = radiiUnder(view, 'b');
    expect(radii).toContain(spacingTokens.radius.md);
    expect(radii).not.toContain(spacingTokens.radius.full);
  });
});

describe('MorphingButton shape', () => {
  const props = {
    label: 'Sign In',
    successLabel: 'Welcome!',
    loading: false,
    success: false,
    onPress: jest.fn(),
  };

  it('rounds both ends fully with shape="pill" (half its height)', () => {
    const pill = radiiUnder(wrap(<MorphingButton {...props} shape='pill' testID='m' />), 'm');
    const square = radiiUnder(wrap(<MorphingButton {...props} testID='m' />), 'm');
    // The pill radius is half the button height, larger than the default 16.
    expect(Math.max(...(pill as number[]))).toBeGreaterThan(
      Math.max(...(square as number[]).filter(r => r <= 16)),
    );
    expect(square).toContain(16);
  });
});
