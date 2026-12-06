/**
 * The bundled faces (DESIGN.md §3.1) and the rules that keep them right on
 * Android, where a face is a file named after its `fontFamily`:
 *
 *   - a name with no file falls back to Roboto silently, so every name a style
 *     uses must have its `.ttf`;
 *   - the file carries the weight, so no style sets `fontWeight` beside one (at
 *     700 Android looks for `<name>_bold.ttf`; from Android 9 a heavier weight
 *     is drawn as a fake bold);
 *   - Comfortaa only at 20px and up; every number in tabular figures.
 */

import { readdirSync } from 'fs';
import { join } from 'path';

import type { TextStyle } from 'react-native';

type Typography = typeof import('../typography');

const FONTS_DIR = join(__dirname, '../../../../android/app/src/main/assets/fonts');

/** The tokens as Android builds them (they read `Platform.OS` at load). */
function tokensOn(os: 'android' | 'ios'): Typography {
  let tokens: Typography | undefined;
  jest.isolateModules(() => {
    jest.doMock('react-native', () => ({
      Platform: {
        OS: os,
        select: (spec: Record<string, unknown>) => spec[os] ?? spec['default'],
      },
    }));
    tokens = jest.requireActual<Typography>('../typography');
  });
  if (tokens === undefined) throw new Error('tokens not loaded');
  return tokens;
}

afterEach(() => {
  jest.dontMock('react-native');
});

/** Every text style in the token tree, with its path for the failure message. */
function stylesIn(node: unknown, path = 'styles'): Array<[string, TextStyle]> {
  if (node == null || typeof node !== 'object') return [];
  if ('fontSize' in node) return [[path, node as TextStyle]];
  return Object.entries(node).flatMap(([key, child]) => stylesIn(child, `${path}.${key}`));
}

const android = tokensOn('android');
const androidStyles = stylesIn(android.typographyTokens.styles);
const BUNDLED: readonly string[] = [
  ...Object.values(android.BUNDLED_FACES.latin),
  ...Object.values(android.BUNDLED_FACES.arabic),
  android.BUNDLED_FACES.heading,
  android.BUNDLED_FACES.hand,
];
const bundled = (family: TextStyle['fontFamily']): boolean =>
  typeof family === 'string' && BUNDLED.includes(family);

describe('bundled faces on Android', () => {
  it('finds the styles it checks, so a broken walk cannot pass', () => {
    expect(androidStyles.length).toBeGreaterThan(20);
  });

  it('has a .ttf for every face a style or the Arabic swap can name', () => {
    // Exact names: Windows matches files case-insensitively, Android does not.
    const files = readdirSync(FONTS_DIR);
    const named = new Set<string>();
    for (const [, style] of androidStyles) {
      if (bundled(style.fontFamily)) named.add(String(style.fontFamily));
    }
    for (const family of [...named]) {
      const arabic = android.arabicFaceOf(family);
      if (arabic !== undefined) named.add(arabic);
    }

    expect(named.size).toBeGreaterThanOrEqual(8);
    for (const family of named) {
      expect(files).toContain(`${family}.ttf`);
    }
  });

  it('never sets a fontWeight beside a bundled face', () => {
    const offenders = androidStyles
      .filter(([, style]) => bundled(style.fontFamily) && style.fontWeight !== undefined)
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });

  it('keeps Comfortaa to 20px and up, but for the automatic cover name (§13.18)', () => {
    const small = androidStyles
      .filter(
        ([, style]) =>
          style.fontFamily === android.BUNDLED_FACES.heading && (style.fontSize ?? 0) < 20,
      )
      .map(([path]) => path);
    expect(small).toEqual(['styles.role.coverName']);
  });

  it('keeps Caveat to the automatic cover type label (§13.18)', () => {
    const hand = androidStyles
      .filter(([, style]) => style.fontFamily === android.BUNDLED_FACES.hand)
      .map(([path]) => path);
    expect(hand).toEqual(['styles.role.coverTypeHand']);
  });

  it('sets screen and section titles in Comfortaa, card titles and body in Inter', () => {
    const { role, body } = android.typographyTokens.styles;
    expect(role.screenTitle.fontFamily).toBe('Comfortaa-Bold');
    expect(role.sectionTitle.fontFamily).toBe('Comfortaa-Bold');
    expect(role.cardTitle.fontFamily).toBe('Inter-SemiBold');
    expect(body.medium.fontFamily).toBe('Inter-Regular');
    expect(role.price.fontFamily).toBe('Inter-Bold');
  });

  it.each(['price', 'priceLarge', 'priceOriginal', 'number', 'stat'] as const)(
    'sets the %s role in tabular figures',
    role => {
      expect(android.typographyTokens.styles.role[role].fontVariant).toEqual(['tabular-nums']);
    },
  );
});

describe('arabicFaceOf', () => {
  it.each([
    ['Inter-Regular', 'NotoSansArabic-Regular'],
    ['Inter-Medium', 'NotoSansArabic-Medium'],
    ['Inter-SemiBold', 'NotoSansArabic-SemiBold'],
    ['Inter-Bold', 'NotoSansArabic-Bold'],
    // Comfortaa has no Arabic letters; Arabic titles take the bold Arabic face.
    ['Comfortaa-Bold', 'NotoSansArabic-Bold'],
    // Caveat has no Arabic letters either.
    ['Caveat-SemiBold', 'NotoSansArabic-SemiBold'],
  ])('swaps %s for %s', (latin, arabic) => {
    expect(android.arabicFaceOf(latin)).toBe(arabic);
  });

  it('leaves a face that is not bundled as it is', () => {
    expect(android.arabicFaceOf('monospace')).toBe('monospace');
    expect(android.arabicFaceOf('NotoSansArabic-Bold')).toBe('NotoSansArabic-Bold');
  });

  it('answers nothing for no family (iOS, the system face)', () => {
    expect(android.arabicFaceOf(undefined)).toBeUndefined();
  });
});

describe('on iOS (faces not registered yet)', () => {
  const ios = tokensOn('ios');

  it('names no bundled face, so iOS never asks for a font it does not have', () => {
    const named = stylesIn(ios.typographyTokens.styles).filter(([, style]) =>
      bundled(style.fontFamily),
    );
    expect(named).toEqual([]);
  });

  it.each([
    ['regular', '400'],
    ['medium', '500'],
    ['semibold', '600'],
    ['bold', '700'],
  ] as const)('keeps the %s weight on the system face', (weight, value) => {
    expect(ios.face(weight)).toEqual({ fontWeight: value });
  });
});
