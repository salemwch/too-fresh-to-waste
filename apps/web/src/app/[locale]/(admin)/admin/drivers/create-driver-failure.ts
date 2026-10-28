import { readApiError } from '@foodwaste/shared';

export type DriverFormField =
  'firstName' | 'lastName' | 'email' | 'phoneNumber' | 'idCardNumber' | 'address';

const FORM_FIELDS: ReadonlySet<string> = new Set<DriverFormField>([
  'firstName',
  'lastName',
  'email',
  'phoneNumber',
  'idCardNumber',
  'address',
]);

/**
 * Where a failed `POST /admin/drivers` is shown, and with which words.
 *
 * The API answers in the page's language (the client sends Accept-Language),
 * so a coded 4xx message is written for the reader and shown as is: a taken
 * email and per-field validation errors on their fields, the rest above the
 * button. A 5xx, or a body with no code (a proxy or gateway page), gives
 * `message: null` and no fields, and the page shows its own sentence: outside
 * production a 5xx message is the raw exception text.
 */
export interface CreateDriverFailure {
  fields: Partial<Record<DriverFormField, string>>;
  message: string | null;
}

export function createDriverFailure(error: unknown): CreateDriverFailure {
  const response = (error as { response?: { status?: number; data?: unknown } } | null)?.response;
  const status = response?.status ?? 0;
  const info = readApiError(response?.data);
  if (!info.code || status >= 500) {
    return { fields: {}, message: null };
  }
  const message = info.message ?? null;

  if (info.code === 'EMAIL_ALREADY_REGISTERED') {
    return message ? { fields: { email: message }, message: null } : { fields: {}, message: null };
  }

  const fields: Partial<Record<DriverFormField, string>> = {};
  for (const [field, text] of Object.entries(info.fieldErrors)) {
    if (FORM_FIELDS.has(field)) fields[field as DriverFormField] = text;
  }
  // Every problem is shown where it is; a summary above the button would repeat it.
  if (
    Object.keys(fields).length > 0 &&
    Object.keys(fields).length === Object.keys(info.fieldErrors).length
  ) {
    return { fields, message: null };
  }
  return { fields, message };
}
