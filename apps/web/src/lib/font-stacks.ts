/**
 * The three font stacks every text style uses (DESIGN.md §3.1), built from the
 * families next/font generates and set on <html> as custom properties.
 *
 * Why built, not written: the browser picks a font per character, top to
 * bottom, and each next/font family is a web face followed by its size-matched
 * fallback (`local(Arial)`, which has Arabic glyphs). Written as
 * `var(--font-quicksand), var(--font-noto-arabic)`, the Arial fallback sits
 * before Noto Sans Arabic and catches Arabic. Until 2026-10-20 the faces'
 * `fallback` lists did the same with `system-ui`, and Arabic body text rendered
 * in Segoe UI on Windows. So the stack takes the web faces first, then their
 * fallbacks, then the generics.
 *
 * RTL pages put Noto Sans Arabic first, so shared glyphs (digits, punctuation,
 * quotes) come from the Arabic face. The annotation keeps Caveat first in both
 * directions: it has no Arabic glyphs, so Arabic falls to Aref Ruqaa.
 */

/** A next/font `style.fontFamily`: the web face, then its fallback faces. */
type GeneratedFamily = string;

export interface FontFamilies {
  quicksand: GeneratedFamily;
  comfortaa: GeneratedFamily;
  notoArabic: GeneratedFamily;
  caveat: GeneratedFamily;
  arefRuqaa: GeneratedFamily;
}

// A type, not an interface: it must fit React's CSSProperties, whose
// custom-property index signatures an interface cannot satisfy.
export type FontStacks = {
  '--font-sans-stack': string;
  '--font-heading-stack': string;
  '--font-annotation-stack': string;
};

/** `"'Quicksand', 'Quicksand Fallback'"` -> web face and fallback faces. */
function split(family: GeneratedFamily): { face: string; fallbacks: string[] } {
  const [face = '', ...fallbacks] = family
    .split(',')
    .map(part => part.trim())
    .filter(Boolean);
  return { face, fallbacks };
}

/** Web faces in order, then every fallback face in the same order, then the generics. */
function stack(families: GeneratedFamily[], generics: string[]): string {
  const parts = families.map(split);
  return [...parts.map(p => p.face), ...parts.flatMap(p => p.fallbacks), ...generics].join(', ');
}

export function buildFontStacks(families: FontFamilies, direction: 'ltr' | 'rtl'): FontStacks {
  const { quicksand, comfortaa, notoArabic, caveat, arefRuqaa } = families;
  const rtl = direction === 'rtl';
  const sansGenerics = ['system-ui', 'sans-serif'];
  return {
    '--font-sans-stack': stack(
      rtl ? [notoArabic, quicksand] : [quicksand, notoArabic],
      sansGenerics,
    ),
    '--font-heading-stack': stack(
      rtl ? [notoArabic, comfortaa] : [comfortaa, notoArabic],
      sansGenerics,
    ),
    '--font-annotation-stack': stack([caveat, arefRuqaa, notoArabic], ['cursive']),
  };
}
