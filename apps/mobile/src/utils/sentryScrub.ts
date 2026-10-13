import type { Breadcrumb, ErrorEvent, Event, TransactionEvent } from '@sentry/react-native';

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
 * `sendDefaultPii` is off, and every error event, transaction and breadcrumb
 * passes through here:
 * - the user is reduced to its id; request cookies are dropped;
 * - a value whose key names a credential or personal data is replaced, at any
 *   depth (`password`, `newPassword`, `x-refresh-token`, `phoneNumber`, ...);
 * - every other string, at any depth, has JWTs, sensitive query parameters,
 *   email addresses (also percent-encoded) and international phone numbers
 *   replaced.
 *
 * Native (Java / NDK) crashes do not pass through JS; Sentry's server-side
 * scrubbing is their layer (owner action, recorded in the batch-2 spec).
 */

const REDACTED = '[redacted]';
const MAX_DEPTH = 8;

/** Matched anywhere in a key: `newPassword`, `x-refresh-token`, `phoneNumber`, `apiKey`. */
const SENSITIVE_KEY_PART =
  /password|passwd|passcode|secret|token|authorization|cookie|api[-_]?key|phone|e-?mail|otp|pickup[-_]?code|credential|session[-_]?id/i;
/** Sensitive only as the whole key, so `statusCode` and `countryCode` survive. */
const SENSITIVE_KEY_WHOLE = /^(code|pin|pass|cvv|mfa)$/i;

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PART.test(key) || SENSITIVE_KEY_WHOLE.test(key);
}

const QUERY_PARAM = /([?&#;])([^=&#\s]+)=([^&#\s]*)/g;
const JWT = /\beyJ[\w-]+\.[\w-]+\.[\w-]+/g;
const EMAIL = /[A-Z0-9._%+-]+(?:@|%40)[A-Z0-9.-]+\.[A-Z]{2,}/gi;
/** International form only: a bare 8-digit run is as likely an id as a phone. */
const PHONE = /\+\d[\d\s().-]{6,}\d/g;

/** Replaces tokens, sensitive query parameters, email addresses and phones in text. */
export function redactText(text: string): string {
  return text
    .replace(QUERY_PARAM, (match: string, sep: string, name: string) =>
      isSensitiveKey(decodeKey(name)) ? `${sep}${name}=${REDACTED}` : match,
    )
    .replace(JWT, '[jwt]')
    .replace(EMAIL, '[email]')
    .replace(PHONE, '[phone]');
}

function decodeKey(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

function redactValue(value: unknown, depth: number): unknown {
  if (typeof value === 'string') {
    return redactText(value);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  // Deeper than any context the app builds; refuse rather than send unread.
  if (depth >= MAX_DEPTH) {
    return REDACTED;
  }
  if (Array.isArray(value)) {
    return value.map(item => redactValue(item, depth + 1));
  }
  return redactRecord(value as Record<string, unknown>, depth + 1);
}

function redactRecord(record: Record<string, unknown>, depth = 0): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    clean[key] = isSensitiveKey(key) ? REDACTED : redactValue(value, depth);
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

/** Query strings also arrive as `[key, value]` pairs or a record. */
function scrubQuery(query: unknown): unknown {
  if (typeof query === 'string') {
    return redactText(`?${query}`).slice(1);
  }
  if (Array.isArray(query)) {
    return query.map(pair =>
      Array.isArray(pair) && typeof pair[0] === 'string'
        ? [pair[0], isSensitiveKey(pair[0]) ? REDACTED : redactValue(pair[1], 1)]
        : redactValue(pair, 1),
    );
  }
  return redactValue(query, 0);
}

function scrubRequest(request: NonNullable<Event['request']>): NonNullable<Event['request']> {
  const { cookies: _cookies, headers, url, query_string: query, data, ...rest } = request;
  return {
    ...rest,
    ...(url !== undefined ? { url: redactText(url) } : {}),
    ...(query !== undefined ? { query_string: scrubQuery(query) as typeof query } : {}),
    ...(headers !== undefined
      ? {
          headers: Object.fromEntries(
            Object.entries(headers)
              .filter(([name]) => !isSensitiveKey(name))
              .map(([name, value]) => [name, redactText(value)]),
          ),
        }
      : {}),
    ...(data !== undefined ? { data: redactValue(data, 0) } : {}),
  };
}

type Mechanism = NonNullable<
  NonNullable<NonNullable<Event['exception']>['values']>[number]['mechanism']
>;

function scrubMechanism(mechanism: Mechanism): Mechanism {
  if (mechanism.data === undefined) {
    return mechanism;
  }
  // Same reasoning as span data: values stay strings or booleans.
  return { ...mechanism, data: redactRecord(mechanism.data) as typeof mechanism.data };
}

/** Scrubs an error event or a transaction; both reach Sentry through here. */
export function scrubEvent<E extends Event>(event: E): E {
  const clean: E = { ...event };

  if (clean.user !== undefined) {
    const id = clean.user.id;
    if (id === undefined) {
      delete clean.user;
    } else {
      clean.user = { id };
    }
  }
  if (clean.request !== undefined) {
    clean.request = scrubRequest(clean.request);
  }
  if (clean.message !== undefined) {
    clean.message = redactText(clean.message);
  }
  if (clean.logentry !== undefined) {
    clean.logentry = redactRecord(clean.logentry) as NonNullable<Event['logentry']>;
  }
  if (clean.transaction !== undefined) {
    clean.transaction = redactText(clean.transaction);
  }
  if (clean.exception?.values !== undefined) {
    clean.exception = {
      ...clean.exception,
      values: clean.exception.values.map(value => ({
        ...value,
        ...(value.value !== undefined ? { value: redactText(value.value) } : {}),
        ...(value.mechanism !== undefined ? { mechanism: scrubMechanism(value.mechanism) } : {}),
      })),
    };
  }
  if (clean.breadcrumbs !== undefined) {
    clean.breadcrumbs = clean.breadcrumbs.map(scrubBreadcrumb);
  }
  if (clean.extra !== undefined) {
    clean.extra = redactRecord(clean.extra);
  }
  if (clean.contexts !== undefined) {
    clean.contexts = redactRecord(clean.contexts) as NonNullable<Event['contexts']>;
  }
  if (clean.tags !== undefined) {
    clean.tags = redactRecord(clean.tags) as NonNullable<Event['tags']>;
  }
  if (clean.spans !== undefined) {
    clean.spans = clean.spans.map(span => ({
      ...span,
      ...(span.description !== undefined ? { description: redactText(span.description) } : {}),
      // Redaction only swaps a string for '[redacted]' or recurses into
      // arrays, so every attribute stays a valid span attribute value.
      data: redactRecord(span.data) as typeof span.data,
    }));
  }

  return clean;
}

/**
 * The privacy half of the Sentry configuration, applied last in
 * buildSentryOptions (sentryInit.ts) so nothing can override it.
 */
export const SENTRY_PRIVACY_OPTIONS = {
  sendDefaultPii: false,
  beforeSend: (event: ErrorEvent): ErrorEvent => scrubEvent(event),
  beforeSendTransaction: (event: TransactionEvent): TransactionEvent => scrubEvent(event),
  beforeBreadcrumb: (breadcrumb: Breadcrumb): Breadcrumb => scrubBreadcrumb(breadcrumb),
} as const;
