import { readApiError } from '@foodwaste/shared';

import { API_BASE_URL } from './api-base-url';
import { ApiRefusal, plainJsonHeaders, readRefusalBody } from './plain-fetch-refusal';

/**
 * A business asking to be contacted: `POST /enterprise/inquiry`, sent by the
 * /companies form and the /parcless-bag sign-up. One request for both, so the
 * route, the body and what counts as a failure cannot drift between them.
 *
 * Typed by hand: the generated `ApiSchemas['CreateEnterpriseInquiryDto']` is
 * `Record<string, never>` because the backend DTO carries no `@ApiProperty`.
 * These fields mirror `create-enterprise-inquiry.dto.ts` (all required but the
 * message).
 */
export interface EnterpriseInquiry {
  companyName: string;
  email: string;
  firstName: string;
  lastName: string;
  phone: string;
  message?: string;
}

export type EnterpriseInquiryField = keyof EnterpriseInquiry;

/**
 * Each field's `@MaxLength` in `create-enterprise-inquiry.dto.ts`, for the
 * inputs' `maxLength`. The browser counts UTF-16 units, the API code points,
 * so the field can only ever stop short of the API's limit, never past it.
 */
export const ENTERPRISE_INQUIRY_MAX_LENGTH = {
  companyName: 200,
  email: 255,
  firstName: 100,
  lastName: 100,
  phone: 30,
  message: 1000,
} as const satisfies Record<EnterpriseInquiryField, number>;

const isInquiryField = (name: string): name is EnterpriseInquiryField =>
  Object.hasOwn(ENTERPRISE_INQUIRY_MAX_LENGTH, name);

/**
 * The API refused the inquiry. `fields` are the ones a 400 named (the
 * validation pipe's `errors[].field`), so the form can mark each one; empty
 * when the refusal named none, or none this form has. `response` carries the
 * answer as Axios would, so the form shows the server's reason and reference.
 */
export class EnterpriseInquiryError extends ApiRefusal {
  constructor(
    status: number,
    data: unknown,
    readonly fields: readonly EnterpriseInquiryField[],
  ) {
    super(status, data);
    this.name = 'EnterpriseInquiryError';
  }

  get status(): number {
    return this.response.status;
  }
}

/**
 * Sends the inquiry. Public route, no session: plain `fetch`, like the other
 * public forms (`api-base-url.ts`). Rejects when the network fails (the
 * fetch's own error) or the API refuses (`EnterpriseInquiryError`).
 */
export async function sendEnterpriseInquiry(inquiry: EnterpriseInquiry): Promise<void> {
  const { message, ...required } = inquiry;
  const res = await fetch(`${API_BASE_URL}/enterprise/inquiry`, {
    method: 'POST',
    headers: plainJsonHeaders(),
    // An empty message is left out rather than sent as "".
    body: JSON.stringify(message ? { ...required, message } : required),
  });
  if (res.ok) return;
  const body = await readRefusalBody(res);
  const fields =
    res.status === 400 ? Object.keys(readApiError(body).fieldErrors).filter(isInquiryField) : [];
  throw new EnterpriseInquiryError(res.status, body, fields);
}
