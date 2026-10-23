/**
 * The Error a feature service rejects with, built from what apiClient rejected.
 *
 * Every service used to write its own: copy the message into `new Error(...)`
 * and drop the rest. That lost the two things that say what happened in any
 * language - categorizeError's category and the HTTP status - so ErrorHandler
 * fell back to the words of the message, which are translated copy now: a
 * timeout was the network banner in English and an "Error" toast in French.
 * Four of them also turned a network failure or a 5xx (categorizeError's plain
 * object, not an Error) into the English "An unexpected error occurred", which
 * the leaderboard and voting modals show as is.
 *
 * So, in one place:
 * - a cancelled request is rethrown as is: TanStack Query has to see it;
 * - the message is the backend's own when its reply has one (it answers in the
 *   request's language), categorizeError's (already translated) for a request
 *   that got no reply or a 5xx, otherwise the translated copy for its type -
 *   never axios's English "Request failed with status code N";
 * - the original stays as `cause`, so ErrorHandler classifies the failure by
 *   its category or status, and Sentry keeps the AxiosError;
 * - the backend's `code` and the HTTP status stay on it for callers that
 *   branch, and `isNetworkFailure` marks a request the server never answered.
 */

import axios from 'axios';

import { readApiError } from '@foodwaste/shared';

import { classifyError, userMessageFor } from './errorHandler';

export interface ServiceError extends Error {
  /** The backend's stable code, when its reply carried one. */
  code?: string;
  /** The HTTP status of the reply. */
  httpStatus?: number;
  /** No reply at all: no connection, a timeout, the server unreachable. */
  isNetworkFailure?: true;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object';

/** categorizeError's object: what apiClient rejects with for no reply or a 5xx. */
const categorizedAxiosError = (error: unknown): unknown =>
  isRecord(error) &&
  typeof error['category'] === 'string' &&
  typeof error['shouldShowOfflineBanner'] === 'boolean'
    ? error['originalError']
    : undefined;

/**
 * NestJS validation answers carry `message` as an array of strings; the
 * envelope's is a string. Either is the backend's own copy.
 */
const backendMessage = (body: unknown): string | undefined => {
  const info = readApiError(body);
  if (info.message !== undefined && info.message.trim() !== '') return info.message;
  const raw = isRecord(body) ? body['message'] : undefined;
  if (Array.isArray(raw)) {
    const lines = raw.filter((line): line is string => typeof line === 'string' && line !== '');
    if (lines.length > 0) return lines.join('\n');
  }
  return undefined;
};

/** Throws a cancellation; returns the Error to reject with for anything else. */
export function toServiceError(error: unknown): ServiceError {
  if (axios.isCancel(error) || (axios.isAxiosError(error) && error.code === 'ERR_CANCELED')) {
    throw error;
  }

  const viaCategorized = categorizedAxiosError(error);
  const axiosError = axios.isAxiosError(error)
    ? error
    : axios.isAxiosError(viaCategorized)
      ? viaCategorized
      : undefined;

  if (axiosError === undefined) {
    // Thrown in the app, or already a service's Error: nothing to rebuild.
    if (error instanceof Error) return error;
    const fromCategorized =
      isRecord(error) && typeof error['message'] === 'string' && error['message'] !== ''
        ? error['message']
        : undefined;
    return Object.assign(new Error(fromCategorized ?? userMessageFor(classifyError(error))), {
      cause: error,
    });
  }

  const response = axiosError.response;
  const body: unknown = response?.data;
  const code = response !== undefined ? readApiError(body).code : undefined;
  const categorizedMessage =
    viaCategorized !== undefined && isRecord(error) && typeof error['message'] === 'string'
      ? error['message']
      : undefined;
  const message =
    (response !== undefined ? backendMessage(body) : undefined) ??
    categorizedMessage ??
    userMessageFor(classifyError(error));

  return Object.assign(
    new Error(message),
    { cause: error },
    code !== undefined ? { code } : {},
    response !== undefined ? { httpStatus: response.status } : { isNetworkFailure: true as const },
  );
}
