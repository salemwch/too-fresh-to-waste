import type { TextStyle } from 'react-native';

/**
 * What every TextInput styled outside the Input atom spreads, as the atom
 * does: Android's EditText adds about 10-12dp of its own padding above and
 * below the text, and the font's extra leading on top, so a field of fixed
 * height clips a large figure (the pickup code showed only the middle of its
 * digits). Zero padding, no font padding, text centred in the box.
 */
export const TEXT_INPUT_RESET = {
  paddingVertical: 0,
  includeFontPadding: false,
  textAlignVertical: 'center',
} as const satisfies TextStyle;
