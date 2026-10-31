import type { ReactTestInstance } from 'react-test-renderer';
import { StyleSheet, type TextStyle } from 'react-native';

/**
 * A code field (pickup code, one-time code) whose large figure cannot be
 * clipped on Android: no EditText padding, no font padding, text centred,
 * and, when it is one field for the whole code, a minimum height rather than
 * a fixed one so the box grows with the phone's font size. The pickup code
 * showed only the middle of its digits in a 48dp field (2026-10-31).
 */
export function expectUnclippedCodeField(
  input: ReactTestInstance,
  { growsWithFont }: { growsWithFont: boolean },
): void {
  const style: TextStyle =
    StyleSheet.flatten(input.props['style'] as TextStyle | TextStyle[]) ?? {};
  expect(style).toMatchObject({
    paddingVertical: 0,
    includeFontPadding: false,
    textAlignVertical: 'center',
  });
  if (growsWithFont) {
    expect(style.height).toBeUndefined();
    expect(typeof style.minHeight).toBe('number');
  }
}
