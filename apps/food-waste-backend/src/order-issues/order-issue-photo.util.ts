import {
  ORDER_ISSUE_PHOTO_MAX_BYTES,
  ORDER_ISSUE_PHOTO_MAX_EDGE_PX,
  ORDER_ISSUE_PHOTO_MIME_TYPES,
} from '@foodwaste/shared';
import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';

import { appError } from '../common/errors';

/**
 * Turns whatever the phone sent into the one thing that is stored: a WebP at
 * most ORDER_ISSUE_PHOTO_MAX_EDGE_PX on its long edge, upright, with no
 * metadata (sharp drops EXIF, GPS and ICC unless asked to keep them, and this
 * never asks).
 *
 * The declared type is only a first filter. What decides is sharp decoding the
 * bytes and reporting one of the accepted formats: a text file named `.jpg`,
 * an SVG (which sharp can render) or a truncated upload is refused here, before
 * anything is uploaded.
 */

/** Decoded formats accepted, as sharp names them. */
const ACCEPTED_FORMATS: readonly string[] = ['jpeg', 'png', 'webp'];

/**
 * Refuses decompression bombs: a small file declaring a huge canvas. 50 MP is
 * above any phone camera the app will meet (the app already shrinks to 1600 px
 * before upload); sharp's default is about 268 MP.
 */
const MAX_INPUT_PIXELS = 50_000_000;

const WEBP_QUALITY = 80;

export interface OrderIssuePhotoInput {
  buffer: Buffer;
  mimetype: string;
  size: number;
}

function invalid(): BadRequestException {
  return new BadRequestException(appError('ORDER_ISSUE_PHOTO_INVALID'));
}

export async function processOrderIssuePhoto(file: OrderIssuePhotoInput): Promise<Buffer> {
  const declared = file.mimetype === 'image/jpg' ? 'image/jpeg' : file.mimetype;
  if (!ORDER_ISSUE_PHOTO_MIME_TYPES.includes(declared)) {
    throw invalid();
  }
  // Multer enforces the same limit while streaming; this holds for any caller.
  if (file.buffer.length === 0 || file.size > ORDER_ISSUE_PHOTO_MAX_BYTES) {
    throw invalid();
  }

  try {
    const image = sharp(file.buffer, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' });
    const { format } = await image.metadata();
    if (format === undefined || !ACCEPTED_FORMATS.includes(format)) {
      throw invalid();
    }
    const webp = await image
      .rotate() // applies the EXIF orientation, then the EXIF goes with the rest
      .resize(ORDER_ISSUE_PHOTO_MAX_EDGE_PX, ORDER_ISSUE_PHOTO_MAX_EDGE_PX, {
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: WEBP_QUALITY })
      .toBuffer();
    return webp;
  } catch (error) {
    if (error instanceof BadRequestException) {
      throw error;
    }
    // Undecodable, truncated, too many pixels: all the same to the consumer.
    throw invalid();
  }
}
