/**
 * Client-side checks for the report form. They mirror the API contract so the
 * submit button is only enabled for a report the server will accept (error
 * prevention, DESIGN.md 14 #7); the server still checks every one of them.
 */

import {
  isOrderIssuePhotoRequired,
  ORDER_ISSUE_DESCRIPTION_MAX,
  ORDER_ISSUE_DESCRIPTION_MIN_FOR_OTHER,
  ORDER_ISSUE_PHOTO_MAX_BYTES,
  ORDER_ISSUE_PHOTO_MIME_TYPES,
  OrderIssueReason,
} from '@foodwaste/shared';

import type { OrderIssuePhoto } from '../types/orderIssue.types';

/** What still stops the form from being sent, first gap first. */
export type OrderIssueFormGap = 'reason' | 'photo' | 'description' | null;

export interface OrderIssueFormInput {
  reason: OrderIssueReason | null;
  description: string;
  hasPhoto: boolean;
}

export function isDescriptionRequired(reason: OrderIssueReason | null): boolean {
  return reason === OrderIssueReason.OTHER;
}

export function orderIssueFormGap({
  reason,
  description,
  hasPhoto,
}: OrderIssueFormInput): OrderIssueFormGap {
  if (reason === null) return 'reason';
  if (isOrderIssuePhotoRequired(reason) && !hasPhoto) return 'photo';
  const length = description.trim().length;
  if (length > ORDER_ISSUE_DESCRIPTION_MAX) return 'description';
  if (isDescriptionRequired(reason) && length < ORDER_ISSUE_DESCRIPTION_MIN_FOR_OTHER) {
    return 'description';
  }
  return null;
}

/** The subset of an image-picker asset this form reads. */
export interface PickedAsset {
  uri?: string | undefined;
  type?: string | undefined;
  fileName?: string | undefined;
  fileSize?: number | undefined;
}

export type PickedPhotoResult =
  { ok: true; photo: OrderIssuePhoto } | { ok: false; problem: 'type' | 'size' | 'others' };

/**
 * Android pickers label JPEGs `image/jpg`, which is not a registered type; the
 * server accepts `image/jpeg`. Lower-cased too: some galleries report
 * `image/JPEG`.
 */
const MIME_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
});

export function normalizePhotoMimeType(type: string): string {
  const lower = type.trim().toLowerCase();
  return MIME_ALIASES[lower] ?? lower;
}

/**
 * A HEIC/HEIF file with no type label. iOS is asked for JPEG
 * (`assetRepresentationMode: 'compatible'`), but a file shared into the
 * gallery can still be HEIC; without this it would be sent labelled JPEG and
 * refused by the server after the whole upload.
 */
const HEIF_EXTENSION = /\.(heic|heif)$/i;

/**
 * Turns a picked asset into an upload part, or says why it cannot be one.
 * A missing type is sent as JPEG (the picker re-encodes resized photos to
 * JPEG, and the server decodes the bytes rather than trusting the label),
 * unless the file name says HEIC. A type outside the server's list, HEIC
 * included, is refused here with the "use JPEG, PNG or WebP" message.
 */
export function toOrderIssuePhoto(asset: PickedAsset | undefined): PickedPhotoResult {
  if (asset?.uri === undefined || asset.uri === '') return { ok: false, problem: 'others' };
  const fileName = asset.fileName ?? asset.uri.split('/').pop() ?? 'photo.jpg';
  const declared = asset.type === undefined || asset.type.trim() === '' ? undefined : asset.type;
  if (declared === undefined && HEIF_EXTENSION.test(fileName)) {
    return { ok: false, problem: 'type' };
  }
  const type = normalizePhotoMimeType(declared ?? 'image/jpeg');
  if (!ORDER_ISSUE_PHOTO_MIME_TYPES.includes(type)) return { ok: false, problem: 'type' };
  if (asset.fileSize !== undefined && asset.fileSize > ORDER_ISSUE_PHOTO_MAX_BYTES) {
    return { ok: false, problem: 'size' };
  }
  return { ok: true, photo: { uri: asset.uri, type, fileName } };
}
