import { isRecord } from '../../common/utils/is-record.util';

/**
 * Explicit consent to promotional pushes about saved offers (Apple 4.5.4).
 *
 * One read-time mapping, `favoriteBackConsentOf`, for every reader: the engine
 * at dispatch, the consent routes and the stats. A document written before
 * consent existed has no `consents`; it reads as `unknown`, or as `revoked`
 * (`legacy_off`) when its owner had turned the old offers switch off. No
 * backfill migration writes what this function already gives.
 */
export const PUSH_CONSENT_STATUSES = ['unknown', 'granted', 'revoked'] as const;
export type PushConsentStatus = (typeof PUSH_CONSENT_STATUSES)[number];

export const PUSH_CONSENT_SOURCES = ['first_save_sheet', 'settings', 'legacy_off'] as const;
export type PushConsentSource = (typeof PUSH_CONSENT_SOURCES)[number];

/** The sources a client may send. `legacy_off` is only ever derived on read. */
export const CONSENT_CLIENT_SOURCES = ['first_save_sheet', 'settings'] as const;
export type ConsentClientSource = (typeof CONSENT_CLIENT_SOURCES)[number];

export const CONSENT_DECISIONS = ['granted', 'revoked', 'not_now'] as const;
export type ConsentDecision = (typeof CONSENT_DECISIONS)[number];

/** "Not now" holds the prompt back this long, on the server: every device, any reinstall. */
const CONSENT_SNOOZE_DAYS = 30;
export const CONSENT_SNOOZE_MS = CONSENT_SNOOZE_DAYS * 86_400_000;

/** The consent text version the app showed: short and plain, never markup. */
export const CONSENT_TEXT_VERSION_PATTERN = /^[a-z0-9][a-z0-9._-]{0,31}$/i;

interface FavoriteBackConsent {
  status: PushConsentStatus;
  source?: PushConsentSource;
  updatedAt?: Date;
  textVersion?: string;
  snoozedUntil?: Date;
}

/** A preference document, lean or hydrated. Anything in it may be missing or malformed. */
export interface ConsentReadable {
  consents?: unknown;
  channels?: unknown;
  globalPushEnabled?: unknown;
}

const UNKNOWN: FavoriteBackConsent = Object.freeze({ status: 'unknown' });
const LEGACY_OFF: FavoriteBackConsent = Object.freeze({
  status: 'revoked',
  source: 'legacy_off',
});

const isOneOf = <T extends string>(values: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (values as readonly string[]).includes(value);

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  isRecord(value) ? value : undefined;

const asDate = (value: unknown): Date | undefined =>
  value instanceof Date && !Number.isNaN(value.getTime()) ? value : undefined;

/** `channels.offers.push` from a lean object or a hydrated Map; undefined when it is not a boolean. */
export function offersPushOf(channels: unknown): boolean | undefined {
  const offers: unknown =
    channels instanceof Map ? channels.get('offers') : asRecord(channels)?.['offers'];
  const push = asRecord(offers)?.['push'];
  return typeof push === 'boolean' ? push : undefined;
}

/**
 * The master push switch, one rule for the engine and the consent read: on
 * only when stored as exactly `true`. Missing, null or no document is not on.
 */
export function masterPushOn(prefs: ConsentReadable | null | undefined): boolean {
  return prefs?.globalPushEnabled === true;
}

export function favoriteBackConsentOf(
  prefs: ConsentReadable | null | undefined,
): FavoriteBackConsent {
  if (prefs === null || prefs === undefined) {
    return UNKNOWN;
  }
  const stored = asRecord(asRecord(prefs.consents)?.['favoriteBack']);
  const status = stored?.['status'];
  if (stored === undefined || !isOneOf(PUSH_CONSENT_STATUSES, status)) {
    return offersPushOf(prefs.channels) === false ? LEGACY_OFF : UNKNOWN;
  }
  const source = stored['source'];
  const textVersion = stored['textVersion'];
  const updatedAt = asDate(stored['updatedAt']);
  const snoozedUntil = asDate(stored['snoozedUntil']);
  return {
    status,
    ...(isOneOf(PUSH_CONSENT_SOURCES, source) ? { source } : {}),
    ...(typeof textVersion === 'string' ? { textVersion } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    ...(snoozedUntil ? { snoozedUntil } : {}),
  };
}

/** The first-save sheet may ask: no answer yet, and not inside a "not now". */
export function promptEligibleOf(consent: FavoriteBackConsent, now: Date): boolean {
  if (consent.status !== 'unknown') {
    return false;
  }
  return consent.snoozedUntil === undefined || consent.snoozedUntil.getTime() <= now.getTime();
}
