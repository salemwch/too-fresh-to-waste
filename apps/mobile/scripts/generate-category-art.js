#!/usr/bin/env node
/**
 * Regenerates category artwork from its master in
 * `src/assets/images/categories/_source/`, for the art whose drawing reached
 * past the Home rail's white blob.
 *
 * Why this exists: the pastry slice and the hotel were exported filling their
 * whole canvas (pastry 97% x 100%), so their corners crossed the blob's curved
 * edge, where bakery and supermarket keep a 10-13% margin. The master is
 * trimmed to its drawing, scaled so its longer side is `fill` of the 60dp
 * artwork box, centred, and emitted at @1x..@4x like `optimize-assets.js`.
 *
 * `fill` is the only tuning knob; `categoryArtworkFit.test.ts` is what proves
 * a value works (no drawn pixel outside the blob, with a stroke's margin).
 *
 * Usage: pnpm --filter @foodwaste/mobile assets:categories
 */
const sharp = require('sharp');
const fs = require('fs');
const path = require('path');

const DIR = path.resolve(__dirname, '..', 'src/assets/images/categories');
const SRC_DIR = path.join(DIR, '_source');

/** The artwork box, in dp: `ICON_SIZE` in `categoryBlob.ts`. */
const BOX = 60;

const JOBS = [
  { src: 'pastry.png', out: 'pastry', fill: 0.84 },
  { src: 'hotel.png', out: 'hotel', fill: 0.8 },
];

const SCALES = [
  { s: 1, suffix: '' },
  { s: 1.5, suffix: '@1.5x' },
  { s: 2, suffix: '@2x' },
  { s: 3, suffix: '@3x' },
  { s: 4, suffix: '@4x' },
];

const WEBP = { quality: 82, effort: 6, alphaQuality: 90 };

async function main() {
  for (const job of JOBS) {
    const { data: drawing, info } = await sharp(path.join(SRC_DIR, job.src))
      .trim()
      .png()
      .toBuffer({ resolveWithObject: true });
    console.log(`\n${job.src}  drawing ${info.width}x${info.height}, fill ${job.fill}`);

    for (const { s, suffix } of SCALES) {
      const canvas = Math.round(BOX * s);
      const longest = Math.round(canvas * job.fill);
      const resized = await sharp(drawing)
        .resize(longest, longest, { fit: 'inside', kernel: 'lanczos3' })
        .toBuffer({ resolveWithObject: true });
      const left = Math.round((canvas - resized.info.width) / 2);
      const top = Math.round((canvas - resized.info.height) / 2);
      const dest = path.join(DIR, `${job.out}${suffix}.webp`);
      await sharp({
        create: {
          width: canvas,
          height: canvas,
          channels: 4,
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        },
      })
        .composite([{ input: resized.data, left, top }])
        .webp(WEBP)
        .toFile(dest);
      console.log(
        `  ${(suffix || '@1x').padEnd(6)} ${String(fs.statSync(dest).size).padStart(7)} B`,
      );
    }
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
