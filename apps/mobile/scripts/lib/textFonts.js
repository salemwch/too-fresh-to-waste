/**
 * Which characters each bundled text font keeps - the single source of truth
 * for scripts/subset-text-fonts.js (generates the shipped fonts) and
 * src/__tests__/textFontSubset.test.ts (CI guard), so the two cannot drift.
 *
 * WHY
 * ---
 * The upstream Inter, Comfortaa and Noto Sans Arabic files cover Cyrillic,
 * Greek, Vietnamese, IPA, Urdu/Persian/African Arabic letters and hundreds of
 * Arabic presentation-form ligatures. The app is en / fr / ar (Tunisia). Those
 * glyphs were ~600 KB of every download (fonts sit in the base APK, so Play's
 * splits cannot drop them) for text the app never draws.
 *
 * A character outside the subset still renders: Android puts the system fonts
 * behind every custom Typeface (Typeface.CustomFallbackBuilder), so it falls
 * back to Roboto / Noto, never to a blank box. The cost is a different face for
 * that one character, so the subset keeps every script the app's own text and
 * its users' names realistically use.
 *
 * WHAT IS KEPT
 * ------------
 * Latin faces: Google Fonts' own "latin" subset, Latin Extended-A and -B (every
 * European Latin-script language), combining marks (decomposed input), and the
 * symbol blocks the UI draws (arrows, math, shapes, check marks, stars).
 * Arabic faces: the Arabic block (U+0600-06FF, including Tunisian ڤ and ڨ),
 * presentation forms B (what some keyboards still emit), the bidi controls the
 * ar locale file uses, ﷲ ﷺ ﷼, and the Latin the face carries for mixed text.
 * Both: every character in the app's own text (locale files, src/, the shared
 * package), whatever block it is in.
 *
 * All OpenType layout features are kept (subset-font's default), so Arabic
 * joining, ligatures, kerning and tabular figures (fontVariant: tabular-nums)
 * shape exactly as with the full font.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const APP_ROOT = path.resolve(__dirname, '../..');
const MASTER_DIR = path.join(APP_ROOT, 'assets-src/fonts');
const SHIPPED_DIR = path.join(APP_ROOT, 'android/app/src/main/assets/fonts');

/** Shipped face -> which script set it keeps. Keep in sync with design-system/tokens/typography.ts. */
const FACES = {
  'Inter-Regular.ttf': 'latin',
  'Inter-Medium.ttf': 'latin',
  'Inter-SemiBold.ttf': 'latin',
  'Inter-Bold.ttf': 'latin',
  'Comfortaa-Bold.ttf': 'latin',
  // The automatic offer cover's type label only (DESIGN.md §13.18).
  'Caveat-SemiBold.ttf': 'latin',
  'NotoSansArabic-Regular.ttf': 'arabic',
  'NotoSansArabic-Medium.ttf': 'arabic',
  'NotoSansArabic-SemiBold.ttf': 'arabic',
  'NotoSansArabic-Bold.ttf': 'arabic',
};

const range = (from, to = from) => {
  const out = [];
  for (let cp = from; cp <= to; cp++) out.push(cp);
  return out;
};

// https://fonts.googleapis.com/css2?family=Inter - the unicode-range of its "latin" block.
const GOOGLE_FONTS_LATIN = [
  ...range(0x0000, 0x00ff),
  0x0131,
  ...range(0x0152, 0x0153),
  ...range(0x02bb, 0x02bc),
  0x02c6,
  0x02da,
  0x02dc,
  0x0304,
  0x0308,
  0x0329,
  ...range(0x2000, 0x206f),
  0x20ac,
  0x2122,
  0x2191,
  0x2193,
  0x2212,
  0x2215,
  0xfeff,
  0xfffd,
];
const LATIN_EXTENDED_A_B = range(0x0100, 0x024f);
const COMBINING_MARKS = range(0x0300, 0x036f);
// Super/subscripts (CO₂), currency, letterlike, number forms, arrows, math,
// technical, shapes, symbols, dingbats - whatever the font itself has there.
const UI_SYMBOLS = [...range(0x2070, 0x209f), ...range(0x20a0, 0x20cf), ...range(0x2100, 0x2bff)];

const ARABIC = [
  ...range(0x0600, 0x06ff),
  ...range(0xfe70, 0xfeff), // presentation forms B
  ...range(0x200b, 0x200f), // ZWSP, ZWNJ, ZWJ, LRM, RLM
  ...range(0x2066, 0x2069), // bidi isolates (the ar locale file uses LRI / PDI)
  0xfdf2, // ﷲ
  0xfdfa, // ﷺ
  0xfdfc, // ﷼
];
const LATIN_IN_ARABIC_FACE = [
  ...range(0x0000, 0x017f),
  ...range(0x2000, 0x206f),
  ...COMBINING_MARKS,
];

const SCRIPT_RANGES = {
  latin: [...GOOGLE_FONTS_LATIN, ...LATIN_EXTENDED_A_B, ...COMBINING_MARKS, ...UI_SYMBOLS],
  arabic: [...ARABIC, ...LATIN_IN_ARABIC_FACE],
};

const TEXT_ROOTS = [
  path.join(APP_ROOT, 'src'),
  path.resolve(APP_ROOT, '../../packages/shared/src'),
];
const SKIP_DIR = /^(__tests__|__mocks__|node_modules)$/;
const TEXT_FILE = /\.(tsx?|json)$/;
const TEST_FILE = /\.(test|spec)\.tsx?$/;

function* textFiles(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIR.test(entry.name)) yield* textFiles(full);
    } else if (TEXT_FILE.test(entry.name) && !TEST_FILE.test(entry.name)) {
      yield full;
    }
  }
}

/** Every codepoint in the app's own text: locale files, src/ and the shared package (tests excluded). */
function scanAppCodepoints() {
  const seen = new Set();
  for (const root of TEXT_ROOTS) {
    for (const file of textFiles(root)) {
      for (const ch of fs.readFileSync(file, 'utf8')) seen.add(ch.codePointAt(0));
    }
  }
  return seen;
}

/** The codepoints a face is subset to: its script ranges plus all app text. */
function codepointsFor(face, appCodepoints = scanAppCodepoints()) {
  const script = FACES[face];
  if (!script)
    throw new Error(`Unknown face ${face} - add it to FACES in scripts/lib/textFonts.js`);
  return new Set([...SCRIPT_RANGES[script], ...appCodepoints]);
}

module.exports = { FACES, MASTER_DIR, SHIPPED_DIR, scanAppCodepoints, codepointsFor };
