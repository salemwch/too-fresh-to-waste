#!/usr/bin/env node
/**
 * Generates the shipped text fonts (Inter, Comfortaa, Noto Sans Arabic) as
 * subsets of the full masters in assets-src/fonts/.
 *
 * The masters stay the source of truth; this writes
 * android/app/src/main/assets/fonts/<face>.ttf, the files Android resolves for
 * each fontFamily. What each face keeps, and why a character outside it still
 * renders, is in scripts/lib/textFonts.js (shared with the CI guard
 * src/__tests__/textFontSubset.test.ts).
 *
 * Subsetting is HarfBuzz (subset-font, the subsetter behind fonttools), with
 * every OpenType layout feature kept, so Arabic joining, ligatures, kerning and
 * tabular figures shape exactly as before.
 *
 * Usage: pnpm --filter @foodwaste/mobile assets:subset-text-fonts
 */
'use strict';

const fs = require('fs');
const path = require('path');
const subsetFont = require('subset-font');
const {
  FACES,
  MASTER_DIR,
  SHIPPED_DIR,
  scanAppCodepoints,
  codepointsFor,
} = require('./lib/textFonts');

async function main() {
  const appCodepoints = scanAppCodepoints();
  let before = 0;
  let after = 0;
  for (const face of Object.keys(FACES)) {
    const master = fs.readFileSync(path.join(MASTER_DIR, face));
    // Surrogate halves are not characters; String.fromCodePoint would emit them as lone units.
    const keep = [...codepointsFor(face, appCodepoints)].filter(cp => cp < 0xd800 || cp > 0xdfff);
    const subset = await subsetFont(master, String.fromCodePoint(...keep), {
      targetFormat: 'truetype',
    });
    fs.writeFileSync(path.join(SHIPPED_DIR, face), subset);
    before += master.length;
    after += subset.length;
    console.log(
      `${face.padEnd(28)} ${String(master.length).padStart(7)} B -> ${String(subset.length).padStart(7)} B`,
    );
  }
  console.log(
    `Total ${before} B -> ${after} B (${((1 - after / before) * 100).toFixed(1)}% smaller)`,
  );
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
