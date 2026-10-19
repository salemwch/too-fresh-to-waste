import {
  CONSENT_CHANGE_EVENT,
  CONSENT_OPEN_EVENT,
  CONSENT_STORAGE_KEY,
  openConsentPreferences,
  readConsent,
  resetUnstoredConsentForTests,
  subscribeToConsent,
  writeConsent,
} from '../analytics-consent';

afterEach(() => {
  jest.restoreAllMocks();
  localStorage.clear();
  resetUnstoredConsentForTests();
});

describe('readConsent', () => {
  it('a first visit (nothing stored) is no choice: analytics stays off', () => {
    expect(readConsent()).toBe('unset');
  });

  it.each(['accepted', 'declined'] as const)('reads a stored %s', choice => {
    localStorage.setItem(CONSENT_STORAGE_KEY, choice);
    expect(readConsent()).toBe(choice);
  });

  it.each([
    ['an empty string', ''],
    ['a truthy look-alike', 'true'],
    ['another casing', 'Accepted'],
    ['JSON', '{"analytics":true}'],
    ['a stray value', 'yes'],
  ])('an invalid stored value (%s) is no choice, never acceptance', (_label, value) => {
    localStorage.setItem(CONSENT_STORAGE_KEY, value);
    expect(readConsent()).toBe('unset');
  });

  it('storage the browser refuses to read is no choice', () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    expect(readConsent()).toBe('unset');
  });
});

describe('writeConsent', () => {
  it('records the choice, then tells the page', () => {
    const seen: unknown[] = [];
    const listener = (event: Event) => {
      // Recorded before anyone hears about it.
      seen.push([(event as CustomEvent).detail, localStorage.getItem(CONSENT_STORAGE_KEY)]);
    };
    window.addEventListener(CONSENT_CHANGE_EVENT, listener);

    writeConsent('accepted');

    window.removeEventListener(CONSENT_CHANGE_EVENT, listener);
    expect(seen).toEqual([['accepted', 'accepted']]);
    expect(readConsent()).toBe('accepted');
  });

  it('a withdrawal replaces an earlier acceptance', () => {
    writeConsent('accepted');
    writeConsent('declined');
    expect(readConsent()).toBe('declined');
  });

  it('a choice that cannot be stored holds for this page only', () => {
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });

    writeConsent('declined');
    expect(readConsent()).toBe('declined');

    // Next visit (module state gone): nothing remembered, so nothing assumed.
    resetUnstoredConsentForTests();
    jest.restoreAllMocks();
    expect(readConsent()).toBe('unset');
  });
});

describe('subscribeToConsent', () => {
  it('hears this page and other tabs, and stops hearing once unsubscribed', () => {
    const onChange = jest.fn();
    const unsubscribe = subscribeToConsent(onChange);

    writeConsent('accepted');
    window.dispatchEvent(new StorageEvent('storage', { key: CONSENT_STORAGE_KEY }));
    // localStorage.clear() in another tab arrives with key null.
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'theme' }));
    expect(onChange).toHaveBeenCalledTimes(3);

    unsubscribe();
    writeConsent('declined');
    expect(onChange).toHaveBeenCalledTimes(3);
  });
});

it('openConsentPreferences asks the banner to open', () => {
  const onOpen = jest.fn();
  window.addEventListener(CONSENT_OPEN_EVENT, onOpen);
  openConsentPreferences();
  window.removeEventListener(CONSENT_OPEN_EVENT, onOpen);
  expect(onOpen).toHaveBeenCalledTimes(1);
});
