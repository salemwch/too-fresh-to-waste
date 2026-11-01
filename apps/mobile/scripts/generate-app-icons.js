#!/usr/bin/env node
/**
 * Regenerates every app icon and brand logo raster from the two brand SVGs:
 * Android launcher icons, the iOS app icon, the Play Store icon, the web
 * favicons and app icons, and the web leaf logos.
 *
 * Why this exists: the icons were made once on an icon-generator website and
 * then drifted. When the logo was redrawn (2026-11-01) every icon still showed
 * the old leaf, the Android round icon was still the React Native template
 * robot, and the web "maskable" icons were the plain ones, so a circular mask
 * cut the leaf tips off. One script from one source makes the next logo change
 * one command.
 *
 * Sources (one drawing, two colours; `logoParity.test.ts` holds them equal):
 *   src/assets/images/leaf-logo.svg   white leaf, drawn on the brand teal
 *   src/assets/images/green-logo.svg  teal leaf, for light grounds; its paint
 *                                     colour is the icon background
 *
 * It writes `assets-src/app-icons.lock.json` with the SVG's hash and every
 * output's size and hash; `appIcons.test.ts` fails when the SVG changes
 * without a rerun, or an output is replaced by hand.
 *
 * Usage: pnpm --filter @foodwaste/mobile icons:generate
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const MOBILE = path.resolve(__dirname, '..');
const REPO = path.resolve(MOBILE, '..', '..');
const IMAGES = path.join(MOBILE, 'src/assets/images');
const RES = path.join(MOBILE, 'android/app/src/main/res');
const WEB = path.join(REPO, 'apps/web/public');
const IOS_ICON = path.join(
  MOBILE,
  'ios/FoodWasteApp/Images.xcassets/AppIcon.appiconset/AppIcon-1024.png',
);
const LOCK = path.join(MOBILE, 'assets-src/app-icons.lock.json');

/** Line endings normalised, so a CRLF checkout hashes the same as LF. */
const readText = file => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');

const WHITE_SVG = readText(path.join(IMAGES, 'leaf-logo.svg'));
const GREEN_SVG = readText(path.join(IMAGES, 'green-logo.svg'));
const TEAL = /#[0-9a-f]{6}\b/i.exec(GREEN_SVG)[0];
const VIEWBOX_W = Number(/viewBox="0 0 ([\d.]+) [\d.]+"/.exec(WHITE_SVG)[1]);

/**
 * Leaf width as a share of each canvas. Android keeps the old icon's leaf
 * size (60.75 of the 108 dp canvas); everything else is a full-bleed square.
 */
const LEAF = {
  /** Adaptive foreground, 108 dp canvas; must stay in the 66 dp safe circle. */
  adaptive: 60.75 / 108,
  /**
   * Full-bleed squares the platform rounds itself (iOS, Play, web "any").
   * The launcher shows the leaf at 60.75 of its 72 dp visible disc (84%), so
   * the store icon matches what is on the phone. The leaf's widest points sit
   * mid-edge, clear of the rounded corners.
   */
  square: 0.84,
  /** Web maskable: must stay inside the 80% circle any mask keeps. */
  maskable: 0.64,
  /** 16-48 px favicons: as large as fits, so the strokes survive. */
  favicon: 0.86,
  /** Transparent logos on web pages: the old files' fill, so layouts hold. */
  logo: 0.844,
};
const ADAPTIVE_SAFE_RADIUS = 33 / 108;
const DENSITIES = [
  ['mdpi', 1],
  ['hdpi', 1.5],
  ['xhdpi', 2],
  ['xxhdpi', 3],
  ['xxxhdpi', 4],
];

/** The leaf rendered `width` px wide, transparent around it. */
async function leaf(svg, width) {
  const density = (72 * width) / VIEWBOX_W;
  return sharp(Buffer.from(svg), { density }).resize({ width }).png().toBuffer();
}

/** A `size` px PNG (teal or transparent) with the leaf centred on it. */
async function icon(size, fraction, { svg = WHITE_SVG, ground = TEAL } = {}) {
  const mark = await leaf(svg, Math.round(size * fraction));
  const { width, height } = await sharp(mark).metadata();
  const background = ground ? ground : { r: 0, g: 0, b: 0, alpha: 0 };
  return sharp({ create: { width: size, height: size, channels: 4, background } })
    .composite([
      { input: mark, left: Math.round((size - width) / 2), top: Math.round((size - height) / 2) },
    ])
    .png()
    .toBuffer();
}

/** Fails if any opaque pixel of a foreground layer leaves the safe circle. */
async function assertInSafeZone(png, size) {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  const c = size / 2;
  let max = 0;
  for (let y = 0; y < info.height; y++)
    for (let x = 0; x < info.width; x++)
      if (data[(y * info.width + x) * info.channels + 3] > 0)
        max = Math.max(max, Math.hypot(x + 0.5 - c, y + 0.5 - c));
  if (max / size > ADAPTIVE_SAFE_RADIUS)
    throw new Error(`leaf leaves the adaptive safe zone: ${(max / size).toFixed(3)} > 0.306`);
}

/**
 * A pre-Android-8 launcher icon (48 dp): what the adaptive icon shows through
 * a circle mask (the middle 72 of its 108 dp), drawn 44 dp across.
 */
async function legacyCircle(scale) {
  const canvas = Math.round(48 * scale);
  const disc = Math.round(44 * scale);
  const full = Math.round((disc * 108) / 72);
  const inset = Math.round((full - disc) / 2);
  const adaptive = await icon(full, LEAF.adaptive);
  const mask = Buffer.from(
    `<svg width="${disc}" height="${disc}"><circle cx="${disc / 2}" cy="${disc / 2}" r="${disc / 2}"/></svg>`,
  );
  const round = await sharp(adaptive)
    .extract({ left: inset, top: inset, width: disc, height: disc })
    .composite([{ input: mask, blend: 'dest-in' }])
    .png()
    .toBuffer();
  const pad = Math.round((canvas - disc) / 2);
  return sharp({
    create: {
      width: canvas,
      height: canvas,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([{ input: round, left: pad, top: pad }])
    .png()
    .toBuffer();
}

/** A .ico holding PNG images (supported by every current browser). */
function ico(pngs) {
  const header = Buffer.alloc(6 + 16 * pngs.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  let offset = header.length;
  pngs.forEach(({ size, data }, i) => {
    const at = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, at);
    header.writeUInt8(size >= 256 ? 0 : size, at + 1);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(data.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...pngs.map(p => p.data)]);
}

async function main() {
  /** @type {Array<[string, Buffer]>} */
  const outputs = [];
  const add = (file, data) => outputs.push([file, data]);

  for (const [dpi, scale] of DENSITIES) {
    const layer = Math.round(108 * scale);
    const foreground = await icon(layer, LEAF.adaptive, { ground: null });
    await assertInSafeZone(foreground, layer);
    const background = await sharp({
      create: { width: layer, height: layer, channels: 4, background: TEAL },
    })
      .png()
      .toBuffer();
    const legacy = await legacyCircle(scale);
    const dir = path.join(RES, `mipmap-${dpi}`);
    add(path.join(dir, 'ic_launcher_foreground.png'), foreground);
    // Android 13 themed icons tint this layer's alpha: the same white leaf.
    add(path.join(dir, 'ic_launcher_monochrome.png'), foreground);
    add(path.join(dir, 'ic_launcher_background.png'), background);
    add(path.join(dir, 'ic_launcher.png'), legacy);
    add(path.join(dir, 'ic_launcher_round.png'), legacy);
    // LaunchView's copy of the splash leaf (LaunchView.splashParity.test.tsx).
    const suffix = scale === 1 ? '' : `@${scale}x`;
    add(path.join(IMAGES, `launch-mark${suffix}.png`), foreground);
  }

  // App Store icons may not have an alpha channel.
  add(
    IOS_ICON,
    await sharp(await icon(1024, LEAF.square))
      .removeAlpha()
      .png()
      .toBuffer(),
  );
  // Uploaded by hand in Play Console (Store listing > App icon); not packaged.
  add(
    path.join(MOBILE, 'android/app/src/main/ic_launcher-playstore.png'),
    await icon(512, LEAF.square),
  );

  for (const size of [192, 512]) {
    add(path.join(WEB, `icon-${size}.png`), await icon(size, LEAF.square));
    add(path.join(WEB, `icon-${size}-maskable.png`), await icon(size, LEAF.maskable));
  }
  add(path.join(WEB, 'apple-touch-icon.png'), await icon(180, LEAF.square));
  const favicons = {};
  for (const size of [16, 32, 48]) favicons[size] = await icon(size, LEAF.favicon);
  add(path.join(WEB, 'favicon-16x16.png'), favicons[16]);
  add(path.join(WEB, 'favicon-32x32.png'), favicons[32]);
  add(
    path.join(WEB, 'favicon.ico'),
    ico([16, 32, 48].map(size => ({ size, data: favicons[size] }))),
  );
  const logo = (svg, size) => icon(size, LEAF.logo, { svg, ground: null });
  add(path.join(WEB, 'images/green-leaf-logo.png'), await logo(GREEN_SVG, 250));
  add(path.join(WEB, 'images/white-leaf-logo.png'), await logo(WHITE_SVG, 500));

  const lock = {
    source: { 'leaf-logo.svg': sha256(WHITE_SVG), 'green-logo.svg': sha256(GREEN_SVG) },
    outputs: {},
  };
  for (const [file, data] of outputs) {
    fs.writeFileSync(file, data);
    const meta = file.endsWith('.ico') ? {} : await sharp(data).metadata();
    lock.outputs[path.relative(REPO, file).split(path.sep).join('/')] = {
      ...(meta.width ? { size: `${meta.width}x${meta.height}` } : {}),
      sha256: sha256(data),
    };
  }
  fs.mkdirSync(path.dirname(LOCK), { recursive: true });
  fs.writeFileSync(LOCK, `${JSON.stringify(lock, null, 2)}\n`);
  console.log(`[icons] wrote ${outputs.length} files from leaf-logo.svg on ${TEAL}`);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
