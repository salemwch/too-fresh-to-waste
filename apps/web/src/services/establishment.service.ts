import type { UpdateEstablishmentInput } from '@foodwaste/shared';
import { apiClient } from '@/lib/api-client';
import type { BackendEnvelope, MyEstablishment } from '@/types/dashboard';

export type LegalDocumentType =
  | 'business_license'
  | 'food_safety_license'
  | 'insurance_document'
  | 'tax_certificate'
  | 'owner_id_document'
  | 'additional';

const BASE = '/establishments';

/**
 * What `POST /establishments/:id/documents` answers: the stored document and
 * a summary of its establishment, not the establishment itself. Read the
 * establishment again to show it.
 */
export interface LegalDocumentUpload {
  success: boolean;
  document: { type: LegalDocumentType; path: string; fileSize: number; verified: boolean };
  establishment: { id: string; name: string; status: string };
}

/**
 * The body `PATCH /establishments/:id` accepts: the shared schema its
 * `UpdateEstablishmentDto` implements (the API refuses any other field). Its
 * OpenAPI entry lists no property, so the generated type cannot be used.
 * `status` is left out: the server drops it unless an administrator sends it.
 */
export type UpdateEstablishmentData = Omit<UpdateEstablishmentInput, 'status'>;

export const establishmentService = {
  /**
   * GET /establishments/my-establishment
   * Fetch the authenticated merchant's own establishment(s).
   * Returns an array; merchants typically have one establishment.
   */
  getMyEstablishment() {
    return apiClient.get<BackendEnvelope<MyEstablishment[]>>(`${BASE}/my-establishment`);
  },

  /**
   * PATCH /establishments/:id (JSON)
   * Update editable establishment fields. Ownership is enforced server-side.
   */
  updateEstablishment(id: string, data: UpdateEstablishmentData) {
    return apiClient.patch<BackendEnvelope<MyEstablishment>>(`${BASE}/${id}`, data);
  },

  /**
   * PATCH /establishments/:id (multipart/form-data)
   * Adds photos (field `images`), up to `ESTABLISHMENT_IMAGES_MAX` in all: a
   * shop that would hold more is refused whole (409
   * ESTABLISHMENT_PHOTOS_LIMIT_REACHED). Answers the shop.
   */
  uploadImages(id: string, files: File[]) {
    const formData = new FormData();
    files.forEach(f => formData.append('images', f));
    return apiClient.patch<BackendEnvelope<MyEstablishment>>(`${BASE}/${id}`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },

  /**
   * DELETE /establishments/:id/images?url=
   * Removes one photo, named by its URL. Answers the shop.
   */
  removeImage(id: string, url: string) {
    return apiClient.delete<BackendEnvelope<MyEstablishment>>(`${BASE}/${id}/images`, {
      params: { url },
    });
  },

  /**
   * POST /establishments/:id/documents
   * Upload a legal document (PDF only). documentType must be a valid DocumentType enum value.
   */
  uploadDocument(
    id: string,
    documentType: LegalDocumentType,
    file: File,
    options?: { expiryDate?: string; notes?: string; additionalType?: string },
  ) {
    const formData = new FormData();
    formData.append('document', file);
    formData.append('documentType', documentType);
    if (options?.expiryDate) formData.append('expiryDate', options.expiryDate);
    if (options?.notes) formData.append('notes', options.notes);
    if (options?.additionalType) formData.append('additionalType', options.additionalType);
    return apiClient.post<BackendEnvelope<LegalDocumentUpload>>(
      `${BASE}/${id}/documents`,
      formData,
      {
        headers: { 'Content-Type': 'multipart/form-data' },
      },
    );
  },

  /**
   * DELETE /establishments/:id/documents/:documentType
   * Remove an uploaded legal document.
   */
  deleteDocument(id: string, documentType: LegalDocumentType) {
    // Answers `{ success, message }`, not the establishment.
    return apiClient.delete<BackendEnvelope<{ success: boolean; message: string }>>(
      `${BASE}/${id}/documents/${documentType}`,
    );
  },
};
