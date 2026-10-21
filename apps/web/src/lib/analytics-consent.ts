/**
 * The visitor's analytics consent: the one place it is read and written.
 *
 * Consent comes first. Nothing counts as acceptance except the stored value
 * `accepted`, written when the visitor presses Accept: a first visit, a
 * missing value, anything else stored under the key, or storage the browser
 * refuses to open all read as "no choice yet", and analytics stays off. Closing
 * or ignoring the banner records nothing.
 *
 * Kept in localStorage under the key the banner has always used, so a choice
 * made before this change still holds.
 *
 * Whether this wording and behaviour satisfy the rules that apply to a given
 * visitor (GDPR, Tunisian law 2004-63, ePrivacy) is for legal review; this
 * module only guarantees the technical behaviour described here.
 */

export const CONSENT_STORAGE_KEY = 'cookie-consent';

/** Fired on this page whenever the choice changes. */
export const CONSENT_CHANGE_EVENT = 'cookie-consent-change';

/** Fired to reopen the banner, so the visitor can change or withdraw a choice. */
export const CONSENT_OPEN_EVENT = 'cookie-consent-open';

export type ConsentChoice = 'accepted' | 'declined';
export type ConsentState = ConsentChoice | 'unset';

/**
 * A choice that could not be stored (storage disabled or full) still holds
 * for the rest of this page: the visitor did choose. It is not remembered, so
 * the next visit asks again rather than assuming anything.
 */
let unstoredChoice: ConsentChoice | null = null;

function isChoice(value: unknown): value is ConsentChoice {
  return value === 'accepted' || value === 'declined';
}

export function readConsent(): ConsentState {
  if (typeof window === 'undefined') return 'unset';
  if (unstoredChoice) return unstoredChoice;
  try {
    const stored = window.localStorage.getItem(CONSENT_STORAGE_KEY);
    return isChoice(stored) ? stored : 'unset';
  } catch {
    // Storage blocked (privacy settings, sandboxed frame): no choice on record.
    return 'unset';
  }
}

/** Records the visitor's choice, then tells the page. */
export function writeConsent(choice: ConsentChoice): void {
  try {
    window.localStorage.setItem(CONSENT_STORAGE_KEY, choice);
    unstoredChoice = null;
  } catch {
    unstoredChoice = choice;
  }
  window.dispatchEvent(new CustomEvent(CONSENT_CHANGE_EVENT, { detail: choice }));
}

/** For useSyncExternalStore: a change here, or a choice made in another tab. */
export function subscribeToConsent(onChange: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === CONSENT_STORAGE_KEY) onChange();
  };
  window.addEventListener(CONSENT_CHANGE_EVENT, onChange);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(CONSENT_CHANGE_EVENT, onChange);
    window.removeEventListener('storage', onStorage);
  };
}

/** Reopens the banner (footer "Cookie settings", the cookie policy page). */
export function openConsentPreferences(): void {
  window.dispatchEvent(new CustomEvent(CONSENT_OPEN_EVENT));
}

/** Test seam: forget a choice held in memory. */
export function resetUnstoredConsentForTests(): void {
  unstoredChoice = null;
}
