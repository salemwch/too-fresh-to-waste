/**
 * Builds `assets/fonts/noto-sans-arabic-700.ttf`, the face the Arabic Open
 * Graph image is drawn with (`src/app/[locale]/opengraph-image.tsx`).
 *
 * Source: the upstream Noto Sans Arabic Bold master the mobile app keeps
 * (`apps/mobile/assets-src/fonts/`, see its README). It cannot be used as is.
 * next/og's opentype.js parses the whole file, GSUB lookup type 5 format 3
 * included, but it throws when it shapes an Arabic word through `rlig`:
 * `applyArabicRequireLigatures` asks the lookup dispatch for a substitution
 * function, and a contextual substitution (type 5, format 3) falls through to
 * its default case - "lookupType: 5 - substFormat: 3 is not yet supported"
 * (node_modules/next/dist/compiled/@vercel/og/index.node.js, `applyFeaturesToContexts`
 * ~10555 and the dispatch's `default:` ~10036, next 16, 2026-11-03). The master
 * keeps such a lookup under `rlig`, so every Arabic word failed the image.
 *
 * Satori applies only isol / init / medi / fina (the joining forms), `rlig`,
 * and `liga` (Latin words); it reads no other GSUB feature. The subset keeps
 * those, less `rlig`. The cost is the required lam-alef ligature, which
 * `opengraph-image.test.ts` keeps out of the Arabic card's copy; the same test
 * fails if a font with `rlig` is shipped.
 *
 * Characters kept (as far as the master maps them), so a copy change needs no
 * rebuild: Basic Latin (the brand name, digits), Latin-1 (NBSP, « », é),
 * General Punctuation (dashes, quotes, ellipsis, ZWJ / ZWNJ, RLM / LRM), the
 * Arabic block and the Arabic presentation forms A and B.
 *
 * Deterministic: the same master gives the same bytes.
 *
 *   pnpm --filter @foodwaste/web fonts:og
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import subsetFont from 'subset-font';

const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const MASTER = join(webRoot, '../mobile/assets-src/fonts/NotoSansArabic-Bold.ttf');
const OUTPUT = join(webRoot, 'assets/fonts/noto-sans-arabic-700.ttf');

/** Every GSUB feature satori applies, except `rlig`, whose lookup crashes it. */
const KEEP_FEATURES = ['isol', 'init', 'medi', 'fina', 'liga'];

/** Inclusive code point ranges. */
const RANGES = [
  [0x0020, 0x007e], // Basic Latin
  [0x00a0, 0x00ff], // Latin-1 Supplement
  [0x2000, 0x206f], // General Punctuation
  [0x0600, 0x06ff], // Arabic
  [0xfb50, 0xfdff], // Arabic Presentation Forms-A
  [0xfe70, 0xfeff], // Arabic Presentation Forms-B
];

const codepoints = [];
for (const [first, last] of RANGES) {
  for (let cp = first; cp <= last; cp++) codepoints.push(cp);
}

const subset = await subsetFont(readFileSync(MASTER), String.fromCodePoint(...codepoints), {
  targetFormat: 'truetype',
  keepFeatures: KEEP_FEATURES,
});
writeFileSync(OUTPUT, subset);
console.log(`wrote ${OUTPUT} (${subset.length} bytes)`);
