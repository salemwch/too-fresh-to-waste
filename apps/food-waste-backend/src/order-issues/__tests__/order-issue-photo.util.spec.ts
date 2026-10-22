import { crc32, deflateSync } from 'node:zlib';

import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';

import { processOrderIssuePhoto } from '../order-issue-photo.util';

/**
 * The photo pipeline on real sharp: the two properties a request-level test
 * cannot see cheaply. A decompression bomb is refused by the pixel cap (not by
 * the byte cap, which it passes by design), and what is stored carries none of
 * the metadata a phone writes.
 */

/** One PNG chunk: length, type, data, CRC over type + data. */
function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData));
  return Buffer.concat([length, typeAndData, crc]);
}

/**
 * A valid 1-bit greyscale PNG of `width` x `height`, all black. Zero rows
 * deflate to almost nothing, so 56 MP fits in a few kilobytes: the shape of a
 * decompression bomb.
 */
function blackPng(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.writeUInt8(1, 8); // bit depth
  ihdr.writeUInt8(0, 9); // greyscale
  const rowBytes = 1 + Math.ceil(width / 8); // filter byte + packed pixels
  const raw = Buffer.alloc(rowBytes * height); // all zero: filter 0, black
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const asUpload = (buffer: Buffer, mimetype: string) => ({ buffer, mimetype, size: buffer.length });

describe('processOrderIssuePhoto', () => {
  it('refuses a decompression bomb (56 MP in a few KB) with ORDER_ISSUE_PHOTO_INVALID', async () => {
    const bomb = blackPng(8000, 7000);
    // The premise: small enough to pass every byte limit, and a real image.
    expect(bomb.length).toBeLessThan(64 * 1024);
    const meta = await sharp(bomb).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['png', 8000, 7000]);

    const error = (await processOrderIssuePhoto(asUpload(bomb, 'image/png')).catch(
      (e: unknown) => e,
    )) as BadRequestException;

    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getResponse()).toMatchObject({ code: 'ORDER_ISSUE_PHOTO_INVALID' });
  }, 30_000);

  it('accepts a normal-size PNG of the same kind, so the refusal above is the pixel cap', async () => {
    const webp = await processOrderIssuePhoto(asUpload(blackPng(2000, 1500), 'image/png'));
    const meta = await sharp(webp).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['webp', 1600, 1200]);
  });

  it('strips EXIF, the ICC profile and the orientation tag (applying the rotation first)', async () => {
    const input = await sharp({
      create: { width: 600, height: 300, channels: 3, background: { r: 10, g: 120, b: 60 } },
    })
      .jpeg()
      .withIccProfile('p3')
      .withExif({ IFD0: { ImageDescription: 'gps-36.80N-10.18E' } })
      .withMetadata({ orientation: 6 })
      .toBuffer();
    // Without these the assertions below would hold for any input.
    const before = await sharp(input).metadata();
    expect(before.exif).toBeDefined();
    expect(before.icc).toBeDefined();
    expect(before.orientation).toBe(6);
    expect(input.toString('latin1')).toContain('gps-36.80N-10.18E');

    const webp = await processOrderIssuePhoto(asUpload(input, 'image/jpeg'));

    const after = await sharp(webp).metadata();
    expect(after.format).toBe('webp');
    expect(after.exif).toBeUndefined();
    expect(after.icc).toBeUndefined();
    expect(after.orientation).toBeUndefined();
    expect(webp.toString('latin1')).not.toContain('gps-36.80N-10.18E');
    // Orientation 6 means "rotate 90": the landscape pixels are stored portrait.
    expect([after.width, after.height]).toEqual([300, 600]);
  });
});
