import { AxiosHeaders, type AxiosResponse } from 'axios';

import type { BackendEnvelope, PaginationMeta } from '@/types/dashboard';

/**
 * A service answer as `apiClient` resolves it: the API's envelope around
 * `data`, inside Axios's response. A mock that resolves to it is typed over
 * the service method's own answer, so a fixture that drifts from the type the
 * service declares (a DTO field renamed or made required) fails type-check
 * instead of passing a shape production never sends.
 */
export function apiResponse<T>(data: T, meta?: PaginationMeta): AxiosResponse<BackendEnvelope<T>> {
  return {
    data: { status: 200, data, timestamp: '2026-03-09T10:00:00.000Z', ...(meta ? { meta } : {}) },
    status: 200,
    statusText: 'OK',
    headers: {},
    config: { headers: new AxiosHeaders() },
  };
}
