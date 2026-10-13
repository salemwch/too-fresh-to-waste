import type { Breadcrumb, ErrorEvent } from '@sentry/react-native';

/**
 * What leaves the device in a Sentry report.
 *
 * The app reported with `sendDefaultPii: true` and no filter (audit F-18), so
 * an event could carry the user's email and IP, cookies and auth headers, and
 * breadcrumbs could carry the links the app opens - password-reset and
 * e-mail-verification links hold their token in the query string. Personal
 * data of Tunisian users falls under Organic Law 2004-63 (and the GDPR for EU
 * users); the data needed to fix a crash is the stack, the device and the
 * account id, not any of the above.
 *
 * `sendDefaultPii` is off, and every event and breadcrumb passes through here:
 * the user is reduced to its id, request cookies and auth headers are dropped,
 * and in every string tokens (JWTs and sensitive query parameters) and email
 * addresses are replaced.
 */

const REDACTED = '[redacted]';

/** Query or data keys whose value is a credential or personal data. */
const SENSITIVE_KEY =
  /^(token|code|otp|password|pass|secret|email|phone|authorization|cookie|(access|refresh|reset|verification|mfa)[_-]?token)$/i;

const SENSITIVE_PARAM =
  /([?&#;](?:token|code|otp|password|secret|email|phone|(?:access|refresh|reset|verification|mfa)[_-]?token)=)[^&#\s]*/gi;
const JWT = /\beyJ[\w-]+\.[\w-]+\.[\w-]+/g;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

/** Replaces tokens, sensitive query parameters and email addresses in text. */
export function redactText(text: string): string {
  return text
    .replace(SENSITIVE_PARAM, `$1${REDACTED}`)
    .replace(JWT, '[jwt]')
    .replace(EMAIL, '[email]');
}

function redactRecord(record: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (SENSITIVE_KEY.test(key)) {
      clean[key] = REDACTED;
    } else if (typeof value === 'string') {
      clean[key] = redactText(value);
    } else {
      clean[key] = value;
    }
  }
  return clean;
}

export function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb {
  return {
    ...breadcrumb,
    ...(breadcrumb.message !== undefined ? { message: redactText(breadcrumb.message) } : {}),
    ...(breadcrumb.data !== undefined ? { data: redactRecord(breadcrumb.data) } : {}),
  };
}

export function scrubEvent(event: ErrorEvent): ErrorEvent {
  const clean: ErrorEvent = { ...event };

  if (clean.user !== undefined) {
    const id = clean.user.id;
    if (id === undefined) {
      delete clean.user;
    } else {
      clean.user = { id };
    }
  }

  if (clean.request !== undefined) {
    const { cookies: _cookies, headers, url, query_string: query, ...request } = clean.request;
    clean.request = {
      ...request,
      ...(url !== undefined ? { url: redactText(url) } : {}),
      ...(typeof query === 'string' ? { query_string: redactText(`?${query}`).slice(1) } : {}),
      ...(headers !== undefined
        ? {
            headers: Object.fromEntries(
              Object.entries(headers).filter(([name]) => !SENSITIVE_KEY.test(name)),
            ),
          }
        : {}),
    };
  }

  if (clean.message !== undefined) {
    clean.message = redactText(clean.message);
  }

  if (clean.exception?.values !== undefined) {
    clean.exception = {
      ...clean.exception,
      values: clean.exception.values.map(value => ({
        ...value,
        ...(value.value !== undefined ? { value: redactText(value.value) } : {}),
      })),
    };
  }

  if (clean.breadcrumbs !== undefined) {
    clean.breadcrumbs = clean.breadcrumbs.map(scrubBreadcrumb);
  }

  if (clean.extra !== undefined) {
    clean.extra = redactRecord(clean.extra);
  }

  return clean;
}

/**
 * The privacy half of the Sentry configuration, spread into Sentry.init in
 * App.tsx, so what is sent is decided (and tested) here.
 */
export const SENTRY_PRIVACY_OPTIONS = {
  sendDefaultPii: false,
  beforeSend: (event: ErrorEvent): ErrorEvent => scrubEvent(event),
  beforeBreadcrumb: (breadcrumb: Breadcrumb): Breadcrumb => scrubBreadcrumb(breadcrumb),
} as const;
