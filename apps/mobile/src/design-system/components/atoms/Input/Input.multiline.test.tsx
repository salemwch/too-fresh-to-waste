/**
 * A multi-line Input is a textarea (DESIGN.md §5.1, §13.2: min 80px), not a
 * one-line field that happens to wrap.
 *
 * The defect this guards: the frame kept the one-line field's fixed 44px
 * height, clipped its children and centred them. Report Problem asks for an
 * 80px text box, so 18px came off its top: the first line of what the person
 * typed was hidden while the second and third showed (seen on release 97).
 *
 * Jest has no layout engine, so these assert the geometry contract on the
 * rendered styles: a frame that clips must be at least as tall as the text box
 * it holds, and a multi-line text box starts at the top.
 */

import { render, screen } from '@testing-library/react-native';
import React from 'react';
import { StyleSheet } from 'react-native';

import { ThemeProvider } from '../../../providers';

import { Input } from './Input';

import type { ReactTestInstance } from 'react-test-renderer';
import type { TextStyle, ViewStyle } from 'react-native';

type Size = 'xs' | 'sm' | 'md' | 'lg' | 'xl';
const SIZES: readonly Size[] = ['xs', 'sm', 'md', 'lg', 'xl'];

/** DESIGN.md §5.1: Textarea `md` is min 80px. */
const TEXTAREA_MIN_HEIGHT = 80;

const renderInput = (props: React.ComponentProps<typeof Input>) =>
  render(
    <ThemeProvider>
      <Input testID='field' {...props} />
    </ThemeProvider>,
  );

// A host component's type is its name string; ElementType does not list RN's.
const isHostView = (node: ReactTestInstance) => (node.type as unknown) === 'View';

// A missing style must fail the test, not read as "no height".

/** The host View that frames the TextInput (border, background, clipping). */
const frameOf = (input: ReactTestInstance) => {
  let node = input.parent;
  while (node !== null && !isHostView(node)) node = node.parent;
  if (node === null) throw new Error('TextInput has no host View around it');
  const style = StyleSheet.flatten<ViewStyle>(node.props['style']);
  if (style == null) throw new Error('The frame has no style');
  return style;
};

const boxOf = (input: ReactTestInstance) => {
  const style = StyleSheet.flatten<TextStyle>(input.props['style']);
  if (style == null) throw new Error('The TextInput has no style');
  return style;
};

describe('Input - multi-line (textarea)', () => {
  it.each(SIZES)(
    'never cuts off the first line: a clipping frame is at least as tall as the text box (%s)',
    size => {
      // Report Problem's own text box height, the case that shipped broken.
      renderInput({ multiline: true, size, inputStyle: { minHeight: TEXTAREA_MIN_HEIGHT } });
      const input = screen.getByTestId('field');
      const frame = frameOf(input);
      const box = boxOf(input);

      if (frame.overflow === 'hidden' && typeof frame.height === 'number') {
        expect(frame.height).toBeGreaterThanOrEqual(Number(box.minHeight ?? 0));
      }
      expect(frame.alignItems).not.toBe('center');
    },
  );

  it('is a textarea: at least 80px, growing with the text instead of a fixed height', () => {
    renderInput({ multiline: true });
    const input = screen.getByTestId('field');
    const frame = frameOf(input);
    const box = boxOf(input);

    expect(frame.height).toBeUndefined();
    expect(frame.maxHeight).toBeUndefined();
    expect(frame.minHeight).toBe(TEXTAREA_MIN_HEIGHT);
    expect(box.height).toBeUndefined();
  });

  it('starts the text at the top of the box', () => {
    renderInput({ multiline: true });

    expect(boxOf(screen.getByTestId('field')).textAlignVertical).toBe('top');
  });

  it('leaves a one-line field exactly as it was: 44px, centred', () => {
    renderInput({});
    const input = screen.getByTestId('field');
    const frame = frameOf(input);
    const box = boxOf(input);

    expect(frame.height).toBe(44);
    expect(frame.alignItems).toBe('center');
    expect(box.height).toBe('100%');
    expect(box.textAlignVertical).toBe('center');
  });
});
