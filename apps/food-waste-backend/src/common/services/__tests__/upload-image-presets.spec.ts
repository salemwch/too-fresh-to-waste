/**
 * What an uploaded photo is stored as, on real sharp. The upload goes through
 * the public `uploadFile`, so the magic-byte check, the resize and the encode
 * all run; only the Supabase client is a stand-in, and it records what would
 * have been stored.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { Logger } from '@nestjs/common';
import sharp from 'sharp';

import { IMAGE_PRESETS } from '../../constants/image-presets.constant';
import { SupabaseStorageService } from '../supabase-storage.service';

interface Stored {
  path: string;
  body: Buffer;
  contentType: string;
}

const PRESETS = Object.entries(IMAGE_PRESETS);

/** A service whose bucket keeps every upload in `stored`. */
function storage(): { service: SupabaseStorageService; stored: Stored[] } {
  const stored: Stored[] = [];
  const bucket = {
    upload: jest.fn((path: string, body: Buffer, opts: { contentType: string }) => {
      stored.push({ path, body, contentType: opts.contentType });
      return { error: null };
    }),
    getPublicUrl: (path: string) => ({ data: { publicUrl: `https://cdn.test/${path}` } }),
  };
  const config = { get: (_key: string, fallback?: unknown) => fallback };
  const service = new SupabaseStorageService(config as never);
  Object.assign(service, {
    supabase: { storage: { from: () => bucket } },
    bucketName: 'uploads',
    initialized: true,
  });
  return { service, stored };
}

/** A phone-sized photo, as multer hands it over. */
async function photo(
  width: number,
  height: number,
  format: 'jpeg' | 'png' = 'jpeg',
  alpha = false,
): Promise<Express.Multer.File> {
  const image = sharp({
    create: {
      width,
      height,
      channels: alpha ? 4 : 3,
      background: alpha ? { r: 200, g: 80, b: 40, alpha: 0.5 } : { r: 200, g: 80, b: 40 },
    },
  });
  const buffer = await (format === 'jpeg' ? image.jpeg() : image.png()).toBuffer();
  return {
    buffer,
    size: buffer.length,
    mimetype: `image/${format}`,
    originalname: `photo.${format === 'jpeg' ? 'jpg' : 'png'}`,
  } as Express.Multer.File;
}

/** RIFF....WEBP: what a decoder looks at, whatever the name says. */
const isWebp = (body: Buffer): boolean =>
  body.subarray(0, 4).toString('ascii') === 'RIFF' &&
  body.subarray(8, 12).toString('ascii') === 'WEBP';

describe('uploaded photos are stored as WebP', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it.each(PRESETS)('%s: a camera photo is stored as WebP', async (_name, preset) => {
    const { service, stored } = storage();

    const info = await service.uploadFile(await photo(4000, 3000), { imageProcessing: preset });

    expect(stored).toHaveLength(1);
    const [file] = stored as [Stored];
    expect(isWebp(file.body)).toBe(true);
    expect(file.contentType).toBe('image/webp');
    expect(file.path).toMatch(/\.webp$/u);
    // What the controller saves on the record names the same file.
    expect(info.mimeType).toBe('image/webp');
    expect(info.downloadURL).toBe(`https://cdn.test/${file.path}`);
    expect(info.size).toBe(file.body.length);
  });

  it.each(PRESETS)('%s: a photo fits the box, keeping its shape', async (_name, preset) => {
    const { service, stored } = storage();

    await service.uploadFile(await photo(4000, 3000), { imageProcessing: preset });

    const meta = await sharp(stored[0]?.body).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.width).toBeLessThanOrEqual(preset.maxWidth);
    expect(meta.height).toBeLessThanOrEqual(preset.maxHeight);
    // `fit: inside`: one side touches the box, and 4:3 stays 4:3.
    expect(meta.width === preset.maxWidth || meta.height === preset.maxHeight).toBe(true);
    expect((meta.width ?? 0) / (meta.height ?? 1)).toBeCloseTo(4 / 3, 1);
  });

  it.each(PRESETS)('%s: a photo smaller than the box is not enlarged', async (_name, preset) => {
    const { service, stored } = storage();

    await service.uploadFile(await photo(120, 90), { imageProcessing: preset });

    const meta = await sharp(stored[0]?.body).metadata();
    expect(meta.format).toBe('webp');
    expect([meta.width, meta.height]).toEqual([120, 90]);
  });

  it('a transparent PNG keeps its transparency (JPEG had none, so it went black)', async () => {
    const { service, stored } = storage();

    await service.uploadFile(await photo(600, 600, 'png', true), {
      imageProcessing: IMAGE_PRESETS.profile,
    });

    const meta = await sharp(stored[0]?.body).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.hasAlpha).toBe(true);
  });

  it('is smaller than the JPEG it replaces, for the same photo and quality', async () => {
    // A noisy photo, not a flat colour: flat fills compress to nothing in both.
    const width = 800;
    const height = 600;
    const noise = Buffer.alloc(width * height * 3);
    for (let i = 0; i < noise.length; i += 1) {
      noise[i] = (i * 2654435761) % 251;
    }
    const source = await sharp(noise, { raw: { width, height, channels: 3 } })
      .blur(1.2)
      .jpeg({ quality: 95 })
      .toBuffer();
    const file = {
      buffer: source,
      size: source.length,
      mimetype: 'image/jpeg',
      originalname: 'photo.jpg',
    } as Express.Multer.File;

    const asWebp = storage();
    await asWebp.service.uploadFile(file, { imageProcessing: IMAGE_PRESETS.offer });
    const asJpeg = storage();
    await asJpeg.service.uploadFile(file, {
      imageProcessing: { ...IMAGE_PRESETS.offer, format: 'jpeg' },
    });

    expect(asWebp.stored[0]?.body.length).toBeLessThan(asJpeg.stored[0]?.body.length ?? 0);
  });
});

/**
 * The controllers take a preset, never their own object: an inline
 * `{ format: 'jpeg' }` in one upload route would compile and pass every
 * request-level test, which stub the storage service.
 */
describe('every image upload uses a preset', () => {
  const SRC = join(__dirname, '..', '..', '..');

  function scan(dir: string, out: string[]): void {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        if (entry !== '__tests__') {
          scan(full, out);
        }
        continue;
      }
      if (!entry.endsWith('.ts') || entry.endsWith('.spec.ts')) {
        continue;
      }
      readFileSync(full, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (/imageProcessing:/u.test(line)) {
            out.push(`${full}:${i + 1}  ${line.trim()}`);
          }
        });
    }
  }

  const sites: string[] = [];
  scan(SRC, sites);
  const callSites = sites.filter(site => !site.includes('supabase-storage.service.ts'));

  it('finds the upload routes, so a broken walk cannot pass', () => {
    // offers x3, Surprise Bag photo x1, establishments x2, profile photo x2, prize picture x1
    expect(callSites).toHaveLength(9);
  });

  it('passes IMAGE_PRESETS at every one', () => {
    expect(callSites.filter(site => !/imageProcessing: IMAGE_PRESETS\.\w+,/u.test(site))).toEqual(
      [],
    );
  });

  it.each(PRESETS)('the %s preset stores WebP', (_name, preset) => {
    expect(preset.format).toBe('webp');
  });
});
