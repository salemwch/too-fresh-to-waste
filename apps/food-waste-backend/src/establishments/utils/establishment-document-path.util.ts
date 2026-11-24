import { DocumentType } from '@foodwaste/shared';

import type { LegalDocuments } from '../schemas/establishment.schema';

/**
 * Where an establishment's legal documents live, and which stored values are
 * one of them.
 *
 * Legal documents (business and food safety licences, insurance, tax
 * certificate, the owner's identity document) are stored in the PRIVATE
 * bucket (`SUPABASE_PRIVATE_BUCKET`) under `establishments/<id>/documents/`.
 * The establishment keeps the object path, never a URL: a document is read
 * only through a short-lived signed URL
 * (`GET /establishments/:id/documents/:documentType/url`).
 */

/** The single-document types, each with the `legalDocuments` field holding its object path. */
export const DOCUMENT_PATH_FIELDS = {
  [DocumentType.BUSINESS_LICENSE]: 'businessLicenseUrl',
  [DocumentType.FOOD_SAFETY_LICENSE]: 'foodSafetyLicenseUrl',
  [DocumentType.INSURANCE_DOCUMENT]: 'insuranceDocumentUrl',
  [DocumentType.TAX_CERTIFICATE]: 'taxCertificateUrl',
  [DocumentType.OWNER_ID_DOCUMENT]: 'ownerIdDocumentUrl',
} as const satisfies Record<Exclude<DocumentType, DocumentType.ADDITIONAL>, keyof LegalDocuments>;

export type SingleDocumentType = keyof typeof DOCUMENT_PATH_FIELDS;

/** A `legalDocuments` field holding one document's object path. */
export type DocumentPathField = (typeof DOCUMENT_PATH_FIELDS)[SingleDocumentType];

/** Each document path field, with the field holding that document's metadata. */
export const DOCUMENT_METADATA_FIELDS = {
  businessLicenseUrl: 'businessLicenseMetadata',
  foodSafetyLicenseUrl: 'foodSafetyLicenseMetadata',
  insuranceDocumentUrl: 'insuranceDocumentMetadata',
  taxCertificateUrl: 'taxCertificateMetadata',
  ownerIdDocumentUrl: 'ownerIdDocumentMetadata',
} as const satisfies Record<DocumentPathField, keyof LegalDocuments>;

/** The folder of an establishment's documents, ending in `/`. */
export function establishmentDocumentFolder(establishmentId: string): string {
  return `establishments/${establishmentId}/documents/`;
}

/**
 * Whether `value` is the object path of one of this establishment's
 * documents: in its own folder, one file name, nothing that climbs out. A
 * legacy public URL, another establishment's path or any other text is not.
 */
export function isEstablishmentDocumentPath(
  establishmentId: string,
  value: unknown,
): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  const folder = establishmentDocumentFolder(establishmentId);
  if (!value.startsWith(folder)) {
    return false;
  }
  const name = value.slice(folder.length);
  return /^[A-Za-z0-9_.-]+$/.test(name) && name !== '.' && name !== '..';
}

/** The `legalDocuments` field holding a single-document type's path; null for `additional` or an unknown type. */
export function singleDocumentField(documentType: string): DocumentPathField | null {
  return Object.prototype.hasOwnProperty.call(DOCUMENT_PATH_FIELDS, documentType)
    ? DOCUMENT_PATH_FIELDS[documentType as SingleDocumentType]
    : null;
}

/**
 * The private object a write left behind: the path a document field held
 * before it was replaced or cleared, when that was one of this
 * establishment's own private objects and is not what the field holds now.
 * A legacy public URL (the release step moves it) or a value written by hand
 * is never named, so nothing but our own private object is ever deleted.
 */
export function releasedDocumentPath(
  establishmentId: string,
  previous: unknown,
  current: unknown,
): string | null {
  return isEstablishmentDocumentPath(establishmentId, previous) && previous !== current
    ? previous
    : null;
}

/**
 * How long a signed document link stays valid, in seconds: long enough to
 * open the PDF from the page that asked, short enough that a link copied into
 * a chat or a browser history soon stops working.
 */
export const DOCUMENT_LINK_TTL_SECONDS = 300;
