/**
 * Every category artwork stays inside the Home rail's white blob.
 *
 * Production, 2026-11-07: the pastry slice's corners crossed the blob's edge
 * (1.17% of its drawn pixels outside), and the hotel's too. Both were exported
 * filling their whole canvas. This places each @4x raster in its 60dp box,
 * centred in the 88dp blob as the rail paints it, and requires every drawn
 * pixel inside the outline shrunk by half the selected stroke - so the art
 * clears the edge in either state, not merely touches it.
 *
 * The vector artwork (wholesaler, other) is drawn by its own SVG and is not
 * checked here.
 */
import fs from 'fs';
import path from 'path';

import sharp from 'sharp';

import { BLOB_SIZE, ICON_SIZE, isInsideBlob } from '../categoryBlob';

const DIR = path.resolve(__dirname, '../../../../assets/images/categories');
/** Half the selected stroke (4 of 100 viewBox units), as an outline scale. */
const STROKE_MARGIN = 0.95;
/** A pixel this transparent is antialiasing, not drawing. */
const DRAWN_ALPHA = 32;

const ARTWORK = fs
  .readdirSync(DIR)
  .filter(name => name.endsWith('@4x.webp'))
  .sort();

/** Which pixels of a size x size artwork fall inside the blob, computed once per size and inset. */
const masks = new Map<string, Uint8Array>();
function blobMask(size: number, inset: number): Uint8Array {
  const key = `${size}:${inset}`;
  const cached = masks.get(key);
  if (cached) return cached;
  const offset = (BLOB_SIZE - ICON_SIZE) / 2;
  const mask = new Uint8Array(size * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const px = offset + ((x + 0.5) * ICON_SIZE) / size;
      const py = offset + ((y + 0.5) * ICON_SIZE) / size;
      mask[y * size + x] = isInsideBlob(px, py, inset) ? 1 : 0;
    }
  }
  masks.set(key, mask);
  return mask;
}

async function pixelsOutside(file: string, inset: number): Promise<number> {
  const { data, info } = await sharp(path.join(DIR, file))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  // Square by construction: every artwork is exported into its square 60dp box.
  expect(info.width).toBe(info.height);
  const mask = blobMask(info.width, inset);
  let outside = 0;
  for (let i = 0; i < info.width * info.height; i += 1) {
    if ((data[i * 4 + 3] ?? 0) > DRAWN_ALPHA && mask[i] === 0) outside += 1;
  }
  return outside;
}

describe('category artwork inside the blob', () => {
  it('finds the raster artwork it checks', () => {
    expect(ARTWORK).toEqual(
      expect.arrayContaining(['bakery@4x.webp', 'pastry@4x.webp', 'hotel@4x.webp']),
    );
  });

  it.each(ARTWORK)('%s: no drawn pixel crosses the outline', async file => {
    expect(await pixelsOutside(file, 1)).toBe(0);
  });

  it.each(['pastry@4x.webp', 'hotel@4x.webp'])(
    '%s (regenerated from its master) clears the edge by half the selected stroke',
    async file => {
      expect(await pixelsOutside(file, STROKE_MARGIN)).toBe(0);
    },
  );

  it('the outline test sees a pixel at the edge as outside', () => {
    // The blob's top sits ~3px below the tile's top edge, at its centre.
    expect(isInsideBlob(BLOB_SIZE / 2, 1)).toBe(false);
    expect(isInsideBlob(BLOB_SIZE / 2, BLOB_SIZE / 2)).toBe(true);
  });
});
