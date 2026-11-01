/**
 * LaunchView must be the Android launch screen, so the handover from the
 * system splash cannot be seen. Jest stubs every image, so a render alone
 * cannot see the picture: this holds the bundled leaf byte-equal to the
 * launcher's foreground layer at every density, the circle to the colour of
 * its background layer, and the sizes to the splash's (288 dp icon, 192 dp
 * circle). The first LaunchView drew a 48 px white leaf on the cream ground
 * (2026-11-01), invisible and nothing like the splash.
 */
import { render, within } from '@testing-library/react-native';
import { readFileSync } from 'fs';
import { join } from 'path';
import React from 'react';
import { inflateSync } from 'zlib';
import { StyleSheet } from 'react-native';

import { colorTokens } from '@/design-system/tokens/colors';
import { contrastRatio } from '@/test-utils/contrast';

import { LaunchView, SPLASH_ICON_SIZE, SPLASH_ICON_VISIBLE } from '../LaunchView';

const IMAGES = join(__dirname, '..', '..', 'assets', 'images');
const RES = join(__dirname, '..', '..', '..', 'android', 'app', 'src', 'main', 'res');
const NON_TEXT_MIN = 3;

/** Bundle suffix -> Android density bucket, for the launcher's 108 dp layers. */
const DENSITIES = [
  ['', 'mdpi'],
  ['@1.5x', 'hdpi'],
  ['@2x', 'xhdpi'],
  ['@3x', 'xxhdpi'],
  ['@4x', 'xxxhdpi'],
] as const;

/**
 * The first pixel of an 8-bit RGB(A) PNG, as #RRGGBB. Every PNG filter leaves
 * the first pixel of the first row as it is (nothing to its left or above).
 */
function firstPixel(path: string): string {
  const png = readFileSync(path);
  const colourType = png[25];
  expect(png[24]).toBe(8);
  expect([2, 6]).toContain(colourType);
  const idat: Buffer[] = [];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    if (png.toString('ascii', at + 4, at + 8) === 'IDAT') {
      idat.push(png.subarray(at + 8, at + 8 + length));
    }
    at += 12 + length;
  }
  const rgb = inflateSync(Buffer.concat(idat)).subarray(1, 4);
  return `#${[...rgb].map(b => b.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

const ADAPTIVE = readFileSync(join(RES, 'mipmap-anydpi-v26', 'ic_launcher.xml'), 'utf8');
const STYLES = readFileSync(join(RES, 'values', 'styles.xml'), 'utf8');

describe('LaunchView is the Android launch screen', () => {
  it('the splash shows the adaptive launcher icon made of the layers copied here', () => {
    expect(STYLES).toContain(
      '<item name="windowSplashScreenAnimatedIcon">@mipmap/ic_launcher</item>',
    );
    expect(ADAPTIVE).toContain('<background android:drawable="@mipmap/ic_launcher_background"/>');
    expect(ADAPTIVE).toContain('<foreground android:drawable="@mipmap/ic_launcher_foreground"/>');
  });

  it.each(DENSITIES)(
    'launch-mark%s.png is the %s foreground layer, byte for byte',
    (suffix, dpi) => {
      const bundled = readFileSync(join(IMAGES, `launch-mark${suffix}.png`));
      const launcher = readFileSync(join(RES, `mipmap-${dpi}`, 'ic_launcher_foreground.png'));
      expect(bundled.equals(launcher)).toBe(true);
    },
  );

  it('the circle is the background layer colour, and stands out on the ground (3:1)', () => {
    const layer = firstPixel(join(RES, 'mipmap-xxxhdpi', 'ic_launcher_background.png'));
    const { getByTestId } = render(<LaunchView />);
    const disc = StyleSheet.flatten(getByTestId('launch-view-disc').props['style']);
    expect(String(disc.backgroundColor).toUpperCase()).toBe(layer);
    expect(contrastRatio(layer, colorTokens.light.background)).toBeGreaterThanOrEqual(NON_TEXT_MIN);
  });

  it('draws the icon at 288 and shows a 192 circle of it, centred like the splash', () => {
    expect([SPLASH_ICON_SIZE, SPLASH_ICON_VISIBLE]).toEqual([288, 192]);
    const { getByTestId } = render(<LaunchView />);
    const disc = getByTestId('launch-view-disc');
    const discStyle = StyleSheet.flatten(disc.props['style']);
    expect(discStyle).toMatchObject({
      width: SPLASH_ICON_VISIBLE,
      height: SPLASH_ICON_VISIBLE,
      borderRadius: SPLASH_ICON_VISIBLE / 2,
      overflow: 'hidden',
      alignItems: 'center',
      justifyContent: 'center',
    });
    const mark = within(disc).getByTestId('launch-view-mark');
    expect(StyleSheet.flatten(mark.props['style'])).toMatchObject({
      width: SPLASH_ICON_SIZE,
      height: SPLASH_ICON_SIZE,
    });
    expect(mark.props['accessible']).toBe(false);
  });

  it('sits on the splash ground', () => {
    const { getByTestId } = render(<LaunchView />);
    const root = StyleSheet.flatten(getByTestId('launch-view').props['style']);
    expect(root.backgroundColor).toBe(colorTokens.light.background);
    expect(STYLES).toContain(
      '<item name="windowSplashScreenBackground">@color/app_background</item>',
    );
    const colours = readFileSync(join(RES, 'values', 'colors.xml'), 'utf8');
    expect(colours).toContain(
      `<color name="app_background">${colorTokens.light.background}</color>`,
    );
  });
});
