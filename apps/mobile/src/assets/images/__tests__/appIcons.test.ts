/**
 * Every app icon and logo raster is generated from the brand leaf by
 * `pnpm --filter @foodwaste/mobile icons:generate`, which records the SVG's
 * hash and each output in `assets-src/app-icons.lock.json`. Before it, the
 * icons came from a generator website and drifted: after the logo was redrawn
 * (2026-11-01) every icon still showed the old leaf, the Android round icon was
 * the React Native robot, and the web maskable icons were the plain ones.
 *
 * This fails when the SVG changes without a rerun, when an output is replaced
 * by hand (a website download), or when a platform slot has no output.
 */
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';

const MOBILE = join(__dirname, '..', '..', '..', '..');
const REPO = join(MOBILE, '..', '..');
const RES = join(MOBILE, 'android', 'app', 'src', 'main', 'res');

interface Lock {
  source: Record<string, string>;
  outputs: Record<string, { size?: string; sha256: string }>;
}
const lock = JSON.parse(
  readFileSync(join(MOBILE, 'assets-src', 'app-icons.lock.json'), 'utf8'),
) as Lock;
const sha256 = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');
/** PNG pixel size from its IHDR, as `WxH`. */
const pngSize = (png: Buffer): string => `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`;

const DENSITIES = [
  ['mdpi', 1],
  ['hdpi', 1.5],
  ['xhdpi', 2],
  ['xxhdpi', 3],
  ['xxxhdpi', 4],
] as const;
const MOBILE_REL = 'apps/mobile';
const RES_REL = `${MOBILE_REL}/android/app/src/main/res`;

describe('app icons are generated from the brand leaf', () => {
  it.each(Object.keys(lock.source))('%s has not changed since the icons were generated', name => {
    const svg = readFileSync(join(__dirname, '..', name), 'utf8').replace(/\r\n/gu, '\n');
    expect(sha256(svg)).toBe(lock.source[name]);
  });

  it.each(Object.entries(lock.outputs))('%s is the generated file', (file, expected) => {
    const data = readFileSync(join(REPO, file));
    expect(sha256(data)).toBe(expected.sha256);
    if (expected.size) expect(pngSize(data)).toBe(expected.size);
  });

  it.each(DENSITIES)('Android %s has every launcher layer at its size', (dpi, scale) => {
    const layer = `${108 * scale}x${108 * scale}`;
    const legacy = `${48 * scale}x${48 * scale}`;
    const dir = `${RES_REL}/mipmap-${dpi}`;
    expect({
      foreground: lock.outputs[`${dir}/ic_launcher_foreground.png`]?.size,
      background: lock.outputs[`${dir}/ic_launcher_background.png`]?.size,
      monochrome: lock.outputs[`${dir}/ic_launcher_monochrome.png`]?.size,
      legacy: lock.outputs[`${dir}/ic_launcher.png`]?.size,
      round: lock.outputs[`${dir}/ic_launcher_round.png`]?.size,
    }).toEqual({ foreground: layer, background: layer, monochrome: layer, legacy, round: legacy });
  });

  it('the round icon is the same adaptive icon on Android 8+', () => {
    const manifest = readFileSync(join(RES, '..', 'AndroidManifest.xml'), 'utf8');
    expect(manifest).toContain('android:roundIcon="@mipmap/ic_launcher_round"');
    const square = readFileSync(join(RES, 'mipmap-anydpi-v26', 'ic_launcher.xml'), 'utf8');
    const round = readFileSync(join(RES, 'mipmap-anydpi-v26', 'ic_launcher_round.xml'), 'utf8');
    expect(round).toBe(square);
  });

  it('the iOS app icon is generated, 1024 px and opaque (App Store rule)', () => {
    const file = `${MOBILE_REL}/ios/FoodWasteApp/Images.xcassets/AppIcon.appiconset/AppIcon-1024.png`;
    expect(lock.outputs[file]?.size).toBe('1024x1024');
    const png = readFileSync(join(REPO, file));
    expect(png[25]).toBe(2); // colour type 2: RGB, no alpha
  });

  it('every icon the web manifest names is generated at the size it declares', () => {
    const manifest = JSON.parse(
      readFileSync(join(REPO, 'apps/web/public/site.webmanifest'), 'utf8'),
    ) as {
      icons: { src: string; sizes: string; purpose?: string }[];
    };
    expect(manifest.icons.some(i => i.purpose === 'maskable')).toBe(true);
    for (const { src, sizes } of manifest.icons) {
      expect([src, lock.outputs[`apps/web/public${src}`]?.size]).toEqual([src, sizes]);
    }
  });

  it('every icon the web layout links is generated', () => {
    const layout = readFileSync(join(REPO, 'apps/web/src/app/[locale]/layout.tsx'), 'utf8');
    const linked = [...layout.matchAll(/url: '(\/[\w-]+\.(?:png|ico))'/gu)].map(m => m[1]!);
    expect(linked.length).toBeGreaterThan(0);
    expect(linked.filter(src => !lock.outputs[`apps/web/public${src}`])).toEqual([]);
  });
});
