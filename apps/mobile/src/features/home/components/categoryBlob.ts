/**
 * The category tile's blob: its outline, its size and the artwork box inside
 * it. One module so the rail draws the shape and `categoryArtworkFit.test.ts`
 * checks the artwork against the very same outline.
 */

/**
 * The blob outline, on a 100x100 viewBox rendered into a -4..104 one so the
 * selected stroke is not clipped where the path runs to the edge.
 *
 * Generated from six radii (50, 46, 48, 43, 47, 49) sampled at even angles and
 * smoothed with Catmull-Rom, so the curve is continuous and there are no
 * corners where segments meet. That spread - roughly ±7% - is the setting that
 * reads as organic rather than as a circle: eight sample points at ±5% smoothed
 * back into a circle, and five points at ±15% produced teardrops.
 *
 * One shared path for every category on purpose: eight different blobs would
 * read as eight unrelated stickers rather than one row of controls.
 */
export const BLOB_PATH =
  'M50.0 0.0C61.9 -0.1 78.2 11.2 86.0 21.3C93.8 31.4 99.7 49.4 96.8 60.7C93.9 71.9 79.9 83.5 68.7 88.7C57.5 94.0 40.7 97.0 29.6 92.3C18.5 87.7 4.7 72.6 2.2 60.9C-0.2 49.2 6.9 32.1 14.8 21.9C22.8 11.8 38.1 0.1 50.0 0.0Z';

/** The viewBox the path is drawn into: 4 units of room on every side. */
export const BLOB_VIEWBOX = { min: -4, size: 108 } as const;

/** Blob 88px, artwork 60px, centred - the artwork box fills 68% of the shape. */
export const BLOB_SIZE = 88;
export const ICON_SIZE = 60;

type Point = readonly [number, number];

/** The outline as a polygon in viewBox units, each cubic sampled 50 times. */
function outline(path: string): Point[] {
  const nums = (path.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
  let x0 = nums[0] ?? 0;
  let y0 = nums[1] ?? 0;
  const points: Point[] = [];
  for (let i = 2; i + 5 < nums.length; i += 6) {
    const [x1 = 0, y1 = 0, x2 = 0, y2 = 0, x3 = 0, y3 = 0] = nums.slice(i, i + 6);
    for (let step = 0; step < 50; step += 1) {
      const t = step / 50;
      const u = 1 - t;
      points.push([
        u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
        u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
      ]);
    }
    x0 = x3;
    y0 = y3;
  }
  return points;
}

const BLOB_OUTLINE = outline(BLOB_PATH);

/**
 * Whether a point of the tile, in px from its top-left corner, lies inside the
 * blob. `inset` shrinks the outline toward its centre first (0.95 keeps a
 * margin about the width of half the selected stroke).
 */
export function isInsideBlob(px: number, py: number, inset = 1): boolean {
  const scale = BLOB_VIEWBOX.size / BLOB_SIZE;
  const x = 50 + (BLOB_VIEWBOX.min + px * scale - 50) / inset;
  const y = 50 + (BLOB_VIEWBOX.min + py * scale - 50) / inset;
  let inside = false;
  for (let i = 0, j = BLOB_OUTLINE.length - 1; i < BLOB_OUTLINE.length; j = i, i += 1) {
    const [xi, yi] = BLOB_OUTLINE[i] as Point;
    const [xj, yj] = BLOB_OUTLINE[j] as Point;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}
