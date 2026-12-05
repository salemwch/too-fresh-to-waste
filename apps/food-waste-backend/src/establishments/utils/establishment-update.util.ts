import type { UpdateEstablishmentDto } from '../DTO/update-establishment.dto';

/** The MongoDB update a shop edit makes: the values it sets and the ones it removes. */
export interface EstablishmentUpdate {
  $set?: Record<string, unknown>;
  $unset?: Record<string, 1>;
}

/** The fields a shop may clear: null, or an empty or blank text (trimmed by the DTO), removes them. */
const CLEARABLE = ['website', 'email'] as const;

const isCleared = (value: unknown): boolean => value === null || value === '';

/**
 * The write of `PATCH /establishments/:id` for a validated body: every field
 * sent is set, every field left out is kept. The website and the contact
 * email sent empty or null are removed. Each legal detail is its own path
 * (`legalDocuments.<detail>`), so an edit never replaces the subdocument and
 * the documents' files and verification stay; a detail sent as null is
 * removed.
 */
export function establishmentUpdateOf(dto: UpdateEstablishmentDto): EstablishmentUpdate {
  const { website, email, legalDocuments, ...fields } = dto;
  const set: Record<string, unknown> = {};
  const unset: Record<string, 1> = {};
  const put = (path: string, value: unknown, clears: boolean): void => {
    if (clears) {
      unset[path] = 1;
    } else if (value !== undefined) {
      set[path] = value;
    }
  };

  for (const [field, value] of Object.entries(fields)) {
    put(field, value, false);
  }
  const clearable: Record<(typeof CLEARABLE)[number], unknown> = { website, email };
  for (const field of CLEARABLE) {
    put(field, clearable[field], isCleared(clearable[field]));
  }
  for (const [detail, value] of Object.entries(legalDocuments ?? {})) {
    put(`legalDocuments.${detail}`, value, value === null);
  }

  return {
    ...(Object.keys(set).length > 0 ? { $set: set } : {}),
    ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
  };
}
